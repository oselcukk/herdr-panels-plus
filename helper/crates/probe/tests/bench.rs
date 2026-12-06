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
            let f = dd.join(format!("rollout-2026-12-{d:02}T00-00-00-{:08x}-0000-0000-0000-{:012x}.jsonl", d, i));
            std::fs::write(&f, "{}\n").unwrap();
            // Old threads: last written days ago (spread so the newest-16 rule has an order to pick from).
            let age = Duration::from_secs(3 * 86400 + (d * 100 + i) as u64 * 60);
            let when = std::time::SystemTime::now() - age;
            let times = std::os::windows::fs::FileTimesExt::set_created(std::fs::FileTimes::new().set_modified(when), when);
            std::fs::File::options().write(true).open(&f).unwrap().set_times(times).unwrap();
        }
    }
    // The held rollout is an old thread re-opened (resumed) by the holder: created and last written days
    // ago, and the newest of them (Windows may not show the holder's write until it closes the file).
    let held = day.join("00").join(format!("rollout-2026-12-00T00-00-00-{:08x}-0000-0000-0000-{:012x}.jsonl", 0, 0));
    let exe = cli(&home, "codex", &fakecli());
    let sleeper = cli(&home, "sleeper", &fakecli());
    let codex = spawn(&exe, &["app-server"], &[("FAKECLI_HOLD", held.display().to_string()), ("FAKECLI_WRITE", "1".into()), ("FAKECLI_SLEEP", "1800".into())]);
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
    let mut tenv = env.clone();
    tenv.push(("HERDRPLUS_PROBE_TIMING", "1".into()));
    let warm = run(&a, &tenv, 30);
    eprintln!("RESULT: bench timing of one round:\n{}", warm.stderr);
    let mut t: Vec<Duration> = (0..40).map(|_| run(&a, &env, 30).took).collect();
    t.sort();
    let p50 = t[t.len() / 2];
    let p95 = t[t.len() * 95 / 100];
    eprintln!("RESULT: bench {n} processes, 2000 rollouts: p50 {p50:?} p95 {p95:?} max {:?}", t.last().unwrap());
    // What the candidate filter saves: every rollout written since the holder started, so all 2,000 are asked.
    let t = std::time::Instant::now();
    for d in 0..20 {
        for i in 0..100 {
            let f = day.join(format!("{d:02}")).join(format!("rollout-2026-12-{d:02}T00-00-00-{:08x}-0000-0000-0000-{:012x}.jsonl", d, i));
            let _ = std::fs::OpenOptions::new().append(true).open(&f).and_then(|mut h| std::io::Write::write_all(&mut h, b"\n"));
        }
    }
    let all = run(&a, &tenv, 60);
    eprintln!("RESULT: bench with all 2000 rollouts written since the holder started ({:?} to touch): round took {:?}\n{}", t.elapsed(), all.took, all.stderr);
    assert!(warm.tagged("F").len() == 1, "{}", warm.stdout.lines().filter(|l| !l.starts_with("P ")).collect::<Vec<_>>().join("\n"));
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
