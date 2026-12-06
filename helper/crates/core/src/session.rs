//! `session`: the port of `SESSION_SCRIPT`. The first of the given pids, then of their descendants
//! (breadth first; Windows has shim layers between a terminal and the CLI), that has a Claude session
//! file: `<pid>\t<session json>`. Then, always, `D\t<claude folder>`: the folder the helper reads
//! (`CLAUDE_CONFIG_DIR` or `~/.claude`), so the caller finds the session's transcript under
//! `<claude folder>/projects/` in the same place (PROTOCOL.md, `session`).

use crate::out::{field, line, one_line};
use crate::proc::Table;
use std::path::Path;

pub fn session(table: Option<&Table>, claude: &Path, pids: &[u32]) -> String {
    let mut out = find(table, claude, pids);
    line(&mut out, &["D", &field(&claude.to_string_lossy())]);
    out
}

fn find(table: Option<&Table>, claude: &Path, pids: &[u32]) -> String {
    let mut out = String::new();
    let try_pid = |pid: u32, out: &mut String| -> bool {
        match crate::scan::read(&claude.join("sessions").join(format!("{pid}.json"))) {
            Some(b) => {
                line(out, &[&pid.to_string(), &one_line(&b)]);
                true
            }
            None => false,
        }
    };
    for &p in pids {
        if p != 0 && try_pid(p, &mut out) {
            return out;
        }
    }
    if let Some(t) = table {
        for &p in pids {
            if p == 0 {
                continue;
            }
            for d in t.descendants(p, 4096) {
                if try_pid(d, &mut out) {
                    return out;
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // The folder the session came from is named, so the transcript is looked up there (not in ~/.claude).
    #[test]
    fn names_the_claude_folder() {
        let d = std::env::temp_dir().join(format!("hp-session-{}", std::process::id()));
        std::fs::create_dir_all(d.join("sessions")).unwrap();
        std::fs::write(d.join("sessions").join("7.json"), "{\"sessionId\":\"s\",\"cwd\":\"/p\"}").unwrap();
        let out = session(None, &d, &[7]);
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines[0], "7\t{\"sessionId\":\"s\",\"cwd\":\"/p\"}");
        assert_eq!(lines[1], format!("D\t{}", d.display()));
        // No session: still the folder.
        assert_eq!(session(None, &d, &[8]), format!("D\t{}\n", d.display()));
        let _ = std::fs::remove_dir_all(&d);
    }
}
