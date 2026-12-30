use crate::{
    Result,
    config::Provider,
    process::Peer,
    turn::{Input, Turn},
};
use serde_json::json;
use std::{collections::HashMap, process::Command};
use uuid::Uuid;

pub fn command(t: &Turn) -> Result<Command> {
    let path = t.cfg.worker.join("bridge.mjs");
    if !path.is_file() {
        return Err("worker");
    }
    let mut cmd = t.cfg.launch(t.cfg.node.as_ref().ok_or("missingAgent")?);
    cmd.args(["--max-old-space-size=96", "--no-warnings"])
        .arg(path);
    if t.session.provider == Provider::Pi {
        cmd.env("PI_OFFLINE", "1").env("PI_SKIP_VERSION_CHECK", "1");
        if let Some(v) = std::env::var_os("PI_CODING_AGENT_DIR") {
            cmd.env("PI_CODING_AGENT_DIR", v);
        }
    }
    Ok(cmd)
}

pub fn run(t: &mut Turn, c: &Peer) -> Result<()> {
    let cfg = &t.cfg;
    let (kind, exe, args) = match t.session.provider {
        Provider::Acp => {
            let agent = cfg.acp.as_ref().ok_or("missingAgent")?;
            ("acp", agent.executable.clone(), agent.args.clone())
        }
        Provider::Demo => (
            "acp",
            cfg.node.clone().ok_or("missingAgent")?,
            vec![cfg.worker.join("demo.mjs").to_string_lossy().into_owned()],
        ),
        Provider::Pi => ("pi", cfg.pi.clone().ok_or("missingAgent")?, vec![]),
        _ => return Err("invalid"),
    };
    let pi_dir = cfg.root.join("pi").join(&t.session.row.id);
    if kind == "pi" {
        crate::config::mkdir(&pi_dir)?
    }
    c.send(
        &json!({"type":"open","kind":kind,"executable":exe,"args":args,"cwd":t.session.row.cwd,
        "session":t.session.external,"dir":pi_dir}),
    )?;
    let mut pending: HashMap<String, (u32, bool)> = HashMap::new();
    loop {
        t.tick()?;
        while let Ok(msg) = t.input.try_recv() {
            match msg {
                Input::Stop if !t.stopping => {
                    t.cancel();
                    if !t.begun {
                        return Err("cancelled");
                    }
                    c.send(&json!({"type":"stop"}))?;
                }
                Input::Choose { token, allow } if !t.stopping => {
                    if let Some((id, enabled)) = pending.remove(&token) {
                        c.send(&json!({"type":"choose","id":id,"allow":allow && enabled}))?;
                        t.resolve(&token);
                    }
                }
                _ => (),
            }
        }
        let Some(v) = c.poll()? else { continue };
        match v["type"].as_str() {
            Some("bound") if !t.begun => {
                let mode = v["mode"].as_str().ok_or("wire")?;
                let new = t.session.external.is_empty();
                if (new && mode != "new") || (!new && !matches!(mode, "resume" | "load")) {
                    return Err("mismatch");
                }
                t.bind(
                    v["session"].as_str().ok_or("wire")?,
                    mode,
                    v["resumable"] == true,
                )?;
                c.send(&json!({"type":"prompt","text":t.messages[0].text}))?;
            }
            Some("accepted") if t.begun && !t.stopping && !t.acknowledged => t.accepted(),
            Some("tool") if t.begun => {
                t.tool(serde_json::from_value(v["tool"].clone()).map_err(|_| "wire")?);
            }
            Some("delta" | "replace") if t.begun => {
                t.update(
                    v["part"].as_str().ok_or("wire")?,
                    v["text"].as_str().ok_or("wire")?,
                    v["type"] == "replace",
                )?;
            }
            Some("approval") if t.begun && !t.stopping => {
                let id = v["id"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .ok_or("wire")?;
                if pending.len() >= 16 || pending.values().any(|x| x.0 == id) {
                    return Err("wire");
                }
                let token = Uuid::new_v4().to_string();
                let cmd = v["command"].as_str().ok_or("wire")?;
                let reason = v["reason"].as_str().ok_or("wire")?;
                let cwd = t.session.row.cwd.to_str().ok_or("invalidPath")?;
                let allow = t.prompt(&token, cwd, cmd, reason, v["allow"] == true);
                pending.insert(token, (id, allow));
            }
            Some("withdraw") if t.begun => {
                let id = v["id"].as_u64().ok_or("wire")?;
                pending.retain(|token, (request, _)| {
                    if u64::from(*request) == id {
                        t.resolve(token);
                        return false;
                    }
                    true
                });
            }
            Some("end") if t.begun && t.acknowledged => {
                t.confirmed_end = true;
                if v["reason"] == "cancelled" || t.stopping {
                    return Err("cancelled");
                }
                return if v["reason"] == "ok" {
                    Ok(())
                } else {
                    Err("agent")
                };
            }
            Some("failure") => {
                return Err(match v["code"].as_str() {
                    Some("resume") => "resume",
                    Some("unsupported") => "unsupported",
                    Some("unavailable") => "missingAgent",
                    Some("incompatible") => "incompatible",
                    Some("login") => "login",
                    Some("cancelled") => "cancelled",
                    Some("agent") => "agent",
                    _ => "lost",
                });
            }
            _ if t.stopping => continue,
            _ => return Err("wire"),
        }
    }
}
