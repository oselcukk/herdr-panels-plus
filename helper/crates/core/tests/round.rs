//! `round` over a simulated host: fixture files on disk, a made-up process table (pid reuse included),
//! open files and environments given by the test.

use hpcore::proc::{Proc, Table};
use hpcore::round::{codex_threads, round, Dirs, Host};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

struct Fake {
    procs: Vec<Proc>,
    env: HashMap<u32, String>,
    open: Vec<(u32, PathBuf)>,
    refuse: bool,
}

impl Host for Fake {
    fn table(&self) -> Result<Table, String> {
        Ok(Table::new(self.procs.clone()))
    }
    fn now(&self) -> f64 {
        10_000.0
    }
    fn env_var(&self, pid: u32, _name: &str) -> Option<String> {
        self.env.get(&pid).cloned()
    }
    fn open_files(&self, pids: &[u32], candidates: &mut dyn FnMut() -> Vec<(PathBuf, bool)>) -> Result<Vec<(u32, PathBuf)>, String> {
        if self.refuse {
            return Err("class refused".into());
        }
        let c: Vec<PathBuf> = candidates().into_iter().map(|(p, _)| p).collect();
        Ok(self.open.iter().filter(|(p, f)| pids.contains(p) && c.contains(f)).cloned().collect())
    }
}

fn p(pid: u32, ppid: u32, start: f64, argv: &[&str]) -> Proc {
    Proc { pid, ppid, start: Some(start), argv: argv.iter().map(|s| s.to_string()).collect(), name: "x.exe".into() }
}

fn home(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("hpcore-round-{}-{tag}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn w(p: &Path, s: &str) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, s).unwrap();
}

fn tagged<'a>(out: &'a str, tag: &str) -> Vec<Vec<&'a str>> {
    out.lines().filter(|l| l.split('\t').next() == Some(tag)).map(|l| l.split('\t').collect()).collect()
}

#[test]
fn processes_sessions_env_and_pid_reuse() {
    let h = home("a");
    let dirs = Dirs::new(h.clone(), None, Some("~/.codex"));
    w(&h.join(".claude/sessions/20.json"), "{\"sessionId\":\"s\",\n\"cwd\":\"/p\"}");
    w(&h.join(".claude/sessions/21.json"), "{}");
    w(&h.join(".codex/config.toml"), "model_reasoning_effort = \"high\"\n  model = \"gpt-x\"\r\n");
    w(&h.join(".gemini/antigravity-cli/settings.json"), "{\n\"model\": \"g\"}");
    let host = Fake {
        // 30's parent pid 5 now names a process started after 30: stale -> 0.
        procs: vec![
            p(5, 1, 9_000.0, &["new"]),
            p(20, 5, 9_500.0, &["C:\\n\\node.exe", "C:\\c\\claude.js", "-p", "hi"]),
            p(30, 5, 8_000.0, &["codex.exe", "exec", "x"]),
        ],
        env: HashMap::from([(30, "t42".to_string())]),
        open: vec![],
        refuse: false,
    };
    let args: Vec<String> = ["E:30", "E:30:8002", "E:30:8100", "E:99", "X:30:1", "junk", "C:bad/slug:s:0"].iter().map(|s| s.to_string()).collect();
    let out = round(&host, &dirs, "V\t1\t0\tx64\t\n", &args);
    assert!(out.starts_with("V\t1\t0\tx64\t\n"));
    assert!(out.contains("P 30 0 33:20 codex exec x\n"), "{out}");
    assert!(out.contains("P 20 5 08:20 C:/n/node C:/c/claude -p hi\n"), "{out}");
    assert_eq!(tagged(&out, "C"), vec![vec!["C", "20", "{\"sessionId\":\"s\",\"cwd\":\"/p\"}"]]);
    assert_eq!(tagged(&out, "K"), vec![vec!["K", "codex", "  model = \"gpt-x\""], vec!["K", "agy", "{\"model\": \"g\"}"]]);
    assert_eq!(tagged(&out, "E"), vec![vec!["E", "30", "t42"], vec!["E", "30", "t42"], vec!["E", "99", ""]]);
    assert!(tagged(&out, "F").is_empty());
}

#[test]
fn codex_section_and_refusal() {
    let h = home("b");
    let dirs = Dirs::new(h.clone(), None, None);
    let id = "11111111-2222-3333-4444-555555555555";
    let r = h.join(".codex/sessions/2026/12/06").join(format!("rollout-2026-12-06T00-00-00-{id}.jsonl"));
    w(&r, "{}\n");
    let host = Fake { procs: vec![p(7, 1, 1.0, &["codex"])], env: HashMap::new(), open: vec![(7, r.clone())], refuse: false };
    let out = round(&host, &dirs, "", &["X:7".to_string()]);
    assert_eq!(tagged(&out, "F"), vec![vec!["F", id]]);
    // No state DB: the section says so and prints no Q.
    assert!(tagged(&out, "!").iter().any(|l| l[1] == "codex-db"), "{out}");
    assert!(tagged(&out, "Q").is_empty());
    let ct = codex_threads(&host, &dirs, "");
    assert!(ct.starts_with(&format!("F\t{id}\n")), "{ct}");
    let refused = Fake { refuse: true, ..host };
    let out = round(&refused, &dirs, "", &["X:7".to_string()]);
    assert_eq!(tagged(&out, "!")[0][1], "codex-open");
    assert!(tagged(&out, "F").is_empty());
}
