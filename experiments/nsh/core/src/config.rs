use crate::Result;
use serde::{Deserialize, Serialize};
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Agent {
    pub executable: PathBuf,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Codex,
    Acp,
    Demo,
    Pi,
}

pub struct Config {
    pub root: PathBuf,
    pub workspace: PathBuf,
    pub codex_dir: PathBuf,
    pub kettu_dir: PathBuf,
    pub worker: PathBuf,
    pub node: Option<PathBuf>,
    pub codex: Option<PathBuf>,
    pub pi: Option<PathBuf>,
    pub acp: Option<Agent>,
    pub config_issue: bool,
    demo_only: bool,
    home: PathBuf,
    path: std::ffi::OsString,
    _lock: File,
}

fn configured(name: &str, default: PathBuf) -> Result<PathBuf> {
    let p = env::var_os(name).map_or(default, PathBuf::from);
    if p.is_absolute() {
        Ok(p)
    } else {
        Err("invalidPath")
    }
}

pub fn mkdir(dir: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .map_err(|_| "storage")?;
    if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("storage");
    }
    Ok(())
}

pub fn read_small(path: &Path, max: u64) -> Result<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "storage")?;
    let m = file.metadata().map_err(|_| "storage")?;
    if !m.is_file() || m.len() > max {
        return Err("storage");
    }
    let mut bytes = Vec::with_capacity(m.len() as usize);
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "storage")?;
    if bytes.len() as u64 > max {
        return Err("storage");
    }
    Ok(bytes)
}

fn runnable(path: &Path) -> bool {
    path.is_absolute()
        && path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

fn find(override_key: &str, command: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    if let Some(path) = env::var_os(override_key) {
        let path = PathBuf::from(path);
        return runnable(&path).then_some(path);
    }
    dirs.iter().map(|d| d.join(command)).find(|p| runnable(p))
}

// An npm distribution includes a native program. Calling it directly avoids
// retaining the JS launcher for the whole turn. Keep other launchers intact.
fn native_codex(path: PathBuf) -> PathBuf {
    if let Ok(real) = path.canonicalize()
        && real.ends_with("@openai/codex/bin/codex.js")
    {
        let root = real.parent().unwrap().parent().unwrap();
        let arch = if cfg!(target_arch = "aarch64") {
            ("arm64", "aarch64")
        } else {
            ("x64", "x86_64")
        };
        let bin = root.join(format!(
            "node_modules/@openai/codex-darwin-{}/vendor/{}-apple-darwin/bin/codex",
            arch.0, arch.1
        ));
        if runnable(&bin) {
            return bin;
        }
    }
    path
}

fn agent(root: &Path) -> Result<Option<Agent>> {
    let path = root.join("acp.json");
    if !path.exists() {
        return Ok(None);
    }
    let a: Agent = serde_json::from_slice(&read_small(&path, 16384)?).map_err(|_| "badAgent")?;
    if !runnable(&a.executable) || a.args.len() > 64 || a.args.iter().any(|s| s.contains('\0')) {
        return Err("badAgent");
    }
    Ok(Some(a))
}

impl Config {
    pub fn load() -> Result<Self> {
        let home = env::home_dir()
            .filter(|p| p.is_absolute())
            .ok_or("invalidPath")?;
        let support = home.join("Library/Application Support");
        let root = configured("KETTU_NSH_HOME", support.join("Kettu NSH Lab"))?;
        let kettu_dir = configured("KETTU_USER_DATA", support.join("Kettu"))?;
        let codex_dir = configured("CODEX_HOME", home.join(".codex"))?;
        if [&home, &kettu_dir, &codex_dir].contains(&&root) {
            return Err("invalidPath");
        }
        mkdir(&root)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .custom_flags(libc::O_NOFOLLOW)
            .mode(0o600)
            .open(root.join("instance.lock"))
            .map_err(|_| "storage")?;
        lock.try_lock().map_err(|_| "busyProfile")?;
        let workspace = root.join("Workspace");
        for dir in [&workspace, &root.join("threads"), &root.join("pi")] {
            mkdir(dir)?;
        }
        let mut dirs: Vec<PathBuf> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .filter(|p| p.is_absolute())
            .collect();
        for p in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ] {
            dirs.push(PathBuf::from(p));
        }
        for p in [
            ".local/bin",
            ".local/share/mise/installs/node/latest/bin",
            ".local/share/mise/installs/npm-openai-codex/latest/bin",
            ".volta/bin",
            ".bun/bin",
            ".local/share/mise/shims",
            ".npm-global/bin",
        ] {
            dirs.push(home.join(p));
        }
        let path = env::join_paths(&dirs).map_err(|_| "invalidPath")?;
        let worker = env::current_exe()
            .map_err(|_| "worker")?
            .parent()
            .ok_or("worker")?
            .to_owned();
        let demo_only = root.join("demo-only").is_file();
        let acp = if demo_only { Ok(None) } else { agent(&root) };
        Ok(Config {
            demo_only,
            root,
            home,
            workspace,
            kettu_dir,
            codex_dir,
            worker,
            path,
            codex: find("KETTU_CODEX_BIN", "codex", &dirs).map(native_codex),
            pi: find("KETTU_NSH_PI_BIN", "pi", &dirs),
            node: find("KETTU_NSH_NODE", "node", &dirs),
            config_issue: acp.is_err(),
            acp: acp.unwrap_or(None),
            _lock: lock,
        })
    }

    pub fn launch(&self, exe: &Path) -> Command {
        let mut cmd = Command::new(exe);
        cmd.env_clear()
            .current_dir(&self.root)
            .env("HOME", &self.home)
            .env("PATH", &self.path);
        for name in [
            "TMPDIR",
            "LANG",
            "LC_ALL",
            "LC_CTYPE",
            "USER",
            "LOGNAME",
            "SHELL",
            "TERM",
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "NO_PROXY",
            "ALL_PROXY",
            "https_proxy",
            "http_proxy",
            "no_proxy",
            "all_proxy",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
        ] {
            if let Some(v) = env::var_os(name) {
                cmd.env(name, v);
            }
        }
        cmd
    }

    pub fn enabled(&self, p: Provider) -> bool {
        if self.demo_only && p != Provider::Demo {
            return false;
        }
        match p {
            Provider::Codex => self.codex.is_some(),
            Provider::Pi => self.node.is_some() && self.pi.is_some(),
            Provider::Demo => self.node.is_some() && self.worker.join("demo.mjs").is_file(),
            Provider::Acp => self.node.is_some() && self.acp.is_some(),
        }
    }

    pub fn identity(&self, p: Provider) -> Result<String> {
        match p {
            Provider::Codex => Ok(self.codex_dir.to_string_lossy().into_owned()),
            Provider::Pi => {
                let dir = configured("PI_CODING_AGENT_DIR", self.home.join(".pi/agent"))?;
                Ok(dir.to_string_lossy().into_owned())
            }
            Provider::Demo => Ok("demo".into()),
            Provider::Acp => {
                let a = self.acp.as_ref().ok_or("missingAgent")?;
                // Detect local config changes without storing command arguments in the transcript.
                use std::hash::{DefaultHasher, Hash, Hasher};
                let mut fingerprint = DefaultHasher::new();
                (&a.executable, &a.args).hash(&mut fingerprint);
                Ok(format!("{:016x}", fingerprint.finish()))
            }
        }
    }
}
