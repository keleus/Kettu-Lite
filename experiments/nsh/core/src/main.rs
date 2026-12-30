mod bridge;
mod codex;
mod config;
mod history;
mod process;
mod project;
mod store;
mod turn;

use config::{Config, Provider};
use history::Index;
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{self, SyncSender},
};
use std::thread;
use std::time::Duration;
use store::Session;
use turn::{Input, Turn};

type Failure = &'static str;
type Result<T> = std::result::Result<T, Failure>;
static STOP: AtomicBool = AtomicBool::new(false);
extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::Relaxed);
}

fn emit(v: Value) {
    let mut line = serde_json::to_vec(&v).unwrap();
    line.push(b'\n');
    let mut out = io::stdout().lock();
    if out.write_all(&line).and_then(|_| out.flush()).is_err() {
        STOP.store(true, Ordering::Relaxed)
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Command {
    List,
    Project {
        cwd: PathBuf,
    },
    Page {
        req: u64,
        id: String,
        before: Option<i64>,
    },
    Send {
        req: u64,
        provider: Provider,
        id: Option<String>,
        cwd: Option<PathBuf>,
        text: String,
    },
    Stop {
        req: u64,
    },
    Choose {
        req: u64,
        token: String,
        allow: bool,
    },
    Quit,
}
enum Event {
    Request(Command),
    Invalid,
    Finished(Value),
}
struct Active {
    req: u64,
    tx: SyncSender<Input>,
    handle: thread::JoinHandle<()>,
}

fn list(cfg: &Config) -> Result<Index> {
    let index = Index::load(cfg)?;
    emit(
        json!({"type":"index","workspace":cfg.workspace,"providers":([Provider::Codex,Provider::Pi,Provider::Acp,Provider::Demo]
        .into_iter().filter(|p|cfg.enabled(*p)).collect::<Vec<_>>()),"warnings":index.warnings}),
    );
    for rows in index.rows.chunks(64) {
        emit(json!({"type":"rows","rows":rows}));
    }
    emit(json!({"type":"ready"}));
    Ok(index)
}

fn serve(cfg: Arc<Config>) -> Result<()> {
    let mut index = list(&cfg)?;
    let (tx, rx) = mpsc::sync_channel(32);
    let requests = tx.clone();
    thread::spawn(move || {
        let mut r = io::stdin().lock();
        while let Ok(Some(b)) = process::read_frame(&mut r, 900 * 1024) {
            let v = serde_json::from_slice::<Command>(&b).map_or(Event::Invalid, Event::Request);
            let quit = matches!(v, Event::Request(Command::Quit));
            if requests.send(v).is_err() || quit {
                return;
            }
        }
        STOP.store(true, Ordering::Relaxed);
    });
    let mut active: Option<Active> = None;
    let mut next_req = 0;
    while !STOP.load(Ordering::Relaxed) {
        let ev = match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(e) => e,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => break,
        };
        let command = match ev {
            Event::Invalid => {
                emit(json!({"type":"error","error":"invalid"}));
                continue;
            }
            Event::Finished(v) => {
                if let Some(a) = active.take() {
                    let _ = a.handle.join();
                }
                emit(v);
                continue;
            }
            Event::Request(c) => c,
        };
        match command {
            Command::Quit => break,
            Command::Project { cwd } => {
                if active.is_none() {
                    let directory = if cwd.is_absolute() {
                        cwd.canonicalize().ok()
                    } else {
                        None
                    };
                    let branch = directory.as_deref().and_then(project::branch);
                    emit(json!({"type":"project","cwd":cwd,"directory":directory,"branch":branch}));
                }
            }
            Command::List => {
                if active.is_some() {
                    emit(json!({"type":"error","error":"busy"}));
                    continue;
                }
                match list(&cfg) {
                    Ok(l) => index = l,
                    Err(e) => emit(json!({"type":"error","error":e})),
                }
            }
            Command::Page { req, id, before } => {
                if active.is_some() {
                    emit(json!({"type":"page","req":req,"error":"busy"}));
                    continue;
                }
                match index.page(&cfg, &id, before) {
                    Ok(page) => {
                        for item in page.items {
                            emit(json!({"type":"entry","req":req,"item":item}));
                        }
                        emit(json!({"type":"page","req":req,"id":id,"before":page.before}));
                    }
                    Err(e) => emit(json!({"type":"page","req":req,"error":e})),
                }
            }
            Command::Send {
                req,
                provider,
                id,
                cwd,
                text,
            } => {
                if active.is_some() || req <= next_req {
                    emit(json!({"type":"error","req":req,"error":"busy"}));
                    continue;
                }
                next_req = req;
                let session =
                    match Session::prepare(&cfg, id.as_deref(), provider, cwd.as_deref(), &text) {
                        Ok(s) => s,
                        Err(e) => {
                            emit(json!({"type":"done","req":req,"error":e,"accepted":false}));
                            continue;
                        }
                    };
                let (commands, input) = mpsc::sync_channel(32);
                let turn = Turn::new(cfg.clone(), session, req, input, text);
                let done = tx.clone();
                let handle = thread::spawn(move || {
                    let v = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| turn.run()))
                        .unwrap_or_else(|_| json!({"type":"done","req":req,"error":"lost"}));
                    let _ = done.send(Event::Finished(v));
                });
                active = Some(Active {
                    req,
                    tx: commands,
                    handle,
                });
            }
            Command::Stop { req } => {
                if let Some(a) = &active
                    && req == a.req
                {
                    let _ = a.tx.try_send(Input::Stop);
                }
            }
            Command::Choose { req, token, allow } => {
                if let Some(a) = &active
                    && req == a.req
                    && token.len() <= 64
                {
                    let _ = a.tx.try_send(Input::Choose { token, allow });
                }
            }
        }
    }
    STOP.store(true, Ordering::Relaxed);
    drop(rx);
    if let Some(a) = active {
        let _ = a.tx.try_send(Input::Stop);
        let _ = a.handle.join();
    }
    Ok(())
}

fn main() {
    unsafe {
        libc::umask(0o077);
        libc::signal(libc::SIGTERM, stop as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, stop as *const () as libc::sighandler_t);
    }
    std::panic::set_hook(Box::new(|_| {}));
    if let Err(error) = Config::load().and_then(|c| serve(Arc::new(c))) {
        emit(json!({"type":"fatal","error":error}));
        std::process::exit(1);
    }
}
