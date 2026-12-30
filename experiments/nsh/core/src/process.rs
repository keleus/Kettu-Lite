use crate::{Result, STOP};
use serde_json::Value;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::Ordering,
    mpsc::{Receiver, RecvTimeoutError, SyncSender, sync_channel},
};
use std::thread;
use std::time::{Duration, Instant};

// Read bytes up to a hard ceiling even when a peer never sends a newline.
pub fn read_frame(r: &mut impl BufRead, max: usize) -> io::Result<Option<Vec<u8>>> {
    let mut b = Vec::new();
    let n = r.take(max as u64 + 1).read_until(b'\n', &mut b)?;
    if n == 0 {
        return Ok(None);
    }
    if n > max || b.last() != Some(&b'\n') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(Some(b))
}

pub struct Peer {
    child: Child,
    tx: Option<SyncSender<Vec<u8>>>,
    rx: Receiver<Result<Value>>,
    ended: bool,
}

impl Peer {
    pub fn spawn(cmd: &mut Command) -> Result<Self> {
        let mut child = cmd
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "spawn")?;
        let mut input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let (tx, frames) = sync_channel::<Vec<u8>>(32);
        let (sender, rx) = sync_channel(8);
        thread::spawn(move || {
            for bytes in frames {
                if input.write_all(&bytes).and_then(|_| input.flush()).is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            loop {
                let frame = match read_frame(&mut output, 8 * 1024 * 1024) {
                    Ok(Some(b)) => serde_json::from_slice::<Value>(&b).map_err(|_| "wire"),
                    Ok(None) => return,
                    Err(_) => Err("wire"),
                };
                let bad = frame.is_err();
                if sender.send(frame).is_err() || bad {
                    return;
                }
            }
        });
        Ok(Self {
            child,
            tx: Some(tx),
            rx,
            ended: false,
        })
    }

    pub fn send(&self, v: &Value) -> Result<()> {
        let mut b = serde_json::to_vec(v).map_err(|_| "wire")?;
        b.push(b'\n');
        self.tx
            .as_ref()
            .ok_or("lost")?
            .try_send(b)
            .map_err(|_| "lost")
    }

    pub fn poll(&self) -> Result<Option<Value>> {
        if STOP.load(Ordering::Relaxed) {
            return Err("cancelled");
        }
        match self.rx.recv_timeout(Duration::from_millis(25)) {
            Ok(r) => r.map(Some),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err("lost"),
        }
    }

    fn gone(&mut self, group: i32, ms: u64) -> bool {
        let end = Instant::now() + Duration::from_millis(ms);
        loop {
            let reaped = matches!(self.child.try_wait(), Ok(Some(_)));
            // Only signal the private process group we created for this turn.
            if reaped && unsafe { libc::kill(-group, 0) } != 0 {
                return true;
            }
            if Instant::now() >= end {
                return false;
            }
            thread::sleep(Duration::from_millis(8));
        }
    }

    pub fn close(&mut self) {
        if self.ended {
            return;
        }
        self.ended = true;
        self.tx.take();
        let pg = self.child.id() as i32;
        if pg <= 1 {
            return;
        }
        let quitting = STOP.load(Ordering::Relaxed);
        if self.gone(pg, if quitting { 0 } else { 450 }) {
            return;
        }
        unsafe {
            libc::kill(-pg, libc::SIGTERM);
        }
        if self.gone(pg, if quitting { 35 } else { 220 }) {
            return;
        }
        unsafe {
            libc::kill(-pg, libc::SIGKILL);
        }
        let _ = self.child.wait();
    }
}
impl Drop for Peer {
    fn drop(&mut self) {
        self.close();
    }
}
