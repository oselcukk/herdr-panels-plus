//! `session`: the port of `SESSION_SCRIPT`. The first of the given pids, then of their descendants
//! (breadth first; Windows has shim layers between a terminal and the CLI), that has a Claude session
//! file: `<pid>\t<session json>`.

use crate::out::{line, one_line};
use crate::proc::Table;
use std::path::Path;

pub fn session(table: Option<&Table>, claude: &Path, pids: &[u32]) -> String {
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
