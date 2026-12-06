//! A stand-in for `codex.exe`, `claude.exe` and `agy.exe` in the helper's tests: copied under those
//! names and started with the real CLIs' argument shapes. What it does comes from the environment, so
//! the argv stays the CLI's:
//!   FAKECLI_HOLD      `;`-separated files to hold open (appending, all sharing, as a log writer would)
//!   FAKECLI_WRITE     set: append one line to each held file (Codex writes its rollout when it opens it)
//!   FAKECLI_HOLD_DIR  `;`-separated folders to hold a handle on (FILE_FLAG_BACKUP_SEMANTICS on Windows)
//!   FAKECLI_PIPE      set: one thread blocks forever reading a synchronous anonymous pipe
//!   FAKECLI_ORPHAN    a file: start a copy of itself (same argv), write the copy's pid there, exit
//!   FAKECLI_READY     a file: written with our pid once everything above is held
//!   FAKECLI_SLEEP     seconds to live (default 300)

use std::fs::OpenOptions;
use std::io::Read;
use std::time::Duration;

fn list(k: &str) -> Vec<String> {
    std::env::var(k).ok().map(|v| v.split(';').filter(|s| !s.is_empty()).map(str::to_string).collect()).unwrap_or_default()
}

#[cfg(windows)]
fn open_dir(p: &str) -> std::io::Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    OpenOptions::new().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(p)
}
#[cfg(not(windows))]
fn open_dir(p: &str) -> std::io::Result<std::fs::File> {
    std::fs::File::open(p)
}

fn write_atomic(path: &str, text: &str) {
    let tmp = format!("{path}.tmp");
    std::fs::write(&tmp, text).expect("write ready file");
    std::fs::rename(&tmp, path).expect("rename ready file");
}

#[allow(clippy::zombie_processes)] // the orphan is the point
fn main() {
    if let Ok(f) = std::env::var("FAKECLI_ORPHAN") {
        let me = std::env::current_exe().expect("current_exe");
        let child = std::process::Command::new(me).args(std::env::args_os().skip(1)).env_remove("FAKECLI_ORPHAN").spawn().expect("spawn copy");
        write_atomic(&f, &child.id().to_string());
        return;
    }
    let mut keep = Vec::new();
    for p in list("FAKECLI_HOLD") {
        let mut f = OpenOptions::new().append(true).create(true).open(&p).unwrap_or_else(|e| panic!("hold {p}: {e}"));
        if std::env::var_os("FAKECLI_WRITE").is_some() {
            std::io::Write::write_all(&mut f, b"{\"type\":\"fakecli_open\"}\n").expect("write held file");
        }
        keep.push(f);
    }
    for p in list("FAKECLI_HOLD_DIR") {
        keep.push(open_dir(&p).unwrap_or_else(|e| panic!("hold dir {p}: {e}")));
    }
    let mut pipe_end = None;
    if std::env::var_os("FAKECLI_PIPE").is_some() {
        let (mut r, w) = std::io::pipe().expect("pipe");
        pipe_end = Some(w);
        std::thread::spawn(move || {
            let mut b = [0u8; 1];
            let _ = r.read(&mut b);
        });
        std::thread::sleep(Duration::from_millis(200));
    }
    if let Ok(f) = std::env::var("FAKECLI_READY") {
        write_atomic(&f, &std::process::id().to_string());
    }
    let secs = std::env::var("FAKECLI_SLEEP").ok().and_then(|s| s.parse().ok()).unwrap_or(300);
    std::thread::sleep(Duration::from_secs(secs));
    drop(keep);
    drop(pipe_end);
}
