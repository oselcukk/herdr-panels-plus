//! `herdrplus-probe`: the native helper for herdr-panels-plus on Windows. See helper/PROTOCOL.md.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod win;
// The `trash` verdict: pure, tested on every platform, used by `win::trash`.
#[cfg_attr(not(all(windows, feature = "trash")), allow(dead_code))]
mod verdict;

use hpcore::argenc::decode;
use hpcore::round::{Dirs, Host};
use std::io::Write;
use std::path::PathBuf;

pub const BUILD_ARCH: &str = if cfg!(target_arch = "x86_64") {
    "x64"
} else if cfg!(target_arch = "aarch64") {
    "arm64"
} else if cfg!(target_arch = "x86") {
    "x86"
} else {
    "unknown"
};

pub fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

#[cfg(windows)]
fn host() -> Option<Box<dyn Host>> {
    Some(Box::new(win::WinHost))
}
#[cfg(target_os = "linux")]
fn host() -> Option<Box<dyn Host>> {
    Some(Box::new(linux::ProcHost))
}
#[cfg(not(any(windows, target_os = "linux")))]
fn host() -> Option<Box<dyn Host>> {
    None
}

#[cfg(windows)]
fn native_arch() -> &'static str {
    win::native_arch()
}
#[cfg(not(windows))]
fn native_arch() -> &'static str {
    BUILD_ARCH
}

#[cfg(windows)]
fn home() -> PathBuf {
    win::home()
}
#[cfg(not(windows))]
fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").unwrap_or_default())
}

fn dirs() -> Dirs {
    let claude = std::env::var("CLAUDE_CONFIG_DIR").ok();
    let codex = std::env::var("CODEX_HOME").ok();
    Dirs::new(home(), claude.as_deref(), codex.as_deref())
}

const TRASH: bool = cfg!(all(windows, feature = "trash"));

/// `V\t1\t<semver>\t<native arch>\t<flags>`: flags comma-separated; `trash` only when Delete is built in.
fn header() -> String {
    format!("V\t{}\t{}\t{}\t{}\n", hpcore::PROTOCOL, hpcore::VERSION, native_arch(), if TRASH { "trash" } else { "" })
}

fn version() -> String {
    header()
}

const USAGE: &str = "usage: herdrplus-probe version | round [C:<slug>:<sid>:<off>[:<key>]|X:<pid>[:<start>]|G:<pid>[:<start>]|E:<pid>[:<start>]|T:<conv>:<mtime>]... | session <pid>... | edits <subdir|-> [<file> <offset> <cwd>]... | roots <dir>... | codex-threads | trash <path> | reveal <path> | procs [--cwd]\n";

fn main() {
    let args: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let (code, out, err) = run(&args);
    let mut so = std::io::stdout().lock();
    let _ = so.write_all(out.as_bytes());
    let _ = so.flush();
    if !err.is_empty() {
        let _ = writeln!(std::io::stderr(), "herdrplus-probe: {err}");
    }
    std::process::exit(code);
}

/// A failure of a subcommand whose non-zero exit would switch the helper off: exit 0 and a `!` line.
fn soft(section: &str, msg: &str) -> (i32, String, String) {
    let mut out = String::new();
    hpcore::out::failed(&mut out, section, msg);
    (0, out, String::new())
}

fn decoded(args: &[String]) -> Result<Vec<String>, String> {
    args.iter().map(|a| decode(a)).collect()
}

fn run(args: &[String]) -> (i32, String, String) {
    let Some(cmd) = args.first() else { return (1, String::new(), USAGE.into()) };
    let rest = &args[1..];
    if cmd == "version" {
        return (0, version(), String::new());
    }
    let Some(h) = host() else { return soft(cmd, "this OS has no host") };
    let h = h.as_ref();
    match cmd.as_str() {
        "round" => (0, hpcore::round::round(h, &dirs(), &header(), rest), String::new()),
        "codex-threads" => (0, hpcore::round::codex_threads(h, &dirs(), &header()), String::new()),
        "session" => {
            let pids: Vec<u32> = rest.iter().filter_map(|a| decode(a).ok()?.trim().parse().ok()).collect();
            let t = h.table().ok();
            (0, hpcore::session::session(t.as_ref(), &dirs().claude, &pids), String::new())
        }
        "edits" => match decoded(rest) {
            Err(e) => soft("args", &e),
            Ok(a) if a.is_empty() => soft("args", "edits needs <subdir|->"),
            Ok(a) => {
                let mut files = Vec::new();
                for t in a[1..].as_chunks::<3>().0 {
                    files.push((t[0].clone(), t[1].trim().parse::<i64>().unwrap_or(-1), t[2].clone()));
                }
                (0, hpcore::edits::edits(&a[0], &files), String::new())
            }
        },
        "roots" => match decoded(rest) {
            Err(e) => soft("args", &e),
            Ok(a) => (0, hpcore::roots::roots(&home(), &a), String::new()),
        },
        "procs" => procs(h, rest.iter().any(|a| a == "--cwd")),
        "trash" => match decoded(rest).ok().and_then(|a| a.into_iter().next()) {
            None => (1, String::new(), USAGE.into()),
            Some(p) => trash(&p),
        },
        "reveal" => match decoded(rest).ok().and_then(|a| a.into_iter().next()) {
            None => (1, String::new(), USAGE.into()),
            Some(p) => reveal(&p),
        },
        #[cfg(windows)]
        "env" => {
            // Debugging and tests: `env <pid> [name]` -> "<native|wow64>\t<value>" or an error.
            let pid = rest.first().and_then(|p| p.parse::<u32>().ok()).unwrap_or(0);
            let name = rest.get(1).map(String::as_str).unwrap_or(hpcore::round::ENV_NAME);
            match win::process::env_var(pid, name) {
                Ok((v, how)) => {
                    (0, format!("{}\t{}\n", if how == win::process::EnvRead::Native { "native" } else { "wow64" }, v.unwrap_or_default()), String::new())
                }
                Err(e) => (1, String::new(), e),
            }
        }
        _ => (1, String::new(), USAGE.into()),
    }
}

/// `<pid>\t<ppid>\t<start>\t<name>\t<argv json>[\t<cwd>]` per process (ppid as `P` prints it).
fn procs(h: &dyn Host, with_cwd: bool) -> (i32, String, String) {
    let t = match h.table() {
        Ok(t) => t,
        Err(e) => return soft("procs", &e),
    };
    let mut out = String::new();
    for p in &t.procs {
        let start = p.start.map(|s| format!("{s:.3}")).unwrap_or_default();
        let argv = serde_json::to_string(&p.argv).unwrap_or_default();
        out.push_str(&format!("{}\t{}\t{}\t{}\t{}", p.pid, t.ppid(p), start, hpcore::out::field(&p.name), argv));
        if with_cwd {
            out.push('\t');
            out.push_str(&hpcore::out::field(&cwd(p.pid).unwrap_or_default()));
        }
        out.push('\n');
    }
    (0, out, String::new())
}

#[cfg(windows)]
fn cwd(pid: u32) -> Option<String> {
    win::process::cwd(pid)
}
#[cfg(not(windows))]
fn cwd(pid: u32) -> Option<String> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok().map(|p| p.to_string_lossy().into_owned())
}

#[cfg(all(windows, feature = "trash"))]
fn trash(p: &str) -> (i32, String, String) {
    let o = win::trash::trash(p);
    (o.code, String::new(), o.message)
}
#[cfg(not(all(windows, feature = "trash")))]
fn trash(_p: &str) -> (i32, String, String) {
    (1, String::new(), "Delete is off in this build (version says \"trash off\"); nothing was deleted".into())
}

#[cfg(windows)]
fn reveal(p: &str) -> (i32, String, String) {
    let (code, msg) = win::reveal::reveal(p);
    (code, String::new(), if code == 0 { String::new() } else { msg })
}
#[cfg(not(windows))]
fn reveal(_p: &str) -> (i32, String, String) {
    (1, String::new(), "reveal is Windows only".into())
}

#[cfg(test)]
mod tests {
    // The release is 0.2.0; the protocol the mods' handshake checks stays 1.
    #[test]
    fn version_line() {
        let v = super::version();
        let f: Vec<&str> = v.trim_end().split('\t').collect();
        assert_eq!(&f[..3], &["V", "1", "0.2.0"], "{v:?}");
    }
}
