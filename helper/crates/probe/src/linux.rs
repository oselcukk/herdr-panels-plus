//! A test-only Linux host over /proc, so the differential test (helper/tests/differential.mjs) can run
//! the same core as Windows next to `LINUX_SCRIPT` on one fixture home. Not shipped.

use hpcore::proc::{Proc, Table};
use hpcore::round::Host;
use std::path::PathBuf;

pub struct ProcHost;

fn uid_of(status: &str) -> Option<u32> {
    status.lines().find_map(|l| l.strip_prefix("Uid:")).and_then(|r| r.split_whitespace().next()).and_then(|u| u.parse().ok())
}

fn boot_time() -> f64 {
    std::fs::read_to_string("/proc/stat").ok().and_then(|s| s.lines().find_map(|l| l.strip_prefix("btime ").and_then(|v| v.trim().parse().ok()))).unwrap_or(0.0)
}

// USER_HZ is 100 on every Linux the CI uses (no libc here to ask sysconf).
const HZ: f64 = 100.0;

impl Host for ProcHost {
    fn table(&self) -> Result<Table, String> {
        let me = std::fs::read_to_string("/proc/self/status").ok().and_then(|s| uid_of(&s)).ok_or("no /proc/self/status")?;
        let bt = boot_time();
        let mut out = Vec::new();
        for e in std::fs::read_dir("/proc").map_err(|e| e.to_string())?.flatten() {
            let Ok(pid) = e.file_name().to_string_lossy().parse::<u32>() else { continue };
            let d = e.path();
            let Ok(status) = std::fs::read_to_string(d.join("status")) else { continue };
            if uid_of(&status) != Some(me) {
                continue;
            }
            let Ok(stat) = std::fs::read_to_string(d.join("stat")) else { continue };
            let Some(close) = stat.rfind(')') else { continue };
            let name = stat[stat.find('(').map_or(0, |i| i + 1)..close].to_string();
            let f: Vec<&str> = stat[close + 2..].split_whitespace().collect();
            let ppid = f.get(1).and_then(|v| v.parse().ok()).unwrap_or(0);
            let start = f.get(19).and_then(|v| v.parse::<f64>().ok()).map(|t| bt + t / HZ);
            let argv: Vec<String> = std::fs::read(d.join("cmdline"))
                .map(|b| {
                    let mut v: Vec<String> = b.split(|&c| c == 0).map(|s| String::from_utf8_lossy(s).into_owned()).collect();
                    if v.last().is_some_and(String::is_empty) {
                        v.pop();
                    }
                    v
                })
                .unwrap_or_default();
            out.push(Proc { pid, ppid, start, argv, name });
        }
        Ok(Table::new(out))
    }
    fn now(&self) -> f64 {
        crate::now()
    }
    fn env_var(&self, pid: u32, name: &str) -> Option<String> {
        let b = std::fs::read(format!("/proc/{pid}/environ")).ok()?;
        let pre = format!("{name}=");
        b.split(|&c| c == 0).filter_map(|v| v.strip_prefix(pre.as_bytes())).next_back().map(|v| String::from_utf8_lossy(v).into_owned())
    }
    fn open_files(&self, pids: &[u32], _candidates: &mut dyn FnMut() -> Vec<(PathBuf, bool)>) -> Result<Vec<(u32, PathBuf)>, String> {
        let mut out = Vec::new();
        for &p in pids {
            let Ok(rd) = std::fs::read_dir(format!("/proc/{p}/fd")) else { continue };
            for e in rd.flatten() {
                if let Ok(t) = std::fs::read_link(e.path()) {
                    out.push((p, t));
                }
            }
        }
        Ok(out)
    }
}
