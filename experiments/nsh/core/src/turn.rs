use crate::{
    Result, bridge, codex,
    config::{Config, Provider},
    emit,
    process::Peer,
    store::{MAX_REPLY, Msg, Session, Tool},
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, mpsc::Receiver};
use std::time::{Duration, Instant};

pub enum Input {
    Stop,
    Choose { token: String, allow: bool },
}

pub struct Turn {
    pub cfg: Arc<Config>,
    pub session: Session,
    pub req: u64,
    pub input: Receiver<Input>,
    pub messages: Vec<Msg>,
    parts: HashMap<String, usize>,
    bytes: usize,
    work_bytes: usize,
    pub begun: bool,
    pub stopping: bool,
    pub confirmed_end: bool,
    pub acknowledged: bool,
    pub deadline: Instant,
}

impl Turn {
    pub fn new(
        cfg: Arc<Config>,
        session: Session,
        req: u64,
        input: Receiver<Input>,
        text: String,
    ) -> Self {
        Self {
            cfg,
            session,
            req,
            input,
            messages: vec![Msg::of("user", text)],
            parts: HashMap::new(),
            bytes: 0,
            work_bytes: 0,
            begun: false,
            stopping: false,
            confirmed_end: false,
            acknowledged: false,
            deadline: Instant::now() + Duration::from_secs(45),
        }
    }
    pub fn event(&self, mut v: Value) {
        v["req"] = json!(self.req);
        emit(v);
    }
    pub fn bind(&mut self, id: &str, mode: &str, resumable: bool) -> Result<()> {
        if self.begun {
            return Err("wire");
        }
        self.session.bind(&self.cfg, id, mode, resumable)?;
        self.session.begin(&self.cfg, &self.messages[0])?;
        self.begun = true;
        self.event(json!({"type":"bound","row":self.session.row}));
        Ok(())
    }
    pub fn accepted(&mut self) {
        self.acknowledged = true;
        self.deadline = Instant::now() + Duration::from_secs(3600);
        self.event(json!({"type":"accepted"}))
    }
    pub fn update(&mut self, key: &str, text: &str, replace: bool) -> Result<()> {
        if text.is_empty() {
            return Ok(());
        }
        if key.len() > 1024 || key.is_empty() {
            return Err("wire");
        }
        let pos = if let Some(&p) = self.parts.get(key) {
            p
        } else {
            if self.parts.len() >= 512 {
                return Err("limitReply");
            }
            let p = self.messages.len();
            self.parts.insert(key.to_string(), p);
            self.messages.push(Msg::of("agent", String::new()));
            p
        };
        let s = &mut self.messages[pos].text;
        if replace && s == text {
            return Ok(());
        }
        if replace {
            self.bytes -= s.len();
        }
        if self.bytes + text.len() > MAX_REPLY {
            return Err("limitReply");
        }
        if replace {
            s.clear();
        }
        self.bytes += text.len();
        s.push_str(text);
        self.event(json!({"type":"message","part":pos,"text":text,"replace":replace}));
        Ok(())
    }
    pub fn tool(&mut self, mut tool: Tool) {
        if self.messages.len() >= 768
            || self.work_bytes >= 128 * 1024
            || !matches!(tool.kind.as_str(), "read" | "edit" | "execute" | "other")
        {
            return;
        }
        if tool.label.len() > 640 || !safe_label(&tool.label) || tool.label.contains(['\n', '\t']) {
            tool.label.clear()
        }
        if !safe_label(&tool.path)
            || tool.path.contains(['\n', '\t'])
            || tool.path.len() > 2048
            || std::path::Path::new(&tool.path)
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            tool.path.clear();
        }
        if tool.kind != "edit"
            || tool.failed
            || tool.path.is_empty()
            || tool.add.is_none()
            || tool.remove.is_none()
        {
            tool.add = None;
            tool.remove = None;
            tool.patch.clear();
        }
        if !safe_label(&tool.patch) || tool.patch.lines().count() > 120 {
            tool.patch.clear();
        }
        self.work_bytes += tool.label.len() + tool.path.len() + tool.patch.len() + 160;
        if self.work_bytes > 128 * 1024 {
            return;
        }
        self.event(json!({"type":"tool","part":self.messages.len(),"tool":tool}));
        self.messages.push(Msg {
            role: "tool".into(),
            text: String::new(),
            tool: Some(tool),
        });
    }
    pub fn prompt(&self, token: &str, cwd: &str, command: &str, reason: &str, allow: bool) -> bool {
        let displayable = safe_label(cwd)
            && (command.is_empty() || safe_label(command))
            && (reason.is_empty() || safe_label(reason))
            && cwd.len() + command.len() + reason.len() <= 6000;
        let permitted = displayable && !command.is_empty() && allow;
        let (cwd, command, reason) = if displayable {
            (cwd, command, reason)
        } else {
            ("", "", "")
        };
        self.event(json!({"type":"approval","token":token,"cwd":cwd,"command":command,"reason":reason,"allow":permitted}));
        permitted
    }
    pub fn resolve(&self, token: &str) {
        self.event(json!({"type":"resolved","token":token}))
    }
    pub fn tick(&mut self) -> Result<()> {
        if Instant::now() >= self.deadline {
            return Err(if self.stopping {
                "cancelled"
            } else {
                "timeout"
            });
        }
        Ok(())
    }
    pub fn cancel(&mut self) {
        self.stopping = true;
        self.deadline = Instant::now() + Duration::from_millis(1800);
    }
    fn invoke(&mut self) -> Result<()> {
        if matches!(self.input.try_recv(), Ok(Input::Stop)) {
            return Err("cancelled");
        }
        let direct = self.session.provider == Provider::Codex;
        let mut cmd = if direct {
            codex::command(self)?
        } else {
            bridge::command(self)?
        };
        let mut peer = Peer::spawn(&mut cmd)?;
        self.event(json!({"type":"running","bridge":!direct}));
        let result = if direct {
            codex::run(self, &peer)
        } else {
            bridge::run(self, &peer)
        };
        peer.close();
        if self.stopping && result.is_err() {
            Err("cancelled")
        } else {
            result
        }
    }
    pub fn run(mut self) -> Value {
        let mut result = self.invoke();
        if self.begun {
            let uncertain = matches!(
                result,
                Err("lost" | "timeout" | "wire" | "limitReply" | "mismatch")
            ) || (!self.acknowledged && result.is_err())
                || (result == Err("cancelled") && !self.confirmed_end);
            if let Err(reason) = result {
                self.messages.push(Msg::of("status", reason.into()));
            }
            if let Err(reason) = self.session.finish(&self.cfg, &self.messages, uncertain) {
                result = Err(reason)
            }
        }
        json!({"type":"done","req":self.req,"row":self.begun.then_some(&self.session.row),
            "error":result.err(),"accepted":self.acknowledged})
    }
}

pub fn safe_label(text: &str) -> bool {
    !text.trim().is_empty() && text.len()<=6000 && !text.chars().any(|c|
        (c.is_control() && c!='\n' && c!='\t') || matches!(c,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}'))
}
