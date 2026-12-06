//! Shared helpers for the Windows integration tests (§11). Each test logs what it saw with `eprintln!`
//! under a "RISK:" or "RESULT:" prefix, so the CI log answers the design's open questions.
#![allow(dead_code)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

pub fn probe() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_herdrplus-probe"))
}

/// fakecli.exe next to the probe (`cargo build -p fakecli` first, same profile and target).
pub fn fakecli() -> PathBuf {
    if let Some(p) = std::env::var_os("FAKECLI") {
        return PathBuf::from(p);
    }
    let p = probe().with_file_name("fakecli.exe");
    assert!(p.is_file(), "build fakecli first: {}", p.display());
    p
}

static N: AtomicU32 = AtomicU32::new(0);

/// A fresh folder under the temp folder.
pub fn tmp(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("hp-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// fakecli copied as `<dir>/<name>.exe` (the process's image name is what the helper sees).
pub fn cli(dir: &Path, name: &str, from: &Path) -> PathBuf {
    let bin = dir.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let p = bin.join(format!("{name}.exe"));
    if !p.exists() {
        std::fs::copy(from, &p).unwrap();
    }
    p
}

pub struct Fake {
    pub child: Child,
    pub pid: u32,
}

impl Drop for Fake {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn wait_file(p: &Path, secs: u64) -> String {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(secs) {
        if let Ok(s) = std::fs::read_to_string(p) {
            if !s.is_empty() {
                return s;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("timed out waiting for {}", p.display());
}

/// Start `exe args` with `env`, wait until it says it holds everything.
pub fn spawn(exe: &Path, args: &[&str], env: &[(&str, String)]) -> Fake {
    let ready = exe.with_file_name(format!("ready-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let mut c = Command::new(exe);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::inherit()).env("FAKECLI_READY", &ready);
    for (k, v) in env {
        c.env(k, v);
    }
    let child = c.spawn().unwrap_or_else(|e| panic!("spawn {}: {e}", exe.display()));
    let pid = child.id();
    wait_file(&ready, 30);
    Fake { child, pid }
}

pub struct Out {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    pub took: Duration,
}

impl Out {
    pub fn lines(&self) -> Vec<&str> {
        self.stdout.lines().collect()
    }
    pub fn tagged(&self, tag: &str) -> Vec<Vec<&str>> {
        self.stdout.lines().filter(|l| l.split('\t').next() == Some(tag)).map(|l| l.split('\t').collect()).collect()
    }
}

/// Run the probe with `env` (on top of ours), killing it after `secs`.
pub fn run(args: &[&str], env: &[(&str, String)], secs: u64) -> Out {
    let mut c = Command::new(probe());
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (k, v) in env {
        c.env(k, v);
    }
    let t = Instant::now();
    let mut child = c.spawn().unwrap();
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let ro = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = std::io::Read::read_to_end(&mut so, &mut b);
        b
    });
    let re = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = std::io::Read::read_to_end(&mut se, &mut b);
        b
    });
    let status = loop {
        if let Some(s) = child.try_wait().unwrap() {
            break Some(s);
        }
        if t.elapsed() > Duration::from_secs(secs) {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let took = t.elapsed();
    let stdout = String::from_utf8_lossy(&ro.join().unwrap()).into_owned();
    let stderr = String::from_utf8_lossy(&re.join().unwrap()).into_owned();
    Out { code: status.and_then(|s| s.code()).unwrap_or(-1), stdout, stderr, took }
}

/// A fixture home: USERPROFILE, CLAUDE_CONFIG_DIR and CODEX_HOME pointing into `home`.
pub fn home_env(home: &Path) -> Vec<(&'static str, String)> {
    vec![
        ("USERPROFILE", home.display().to_string()),
        ("CLAUDE_CONFIG_DIR", home.join(".claude").display().to_string()),
        ("CODEX_HOME", home.join(".codex").display().to_string()),
    ]
}

/// `procs` as pid -> (ppid, start, name, argv json).
pub fn procs() -> HashMap<u32, (u32, f64, String, String)> {
    let o = run(&["procs"], &[], 30);
    assert_eq!(o.code, 0, "{}", o.stderr);
    o.stdout
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            Some((f[0].parse().ok()?, (f[1].parse().ok()?, f[2].parse().unwrap_or(0.0), f[3].to_string(), f.get(4).unwrap_or(&"").to_string())))
        })
        .collect()
}

pub fn enc(s: &str) -> String {
    hpcore_enc(s)
}

fn hpcore_enc(s: &str) -> String {
    let mut out = String::from("u:");
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || b == b'.' || b == b'-' {
            out.push(b as char);
        } else {
            out.push_str(&format!("_{b:02X}"));
        }
    }
    out
}

pub fn powershell(script: &str) -> String {
    let o = Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", script]).output().unwrap();
    format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
}

pub const PARENT: &str = "11111111-2222-3333-4444-555555555555";
pub const CHILD: &str = "66666666-7777-8888-9999-000000000000";
