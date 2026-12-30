use crate::{
    Result,
    config::{Config, read_small},
    store::{self, Msg, Page, Row, Session},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use flate2::read::GzDecoder;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Clone)]
pub enum Origin {
    Kettu(String),
    Codex(String),
}
pub struct Index {
    pub rows: Vec<Row>,
    pub sources: HashMap<String, Origin>,
    pub warnings: Vec<&'static str>,
}

fn sql(path: &Path, query: &str) -> Result<Vec<Value>> {
    if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err("missingDb");
    }
    let mut cmd = Command::new("/usr/bin/sqlite3");
    cmd.args([
        "-batch",
        "-bail",
        "-safe",
        "-init",
        "/dev/null",
        "-readonly",
        "-json",
    ])
    .arg(path)
    .env_clear()
    .env("HOME", "/var/empty")
    .env("PATH", "/usr/bin:/bin")
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|_| "sqlite")?;
    let mut input = child.stdin.take().unwrap();
    let read = child.stdout.take().unwrap();
    let pipe = thread::spawn(move || {
        let mut data = Vec::new();
        read.take((32 << 20) + 1)
            .read_to_end(&mut data)
            .map(|_| data)
    });
    let wrote = writeln!(
        input,
        "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; {query};"
    )
    .is_ok();
    drop(input);
    let deadline = Instant::now() + Duration::from_secs(6);
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if wrote && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(4))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let data = pipe.join().map_err(|_| "sqlite")?.map_err(|_| "sqlite")?;
    if !ok || data.len() > 32 << 20 {
        return Err("sqlite");
    }
    if data.is_empty() {
        return Ok(vec![]);
    }
    serde_json::from_slice(&data).map_err(|_| "sqlite")
}

fn literal(id: &str) -> String {
    let hex: String = id.bytes().map(|b| format!("{b:02x}")).collect();
    format!("CAST(X'{hex}' AS TEXT)")
}
fn string<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
fn valid(s: &str) -> bool {
    !s.is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}
fn readonly(
    id: &str,
    title: &str,
    agent: &str,
    cwd: &str,
    updated: u64,
    source: &str,
    archived: bool,
) -> Row {
    Row {
        id: format!("{source}/{id}"),
        title: store::title(title),
        agent: agent.chars().take(30).collect(),
        cwd: PathBuf::from(cwd),
        updated,
        source: source.into(),
        archived,
        writable: false,
        mode: "history".into(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct KettuRow {
    id: String,
    title: Option<String>,
    custom_title: Option<String>,
    project_path: Option<String>,
    agent_id: Option<String>,
    acp_session_id: Option<String>,
    updated_at: Option<u64>,
    archived_at: Option<u64>,
}
#[derive(Deserialize)]
struct KettuFile {
    sessions: Vec<KettuRow>,
}

impl Index {
    pub fn load(cfg: &Config) -> Result<Self> {
        let (rows, warning) = store::local(cfg)?;
        let mut index = Self {
            rows,
            sources: HashMap::new(),
            warnings: vec![],
        };
        if warning {
            index.warnings.push("storage");
        }
        if cfg.config_issue {
            index.warnings.push("badAgent");
        }
        let mut known = HashSet::new();
        for row in &index.rows {
            if row.agent == "Codex"
                && let Ok(s) = Session::open(cfg, &row.id)
            {
                known.insert(s.external);
            }
        }
        if index.kettu(cfg, &mut known).is_err() {
            index.warnings.push("kettuHistory");
        }
        if index.codex(cfg, &known).is_err() {
            index.warnings.push("codexHistory");
        }
        index
            .rows
            .sort_by(|a, b| b.updated.cmp(&a.updated).then_with(|| a.id.cmp(&b.id)));
        Ok(index)
    }
    fn kettu(&mut self, cfg: &Config, known: &mut HashSet<String>) -> Result<()> {
        let file = cfg.kettu_dir.join("state/sessions.json");
        if !file.exists() {
            return Ok(());
        }
        let data: KettuFile =
            serde_json::from_slice(&read_small(&file, 32 << 20)?).map_err(|_| "storage")?;
        for s in data.sessions {
            if !valid(&s.id) {
                continue;
            }
            let agent = s.agent_id.as_deref().unwrap_or("Kettu");
            if agent == "codex"
                && let Some(k) = s.acp_session_id
                && !k.is_empty()
            {
                known.insert(k);
            }
            let title = s
                .custom_title
                .filter(|v| !v.is_empty())
                .or(s.title)
                .unwrap_or_default();
            let row = readonly(
                &s.id,
                &title,
                agent,
                s.project_path.as_deref().unwrap_or(""),
                s.updated_at.unwrap_or(0),
                "kettu",
                s.archived_at.unwrap_or(0) > 0,
            );
            if self
                .sources
                .insert(row.id.clone(), Origin::Kettu(s.id))
                .is_none()
            {
                self.rows.push(row)
            }
        }
        Ok(())
    }
    fn codex(&mut self, cfg: &Config, known: &HashSet<String>) -> Result<()> {
        let file = cfg.codex_dir.join("state_5.sqlite");
        if !file.exists() {
            return Ok(());
        }
        let q = r#"SELECT id,substr(coalesce(nullif(name,''),nullif(title,''),preview,first_user_message),1,240) AS title,
            substr(cwd,1,2048) AS cwd, updated_at_ms as updated, archived
            FROM threads WHERE source IN ('cli','vscode','exec','appServer','app_server','unknown','{"custom":"atlas"}','{"custom":"chatgpt"}')
            AND attached_thread_parent_id IS NULL AND (preview<>'' OR first_user_message<>'')
            ORDER BY updated_at_ms DESC,id LIMIT 5001"#;
        for (i, v) in sql(&file, q)?.iter().enumerate() {
            if i == 5000 {
                self.warnings.push("limitIndex");
                break;
            }
            let id = string(v, "id");
            if uuid::Uuid::parse_str(id).is_err() || known.contains(id) {
                continue;
            }
            let row = readonly(
                id,
                string(v, "title"),
                "Codex",
                string(v, "cwd"),
                v["updated"].as_u64().unwrap_or(0),
                "codex",
                v["archived"].as_i64() == Some(1),
            );
            self.sources
                .insert(row.id.clone(), Origin::Codex(id.into()));
            self.rows.push(row)
        }
        Ok(())
    }

    pub fn page(&self, cfg: &Config, key: &str, before: Option<i64>) -> Result<Page> {
        if before.is_some_and(|v| v <= 0) {
            return Err("badCursor");
        }
        let Some(source) = self.sources.get(key) else {
            return Session::open(cfg, key)?.page(cfg, before);
        };
        let (file, statement) = match source {
            Origin::Kettu(id) => {
                let limit = before.map(|n| format!(" AND pos<{n}")).unwrap_or_default();
                let query=format!("SELECT pos,kind,CASE WHEN length(json)<=524288 THEN json ELSE '' END AS body
                   FROM entries WHERE session_id={} AND kind IN ('user','agent','session_message','notice','compaction')
                   {limit} ORDER BY pos DESC LIMIT 33",literal(id));
                (cfg.kettu_dir.join("state/threads.db"), query)
            }
            Origin::Codex(id) => {
                let limit = before
                    .map(|n| format!(" AND rollout_ordinal<{n}"))
                    .unwrap_or_default();
                let query=format!("SELECT rollout_ordinal as pos,item_type as kind, CASE item_type
                   WHEN 'userMessage' THEN substr((SELECT group_concat(CASE json_extract(value,'$.type')
                   WHEN 'text' THEN json_extract(value,'$.text') ELSE '[Attachment]' END,char(10))
                   FROM json_each(item_json,'$.content')),1,131072)
                   ELSE substr(json_extract(item_json,'$.text'),1,131072) END AS body
                   FROM thread_items WHERE thread_id={} AND item_type IN ('userMessage','agentMessage','plan')
                   {limit} ORDER BY rollout_ordinal DESC LIMIT 33",literal(id));
                (cfg.codex_dir.join("thread_history_1.sqlite"), query)
            }
        };
        let rows = sql(&file, &statement)?;
        let mut items = Vec::new();
        let mut bytes = 0;
        let mut last = None;
        let mut more = None;
        for (i, v) in rows.iter().enumerate() {
            if i == 32 || bytes >= 1024 * 1024 {
                more = last;
                break;
            }
            last = v["pos"].as_i64();
            let kind = string(v, "kind");
            let body = string(v, "body");
            let item = match source {
                Origin::Codex(_) => Msg::of(
                    if kind == "userMessage" {
                        "user"
                    } else {
                        "agent"
                    },
                    body.into(),
                ),
                Origin::Kettu(_) => decode(kind, body)
                    .unwrap_or_else(|| Msg::of("note", "[Unsupported or oversized entry]".into())),
            };
            bytes += item.text.len();
            if !item.text.trim().is_empty() {
                items.push(item)
            }
        }
        items.reverse();
        Ok(Page {
            items,
            before: more,
        })
    }
}

fn decode(kind: &str, s: &str) -> Option<Msg> {
    let v: Value = if let Some(raw) = s.strip_prefix("KTGZ:") {
        let zipped = STANDARD.decode(raw).ok()?;
        let mut buf = vec![];
        GzDecoder::new(&zipped[..])
            .take(262145)
            .read_to_end(&mut buf)
            .ok()?;
        if buf.len() > 262144 {
            return None;
        }
        serde_json::from_slice(&buf).ok()?
    } else {
        serde_json::from_str(s).ok()?
    };
    match kind {
        "user" | "session_message" => {
            let parts: Vec<&str> = v["content"]
                .as_array()?
                .iter()
                .map(|part| {
                    if string(part, "type") == "text" {
                        string(part, "text")
                    } else {
                        "[Attachment]"
                    }
                })
                .collect();
            Some(Msg::of(
                if kind == "user" { "user" } else { "note" },
                parts.join("\n"),
            ))
        }
        "agent" => Some(Msg::of("agent", string(&v, "markdown").into())),
        _ => Some(Msg::of(
            "note",
            ["title", "summary", "message", "description"]
                .iter()
                .map(|k| string(&v, k))
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n"),
        )),
    }
}
