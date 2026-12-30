use crate::config::read_small;
use std::path::Path;

// Look only at the chosen checkout. Do not invoke git, honor repository
// configuration, run hooks or scan directories from imported sessions.
pub fn branch(path: &Path) -> Option<String> {
    if !path.is_absolute() {
        return None;
    }
    let dot = path.join(".git");
    let kind = dot.symlink_metadata().ok()?;
    let git = if kind.is_dir() {
        dot
    } else if kind.is_file() {
        let text = String::from_utf8(read_small(&dot, 4096).ok()?).ok()?;
        let path = Path::new(text.trim_end().strip_prefix("gitdir: ")?);
        let dir = dot.parent()?.join(path).canonicalize().ok()?;
        if dir.parent()?.file_name()? != "worktrees"
            || dir.parent()?.parent()?.file_name()? != ".git"
        {
            return None;
        }
        let back = String::from_utf8(read_small(&dir.join("gitdir"), 4096).ok()?).ok()?;
        if dir.join(back.trim_end()).canonicalize().ok()? != dot {
            return None;
        }
        dir
    } else {
        return None;
    };
    let head = String::from_utf8(read_small(&git.join("HEAD"), 1024).ok()?).ok()?;
    let name = head.trim_end().strip_prefix("ref: refs/heads/")?;
    if !crate::turn::safe_label(name) || name.chars().any(char::is_whitespace) {
        return None;
    }
    Some(name.into())
}
