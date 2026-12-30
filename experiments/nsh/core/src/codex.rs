use crate::{
    Result,
    process::Peer,
    store::Tool,
    turn::{Input, Turn, safe_label},
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    path::Path,
    process::Command,
};
use uuid::Uuid;

pub fn command(t: &Turn) -> Result<Command> {
    let mut cmd = t.cfg.launch(t.cfg.codex.as_ref().ok_or("missingAgent")?);
    cmd.args(["app-server", "--stdio"])
        .env("CODEX_HOME", &t.cfg.codex_dir);
    Ok(cmd)
}

fn string<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn failure(v: &Value) -> &'static str {
    let msg = string(v, "message").to_ascii_lowercase();
    if msg.contains("401") || msg.contains("login") || msg.contains("auth") {
        return "login";
    }
    if msg.contains("quota") || msg.contains("429") {
        return "quota";
    }
    if msg.contains("model") {
        return "model";
    }
    if msg.contains("not found") || msg.contains("archiv") {
        return "unknown";
    }
    "codex"
}

fn reply(c: &Peer, id: &Value, body: Value) -> Result<()> {
    c.send(&json!({"id":id,"result":body}))
}

fn refuse(c: &Peer, m: &Value) -> Result<()> {
    let id = &m["id"];
    let v = match string(m, "method") {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            json!({"decision":"decline"})
        }
        "item/permissions/requestApproval" => json!({"permissions":{},"scope":"turn"}),
        "item/tool/requestUserInput" => json!({"answers":{}}),
        "mcpServer/elicitation/request" => json!({"action":"decline","content":null,"_meta":null}),
        "item/tool/call" => json!({"success":false,"contentItems":[]}),
        "execCommandApproval" | "applyPatchApproval" => json!({"decision":"denied"}),
        _ => {
            return c
                .send(&json!({"id":id,"error":{"code":-32601,"message":"Unsupported request"}}));
        }
    };
    reply(c, id, v)
}

fn request(c: &Peer, id: u32, method: &str, params: Value) -> Result<()> {
    c.send(&json!({"id":id,"method":method,"params":params}))
}

fn call(t: &mut Turn, c: &Peer, id: u32, method: &str, params: Value) -> Result<Value> {
    request(c, id, method, params)?;
    loop {
        t.tick()?;
        if matches!(t.input.try_recv(), Ok(Input::Stop)) {
            return Err("cancelled");
        }
        let Some(v) = c.poll()? else { continue };
        if v["method"].is_string() {
            if !v["id"].is_null() {
                refuse(c, &v)?
            }
            continue;
        }
        if v["id"] == id {
            if !v["error"].is_null() {
                return Err(failure(&v["error"]));
            }
            return Ok(v["result"].clone());
        }
    }
}

fn same_dir(a: &Path, b: &str) -> bool {
    a.is_dir()
        && Path::new(b).is_absolute()
        && a.canonicalize()
            .is_ok_and(|p| Path::new(b).canonicalize().as_ref().is_ok_and(|q| p == *q))
}

fn verify(v: &Value, cwd: &Path, expected: &str) -> Result<String> {
    let thread = &v["thread"];
    let id = string(thread, "id");
    if Uuid::parse_str(id).is_err()
        || (!expected.is_empty() && expected != id)
        || thread["status"]["type"] != "idle"
        || thread["ephemeral"] != false
        || thread["historyMode"] != "paginated"
        || !same_dir(cwd, string(v, "cwd"))
        || v["approvalPolicy"] != "on-request"
        || v["approvalsReviewer"] != "user"
        || v["sandbox"]["type"] != "readOnly"
        || v["sandbox"]["networkAccess"] == true
        || !v["runtimeWorkspaceRoots"]
            .as_array()
            .is_some_and(|r| r.len() == 1 && same_dir(cwd, r[0].as_str().unwrap_or("")))
    {
        return Err("mismatch");
    }
    Ok(id.into())
}
pub fn run(t: &mut Turn, c: &Peer) -> Result<()> {
    let init = call(
        t,
        c,
        1,
        "initialize",
        json!({
            "clientInfo":{"name":"kettu_nsh_lab","title":"Kettu NSH Lab","version":"0.1.0"},
            "capabilities":{"experimentalApi":true,"requiredHumanApproval":true,
                "optOutNotificationMethods":["item/commandExecution/outputDelta","item/fileChange/outputDelta",
                   "item/reasoning/textDelta","item/reasoning/summaryTextDelta"]}
        }),
    )?;
    if !same_dir(&t.cfg.codex_dir, string(&init, "codexHome")) {
        return Err("mismatch");
    }
    c.send(&json!({"method":"initialized","params":{}}))?;
    let auth = call(t, c, 2, "account/read", json!({"refreshToken":false}))?;
    if auth["requiresOpenaiAuth"] == true && auth["account"].is_null() {
        return Err("login");
    }
    let mut args = json!({"cwd":t.session.row.cwd,"runtimeWorkspaceRoots":[t.session.row.cwd],"sandbox":"read-only",
        "approvalPolicy":"on-request","approvalsReviewer":"user",
        "config":{"thread_unload_delay_secs":0}});
    let (method, mode) = if t.session.external.is_empty() {
        args["historyMode"] = json!("paginated");
        ("thread/start", "new")
    } else {
        args["threadId"] = json!(t.session.external);
        args["excludeTurns"] = json!(true);
        ("thread/resume", "resume")
    };
    let opened = call(t, c, 3, method, args)?;
    let id = verify(&opened, &t.session.row.cwd, &t.session.external)?;
    if matches!(t.input.try_recv(), Ok(Input::Stop)) {
        return Err("cancelled");
    }
    t.bind(&id, mode, true)?;
    request(
        c,
        4,
        "turn/start",
        json!({"threadId":id,"clientUserMessageId":Uuid::new_v4().simple().to_string(),
        "input":[{"type":"text","text":t.messages[0].text,"text_elements":[]}],
        "approvalPolicy":"on-request","approvalsReviewer":"user",
        "sandboxPolicy":{"type":"readOnly","networkAccess":false}}),
    )?;
    watch(t, c, &id)
}

struct Approval {
    id: Value,
    allow: bool,
    refusal: &'static str,
}
fn approval(t: &Turn, c: &Peer, v: &Value, requests: &mut HashMap<String, Approval>) -> Result<()> {
    let p = &v["params"];
    let id = &v["id"];
    if requests.values().any(|a| a.id == *id) {
        return Ok(());
    }
    if v["method"] != "item/commandExecution/requestApproval"
        || t.stopping
        || string(p, "itemId").is_empty()
        || requests.len() >= 16
    {
        t.event(json!({"type":"skipped"}));
        return refuse(c, v);
    }
    let cmd = string(p, "command");
    let cwd = string(p, "cwd");
    let reason = string(p, "reason");
    let approved = p["availableDecisions"].as_array();
    let allow = safe_label(cmd)
        && safe_label(cwd)
        && same_dir(&t.session.row.cwd, cwd)
        && p["additionalPermissions"].is_null()
        && p["networkApprovalContext"].is_null()
        && matches!(string(p, "kind"), "" | "command" | "humanCommand")
        && approved.is_none_or(|a| a.iter().any(|v| v == "accept"));
    let refusal = if approved.is_none_or(|a| a.iter().any(|v| v == "decline")) {
        "decline"
    } else {
        "cancel"
    };
    let token = Uuid::new_v4().to_string();
    let allow = t.prompt(&token, cwd, cmd, reason, allow);
    requests.insert(
        token,
        Approval {
            id: id.clone(),
            allow,
            refusal,
        },
    );
    Ok(())
}

fn outcome(turn: &Value) -> Result<()> {
    match string(turn, "status") {
        "completed" => Ok(()),
        "interrupted" => Err("cancelled"),
        "failed" => Err(failure(&turn["error"])),
        _ => Err("wire"),
    }
}

fn watch(t: &mut Turn, c: &Peer, id: &str) -> Result<()> {
    let mut current = String::new();
    let mut early = VecDeque::<Value>::new();
    let mut pending = HashMap::<String, Approval>::new();
    loop {
        t.tick()?;
        while let Ok(command) = t.input.try_recv() {
            match command {
                Input::Stop if !t.stopping => {
                    t.cancel();
                    for (token, a) in pending.drain() {
                        reply(c, &a.id, json!({"decision":a.refusal}))?;
                        t.resolve(&token)
                    }
                    if !current.is_empty() {
                        request(
                            c,
                            5,
                            "turn/interrupt",
                            json!({"threadId":id,"turnId":current}),
                        )?
                    }
                }
                Input::Choose { token, allow } if !t.stopping => {
                    if let Some(a) = pending.remove(&token) {
                        reply(
                            c,
                            &a.id,
                            json!({"decision":if allow && a.allow{"accept"}else{a.refusal}}),
                        )?;
                        t.resolve(&token)
                    }
                }
                _ => (),
            }
        }
        let frame = if !current.is_empty() && !early.is_empty() {
            early.pop_front()
        } else {
            c.poll()?
        };
        let Some(v) = frame else { continue };
        if !v["method"].is_string() {
            if v["id"] == 4 && current.is_empty() {
                if !v["error"].is_null() {
                    return Err(failure(&v["error"]));
                }
                let turn = &v["result"]["turn"];
                let k = string(turn, "id");
                if k.is_empty() {
                    return Err("wire");
                }
                current = k.into();
                t.accepted();
                if t.stopping {
                    t.cancel();
                    request(
                        c,
                        5,
                        "turn/interrupt",
                        json!({"threadId":id,"turnId":current}),
                    )?;
                }
                if matches!(
                    string(turn, "status"),
                    "completed" | "failed" | "interrupted"
                ) {
                    t.confirmed_end = true;
                    return outcome(turn);
                }
            }
            continue;
        }
        if current.is_empty() {
            if early.len() > 64 {
                return Err("wire");
            }
            early.push_back(v);
            continue;
        }
        let p = &v["params"];
        if !v["id"].is_null() {
            if p["threadId"] == id && p["turnId"] == current {
                approval(t, c, &v, &mut pending)?
            } else {
                refuse(c, &v)?
            }
            continue;
        }
        if p["threadId"] != id {
            continue;
        }
        if v["method"] == "turn/completed" && p["turn"]["id"] == current {
            t.confirmed_end = true;
            return outcome(&p["turn"]);
        }
        if v["method"] == "serverRequest/resolved" {
            pending.retain(|key, a| {
                if a.id == p["requestId"] {
                    t.resolve(key);
                    false
                } else {
                    true
                }
            });
        }
        if p["turnId"] != current {
            continue;
        }
        match string(&v, "method") {
            "item/agentMessage/delta" | "item/plan/delta" => {
                t.update(string(p, "itemId"), string(p, "delta"), false)?
            }
            "item/completed" if matches!(string(&p["item"], "type"), "agentMessage" | "plan") => {
                t.update(string(&p["item"], "id"), string(&p["item"], "text"), true)?
            }
            "item/completed" if p["item"]["type"] == "commandExecution" => {
                let item = &p["item"];
                let actions = item["commandActions"].as_array();
                let mut tool = Tool {
                    kind: "execute".into(),
                    failed: item["status"] != "completed"
                        || item["exitCode"].as_i64().is_some_and(|code| code != 0),
                    ..Tool::default()
                };
                if let Some([a]) = actions.map(|v| v.as_slice())
                    && a["type"] == "read"
                {
                    let path = Path::new(string(a, "path"));
                    let name = if path.is_absolute() {
                        path.strip_prefix(&t.session.row.cwd).ok()
                    } else {
                        Some(path)
                    };
                    tool.kind = "read".into();
                    tool.path = name.and_then(|p| p.to_str()).unwrap_or("").into();
                }
                t.tool(tool);
            }
            _ => (),
        }
    }
}
