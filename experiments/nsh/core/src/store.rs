use crate::Result;
use crate::config::{Config, Provider, mkdir, read_small};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{BufWriter, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_REPLY: usize = 2 * 1024 * 1024;
const MAX_TURN: u64 = 16 * 1024 * 1024;
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn title(text: &str) -> String {
    text.split_whitespace()
        .take(90)
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(90)
        .collect()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Row {
    pub id: String,
    pub title: String,
    pub agent: String,
    pub cwd: PathBuf,
    pub updated: u64,
    pub source: String,
    pub archived: bool,
    pub writable: bool,
    pub mode: String,
}
#[derive(Serialize, Deserialize, Debug)]
pub struct Msg {
    pub role: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<Tool>,
}
#[derive(Serialize, Deserialize, Debug, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Tool {
    pub kind: String,
    pub path: String,
    pub label: String,
    pub failed: bool,
    pub create: bool,
    pub add: Option<u32>,
    pub remove: Option<u32>,
    pub patch: String,
}
#[derive(Serialize)]
pub struct Page {
    pub items: Vec<Msg>,
    pub before: Option<i64>,
}
impl Msg {
    pub fn of(role: &str, text: String) -> Self {
        Self {
            role: role.into(),
            text,
            tool: None,
        }
    }
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Session {
    pub row: Row,
    pub provider: Provider,
    pub external: String,
    pub identity: String,
    pub turns: u32,
    pub inflight: bool,
}

fn atomic<T: Serialize + ?Sized>(path: &Path, value: &T) -> Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|_| "storage")?;
    let mut w = BufWriter::new(f);
    let written = serde_json::to_writer(&mut w, value).is_ok()
        && w.flush().is_ok()
        && w.get_ref().sync_all().is_ok()
        && fs::rename(&tmp, path).is_ok();
    if written {
        Ok(())
    } else {
        let _ = fs::remove_file(tmp);
        Err("storage")
    }
}

fn session_dir(cfg: &Config, id: &str) -> Result<PathBuf> {
    let uuid = Uuid::parse_str(id).map_err(|_| "unknown")?;
    if uuid.to_string() != id {
        return Err("unknown");
    }
    let dir = cfg.root.join("threads").join(id);
    if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("unknown");
    }
    Ok(dir)
}

impl Session {
    pub fn open(cfg: &Config, id: &str) -> Result<Self> {
        let root = session_dir(cfg, id)?;
        let mut s: Self = serde_json::from_slice(&read_small(&root.join("session.json"), 65536)?)
            .map_err(|_| "storage")?;
        if s.row.id != id || s.row.source != "local" || !s.row.cwd.is_absolute() {
            return Err("storage");
        }
        if s.inflight {
            s.row.writable = false;
            s.row.mode = "interrupted".into();
        }
        if !cfg.enabled(s.provider) || cfg.identity(s.provider).as_ref() != Ok(&s.identity) {
            s.row.writable = false;
            s.row.mode = "changed".into();
        }
        Ok(s)
    }

    pub fn prepare(
        cfg: &Config,
        id: Option<&str>,
        provider: Provider,
        cwd: Option<&Path>,
        text: &str,
    ) -> Result<Self> {
        if text.trim().is_empty() || text.len() > 128 * 1024 {
            return Err("input");
        }
        if !cfg.enabled(provider) {
            return Err("missingAgent");
        }
        if let Some(id) = id {
            let s = Self::open(cfg, id)?;
            if !s.row.writable || s.external.is_empty() || s.provider != provider || s.inflight {
                return Err("readOnly");
            }
            if cwd.is_some_and(|p| p != s.row.cwd) || !s.row.cwd.is_dir() {
                return Err("invalidPath");
            }
            return Ok(s);
        }
        let path = cwd.unwrap_or(&cfg.workspace);
        if !path.is_absolute() || !path.is_dir() {
            return Err("invalidPath");
        }
        let cwd = path.canonicalize().map_err(|_| "invalidPath")?;
        let name = match provider {
            Provider::Codex => "Codex",
            Provider::Acp => "ACP",
            Provider::Pi => "Pi",
            Provider::Demo => "ACP Demo",
        };
        Ok(Self {
            row: Row {
                id: Uuid::new_v4().to_string(),
                title: title(text),
                agent: name.into(),
                cwd,
                updated: now(),
                source: "local".into(),
                writable: true,
                archived: false,
                mode: "new".into(),
            },
            provider,
            external: String::new(),
            identity: cfg.identity(provider)?,
            turns: 0,
            inflight: false,
        })
    }

    pub fn bind(
        &mut self,
        cfg: &Config,
        external: &str,
        mode: &str,
        resumable: bool,
    ) -> Result<()> {
        if external.is_empty()
            || external.len() > 1024
            || external.chars().any(char::is_control)
            || (!self.external.is_empty() && self.external != external)
        {
            return Err("mismatch");
        }
        self.external = external.into();
        self.row.mode = if resumable {
            mode.into()
        } else {
            "once".into()
        };
        self.row.writable = resumable;
        let dir = cfg.root.join("threads").join(&self.row.id);
        mkdir(&dir)?;
        Ok(())
    }

    // Persist the prompt before dispatch. An unclean exit is visible as a
    // read-only, interrupted turn. Never retry an ambiguous submission.
    pub fn begin(&mut self, cfg: &Config, question: &Msg) -> Result<()> {
        let dir = session_dir(cfg, &self.row.id)?;
        self.turns = self.turns.checked_add(1).ok_or("storage")?;
        self.inflight = true;
        self.row.updated = now();
        atomic(
            &dir.join(format!("{}.json", self.turns)),
            std::slice::from_ref(question),
        )?;
        atomic(&dir.join("session.json"), self)
    }

    pub fn finish(&mut self, cfg: &Config, messages: &[Msg], uncertain: bool) -> Result<()> {
        let dir = session_dir(cfg, &self.row.id)?;
        atomic(&dir.join(format!("{}.json", self.turns)), messages)?;
        self.inflight = false;
        self.row.updated = now();
        if uncertain {
            self.row.writable = false;
            self.row.mode = "interrupted".into();
        }
        atomic(&dir.join("session.json"), self)
    }

    pub fn page(&self, cfg: &Config, before: Option<i64>) -> Result<Page> {
        let dir = session_dir(cfg, &self.row.id)?;
        let mut i = before
            .unwrap_or(self.turns as i64 + 1)
            .checked_sub(1)
            .ok_or("badCursor")?;
        if i <= 0 || i > self.turns as i64 {
            return Err("badCursor");
        }
        let mut turns = Vec::new();
        let mut total = 0;
        while i > 0 && turns.len() < 16 {
            let bytes = read_small(&dir.join(format!("{i}.json")), MAX_TURN)?;
            if total + bytes.len() > 1024 * 1024 && !turns.is_empty() {
                break;
            }
            let items: Vec<Msg> = serde_json::from_slice(&bytes).map_err(|_| "storage")?;
            total += bytes.len();
            turns.push(items);
            i -= 1;
        }
        Ok(Page {
            items: turns.into_iter().rev().flatten().collect(),
            before: (i > 0).then_some(i + 1),
        })
    }
}

pub fn local(cfg: &Config) -> Result<(Vec<Row>, bool)> {
    let mut warning = false;
    let mut rows = vec![];
    for child in fs::read_dir(cfg.root.join("threads")).map_err(|_| "storage")? {
        let Ok(child) = child else {
            warning = true;
            continue;
        };
        let name = child.file_name();
        let Some(key) = name.to_str() else { continue };
        if Uuid::parse_str(key).is_err() || !child.path().join("session.json").exists() {
            continue;
        }
        match Session::open(cfg, key) {
            Ok(s) => rows.push(s.row),
            Err(_) => warning = true,
        }
    }
    Ok((rows, warning))
}
