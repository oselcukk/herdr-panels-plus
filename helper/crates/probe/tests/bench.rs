//! §11 test 9: ~300 processes and 2,000 rollouts; `round` p95 under 150 ms (one process start each).
#![cfg(windows)]

mod common;
use common::*;
use std::time::Duration;

#[test]
fn bench_round() {
    let home = tmp("bench");
    let day = home.join(".codex").join("sessions").join("2026").join("12");
    for d in 0..20 {
        let dd = day.join(format!("{d:02}"));
        std::fs::create_dir_all(&dd).unwrap();
        for i in 0..100 {
            std::fs::write(dd.join(format!("rollout-2026-12-{d:02}T00-00-00-{:08x}-0000-0000-0000-{:012x}.jsonl", d, i)), "{}\n").unwrap();
        }
    }
    let held = day.join("05").join(format!("rollout-2026-12-05T00-00-00-{:08x}-0000-0000-0000-{:012x}.jsonl", 5, 7));
    let exe = cli(&home, "codex", &fakecli());
    let sleeper = cli(&home, "sleeper", &fakecli());
    let codex = spawn(&exe, &["app-server"], &[("FAKECLI_HOLD", held.display().to_string())]);
    let base = procs().len();
    let mut fakes = Vec::new();
    while base + fakes.len() < 300 {
        let mut c = std::process::Command::new(&sleeper);
        c.env("FAKECLI_SLEEP", "600").stdout(std::process::Stdio::null());
        fakes.push(KillOnDrop(c.spawn().unwrap()));
    }
    std::thread::sleep(Duration::from_secs(2));
    let n = procs().len();
    let env = home_env(&home);
    let args = [format!("X:{}", codex.pid), format!("E:{}", codex.pid)];
    let a: Vec<&str> = std::iter::once("round").chain(args.iter().map(String::as_str)).collect();
    let warm = run(&a, &env, 30);
    assert!(warm.tagged("F").len() == 1, "{}", warm.stdout.lines().filter(|l| !l.starts_with("P ")).collect::<Vec<_>>().join("\n"));
    let mut t: Vec<Duration> = (0..40).map(|_| run(&a, &env, 30).took).collect();
    t.sort();
    let p50 = t[t.len() / 2];
    let p95 = t[t.len() * 95 / 100];
    eprintln!("RESULT: bench {n} processes, 2000 rollouts: p50 {p50:?} p95 {p95:?} max {:?}", t.last().unwrap());
    drop(fakes);
    assert!(p95 < Duration::from_millis(150), "p95 {p95:?}");
}

struct KillOnDrop(std::process::Child);
impl Drop for KillOnDrop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
