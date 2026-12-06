//! §11 tests 1–6 and 8 on a real Windows runner, with fakecli standing in for the CLIs.
#![cfg(windows)]

mod common;
use common::*;
use std::io::Write;
use std::path::Path;
use std::time::Duration;

fn codex_home(home: &Path) -> (std::path::PathBuf, std::path::PathBuf, rusqlite::Connection) {
    let x = home.join(".codex");
    let day = x.join("sessions").join("2026").join("12").join("06");
    std::fs::create_dir_all(&day).unwrap();
    let parent = day.join(format!("rollout-2026-12-06T01-02-03-{PARENT}.jsonl"));
    let child = day.join(format!("rollout-2026-12-06T01-02-04-{CHILD}.jsonl"));
    std::fs::write(&parent, "{\"type\":\"session_meta\"}\n{\"payload\":{\"type\":\"task_started\"}}\n{\"x\":{\"type\":\"task_started\"}}\n").unwrap();
    std::fs::write(&child, "{\"y\":{\"type\":\"task_complete\"}}\n").unwrap();
    let db = rusqlite::Connection::open(x.join("state_5.sqlite")).unwrap();
    db.pragma_update(None, "journal_mode", "WAL").unwrap();
    db.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    db.execute_batch(
        "create table threads(id text primary key, name text, cwd text, created_at_ms integer, rollout_path text, agent_nickname text, agent_path text, model text, reasoning_effort text);
         create table thread_spawn_edges(parent_thread_id text, child_thread_id text);",
    )
    .unwrap();
    // Written after WAL mode with autocheckpoint off: the rows live only in the WAL while `db` is open.
    db.execute("insert into threads values (?1,'main','C:\\proj',1765000000000,?2,null,null,'gpt-x','high')", (PARENT, parent.display().to_string())).unwrap();
    db.execute("insert into threads values (?1,null,'C:\\proj',1765000001000,?2,'Ada','/root/ada','gpt-y',null)", (CHILD, child.display().to_string()))
        .unwrap();
    db.execute("insert into thread_spawn_edges values (?1,?2)", (PARENT, CHILD)).unwrap();
    (parent, child, db)
}

#[test]
fn t0_version() {
    let o = run(&["version"], &[], 20);
    eprintln!("RESULT: version -> {:?}", o.stdout);
    assert_eq!(o.code, 0);
    let f: Vec<&str> = o.stdout.trim_end_matches('\n').split('\t').collect();
    assert_eq!(&f[..2], &["V", "1"]);
    assert!(matches!(f[3], "x64" | "arm64"), "{f:?}");
    assert_eq!(f.len(), 5, "{f:?}");
    assert_eq!(f[4].split(',').any(|x| x == "trash"), cfg!(feature = "trash"));
    let o = run(&["round"], &[], 20);
    assert!(o.stdout.starts_with("V\t1\t"), "{}", o.stdout);
}

#[test]
fn t1_codex_exec_rollout_env_db() {
    let home = tmp("codex");
    let (parent, _child, _db) = codex_home(&home);
    let exe = cli(&home, "codex", &fakecli());
    let f = spawn(
        &exe,
        &["exec", "task one", "-m", "gpt-x"],
        &[("HC_TERMINAL_ID", "t42".into()), ("FAKECLI_HOLD", parent.display().to_string()), ("FAKECLI_WRITE", "1".into())],
    );
    let env = home_env(&home);
    let o = run(&["round", &format!("X:{}", f.pid), &format!("E:{}", f.pid)], &env, 20);
    eprintln!("RESULT: t1 round took {:?}\n{}", o.took, o.stdout.lines().filter(|l| !l.starts_with("P ")).collect::<Vec<_>>().join("\n"));
    assert_eq!(o.code, 0, "{}", o.stderr);
    assert!(o.stdout.starts_with("V\t1\t"));
    let p = o.lines().into_iter().find(|l| l.starts_with(&format!("P {} ", f.pid))).expect("P line").to_string();
    eprintln!("RESULT: t1 P line: {p}");
    let args = p.splitn(5, ' ').nth(4).unwrap();
    let w0 = args.split(' ').next().unwrap();
    assert!(w0.ends_with("/codex"), "word 0 must read as codex: {args}");
    assert!(!w0.contains('\\'));
    assert!(args.ends_with(" exec task one -m gpt-x"), "{args}");
    assert!(o.tagged("E").iter().any(|e| e[1] == f.pid.to_string() && e[2] == "t42"), "E line");
    assert!(!o.stdout.contains("!\t"), "a section failed: {}", o.stdout);
    assert_eq!(o.tagged("F"), vec![vec!["F", PARENT]], "only the held rollout");
    let q = o.tagged("Q");
    assert_eq!(q.len(), 1);
    let rows: serde_json::Value = serde_json::from_str(q[0][1]).unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2, "parent and child from the WAL: {rows:?}");
    let ch = rows.iter().find(|r| r["id"] == CHILD).unwrap();
    assert_eq!(ch["parent"], PARENT);
    assert_eq!(ch["nick"], "Ada");
    let w = o.tagged("W");
    let wp = w.iter().find(|x| x[1] == parent.display().to_string()).expect("W for the parent rollout, path unchanged");
    assert!(wp[2].parse::<u64>().unwrap() > 1_700_000_000);
    assert_eq!(wp[3], "\"type\":\"task_started\"");
    // Limitation of the candidate filter (round.rs codex_candidates_since): a rollout held open but not
    // written since the holder started is still found while it is among the newest 16.
    let idle = spawn(&exe, &["app-server"], &[("FAKECLI_HOLD", parent.display().to_string())]);
    let o = run(&["round", &format!("X:{}", idle.pid)], &env, 20);
    eprintln!("RESULT: t1 idle holder (not written since start) F lines: {:?}", o.tagged("F"));
    assert_eq!(o.tagged("F"), vec![vec!["F", PARENT]]);
    assert!(w.iter().any(|x| x[3] == "\"type\":\"task_complete\""));
    // codex-threads finds the same without being told the pid.
    let ct = run(&["codex-threads"], &env, 20);
    eprintln!("RESULT: t1 codex-threads:\n{}", ct.stdout);
    assert_eq!(ct.code, 0);
    assert!(ct.tagged("F").iter().any(|x| x[1] == PARENT));
    assert_eq!(ct.tagged("Q").len(), 1);
}

#[test]
fn t2_orphan_and_start_check() {
    let home = tmp("orphan");
    let exe = cli(&home, "claude", &fakecli());
    let pidfile = home.join("orphan.pid");
    let mut parent = std::process::Command::new(&exe)
        .args(["-p", "orphan task"])
        .env("FAKECLI_ORPHAN", &pidfile)
        .env("HC_TERMINAL_ID", "t7")
        .env("FAKECLI_SLEEP", "120")
        .spawn()
        .unwrap();
    let ppid = parent.id();
    parent.wait().unwrap();
    let child: u32 = wait_file(&pidfile, 20).trim().parse().unwrap();
    let _kill = KillPid(child);
    std::thread::sleep(Duration::from_millis(300));
    let t = procs();
    let (pp, start, name, _) = t.get(&child).cloned().expect("orphan in procs");
    eprintln!("RESULT: t2 orphan {child} of dead {ppid}: ppid printed {pp}, start {start}, name {name}");
    assert!(pp == ppid || pp == 0, "ppid {pp}");
    assert!(!t.contains_key(&ppid) || pp == 0, "a live pid {ppid} that is not the parent would make ppid stale");
    let o = run(&["round", &format!("E:{child}")], &[], 20);
    assert!(o.lines().iter().any(|l| l.starts_with(&format!("P {child} "))));
    assert!(o.tagged("E").iter().any(|e| e[1] == child.to_string() && e[2] == "t7"));
    // The right start keeps the pid, a wrong one (another process with that pid) drops it.
    let ok = run(&["round", &format!("E:{child}:{}", start.round() as i64)], &[], 20);
    assert_eq!(ok.tagged("E").len(), 1, "{}", ok.stdout);
    let bad = run(&["round", &format!("E:{child}:{}", start.round() as i64 + 100)], &[], 20);
    assert_eq!(bad.tagged("E").len(), 0, "{}", bad.stdout);
}

struct KillPid(u32);
impl Drop for KillPid {
    fn drop(&mut self) {
        let _ = std::process::Command::new("taskkill").args(["/F", "/PID", &self.0.to_string()]).output();
    }
}

#[test]
fn t3_wow64_and_protected_env() {
    let home = tmp("env32");
    for (var, tag) in [("FAKECLI_I686", "i686 (WOW64)"), ("FAKECLI_X64", "x64 (emulated on arm64)")] {
        let Some(src) = std::env::var_os(var) else {
            eprintln!("RISK: t3 {tag}: no binary given ({var} unset); not tested here");
            continue;
        };
        let exe = cli(&home, &format!("codex-{}", var.to_lowercase()), Path::new(&src));
        let f = spawn(&exe, &["exec", "x"], &[("HC_TERMINAL_ID", "t32".into())]);
        let o = run(&["round", &format!("E:{}", f.pid)], &[], 20);
        let how = run(&["env", &f.pid.to_string()], &[], 20);
        eprintln!("RISK: t3 {tag} child env read: E lines {:?}; method {:?} {}", o.tagged("E"), how.stdout.trim(), how.stderr.trim());
        assert!(o.tagged("E").iter().any(|e| e[2] == "t32"), "{tag}: {}", o.stdout);
    }
    // A protected process: empty value, no crash.
    let t = procs();
    let prot = t.iter().find(|(_, v)| v.2.eq_ignore_ascii_case("csrss.exe") || v.2.eq_ignore_ascii_case("smss.exe")).map(|(k, _)| *k).unwrap_or(4);
    let o = run(&["round", &format!("E:{prot}"), "E:4"], &[], 20);
    eprintln!("RESULT: t3 protected pid {prot}: {:?}", o.tagged("E"));
    assert_eq!(o.code, 0);
    let e = o.tagged("E");
    assert_eq!(e.len(), 2);
    assert!(e.iter().all(|x| x[2].is_empty()), "{e:?}");
}

#[test]
fn t4_antigravity_files_and_folders() {
    let home = tmp("agy");
    let a = home.join(".gemini").join("antigravity-cli");
    let c1 = "aaaaaaaa-1111-2222-3333-444444444444";
    let c2 = "bbbbbbbb-1111-2222-3333-444444444444";
    let sub = "cccccccc-1111-2222-3333-444444444444";
    std::fs::create_dir_all(a.join("conversations")).unwrap();
    std::fs::write(a.join("conversations").join(format!("{c1}.db")), "db").unwrap();
    for c in [c1, c2, sub] {
        std::fs::create_dir_all(a.join("brain").join(c).join(".system_generated").join("logs")).unwrap();
        std::fs::write(a.join("brain").join(c).join(".system_generated").join("logs").join("transcript.jsonl"), format!("{{\"c\":\"{c}\"}}\n{{\"last\":1}}\n"))
            .unwrap();
    }
    let sd = a.join("brain").join(c1).join(".system_generated").join("subagents");
    std::fs::create_dir_all(&sd).unwrap();
    std::fs::write(sd.join(format!("{sub}.json")), format!("{{\"conversationId\":\"{sub}\",\n\"name\":\"helper\"}}")).unwrap();
    let exe = cli(&home, "agy", &fakecli());
    let db = spawn(&exe, &["-p", "db holder"], &[("FAKECLI_HOLD", a.join("conversations").join(format!("{c1}.db")).display().to_string())]);
    let dir = spawn(&exe, &["-p", "folder holder"], &[("FAKECLI_HOLD_DIR", a.join("brain").join(c2).display().to_string())]);
    let o = run(&["round", &format!("G:{}", db.pid), &format!("G:{}", dir.pid)], &home_env(&home), 20);
    eprintln!("RESULT: t4 agy round:\n{}", o.stdout.lines().filter(|l| !l.starts_with("P ")).collect::<Vec<_>>().join("\n"));
    assert_eq!(o.code, 0);
    let d = o.tagged("D");
    assert!(d.iter().any(|x| x[1] == db.pid.to_string() && x[2] == c1), "db file held: {d:?}");
    let folder = d.iter().any(|x| x[1] == dir.pid.to_string() && x[2] == c2);
    eprintln!("RISK: t4 folder handle reported by class 47: {folder}");
    assert!(o.tagged("G").iter().any(|g| g[1] == c1 && g[2].split(' ').count() == 2));
    assert!(o.tagged("S").iter().any(|s| s[1] == c1 && s[2].contains(sub) && !s[2].contains('\n')));
    assert!(o.tagged("U").iter().any(|u| u[1] == sub));
    assert!(o.tagged("T").iter().any(|t| t[1] == sub && t[2] == "{\"last\":1}"));
    // A known transcript is not sent again.
    let mt = o.tagged("U").iter().find(|u| u[1] == sub).unwrap()[2].to_string();
    let again = run(&["round", &format!("G:{}", db.pid), &format!("T:{sub}:{mt}")], &home_env(&home), 20);
    assert!(again.tagged("U").is_empty(), "{}", again.stdout);
}

#[test]
fn t5_blocked_pipe_reader_does_not_hang() {
    let home = tmp("pipe");
    let (parent, _c, _db) = codex_home(&home);
    let exe = cli(&home, "codex", &fakecli());
    let f = spawn(&exe, &["exec", "pipe"], &[("FAKECLI_PIPE", "1".into()), ("FAKECLI_HOLD", parent.display().to_string()), ("FAKECLI_WRITE", "1".into())]);
    let o = run(&["round", &format!("X:{}", f.pid), &format!("G:{}", f.pid), &format!("E:{}", f.pid)], &home_env(&home), 10);
    eprintln!("RESULT: t5 round with a pipe-blocked child took {:?} (code {})", o.took, o.code);
    assert_eq!(o.code, 0);
    assert!(o.took < Duration::from_secs(2), "{:?}", o.took);
    assert!(o.tagged("F").iter().any(|x| x[1] == PARENT));
}

#[test]
fn t6_claude_subagents_notes_model() {
    let home = tmp("claude");
    let c = home.join(".claude");
    let exe = cli(&home, "claude", &fakecli());
    let f = spawn(&exe, &["-p", "hello"], &[]);
    let sid = "12345678-aaaa-bbbb-cccc-1234567890ab";
    let cwd = "C:\\Users\\me\\proj";
    let slug: String = cwd.chars().map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' }).collect();
    std::fs::create_dir_all(c.join("sessions")).unwrap();
    std::fs::write(c.join("sessions").join(format!("{}.json", f.pid)), format!("{{\"sessionId\":\"{sid}\",\n\"cwd\":\"C:\\\\Users\\\\me\\\\proj\"}}")).unwrap();
    std::fs::write(c.join("sessions").join("999999.json"), "{}").unwrap();
    let pd = c.join("projects").join(&slug);
    let subs = pd.join(sid).join("subagents");
    std::fs::create_dir_all(&subs).unwrap();
    std::fs::write(subs.join("agent-a1.meta.json"), "{\"agentType\":\"Explore\",\n\"description\":\"look\"}").unwrap();
    std::fs::write(subs.join("agent-a1.jsonl"), "{}\n").unwrap();
    let t = pd.join(format!("{sid}.jsonl"));
    let l1 = "{\"type\":\"assistant\",\"timestamp\":\"2026-12-06T00:00:00Z\",\"message\":{\"model\":\"claude-opus-5-5\"}}\n";
    let l2 = "{\"type\":\"user\",\"timestamp\":\"2026-12-06T00:00:01Z\",\"content\":\"<task-notification><task-id>abc_1</task-id><status>completed</status></task-notification>\"}\n";
    std::fs::write(&t, format!("{l1}{l2}{{\"partial\":")).unwrap();
    let env = home_env(&home);
    let arg = format!("C:{slug}:{sid}:0");
    let o = run(&["round", &arg], &env, 20);
    eprintln!("RESULT: t6 round:\n{}", o.stdout.lines().filter(|l| !l.starts_with("P ")).collect::<Vec<_>>().join("\n"));
    let cl = o.tagged("C");
    assert_eq!(cl.len(), 1, "only the live pid's session: {cl:?}");
    assert_eq!(cl[0][1], f.pid.to_string());
    assert!(!cl[0][2].contains('\n'));
    assert!(o.tagged("A").iter().any(|a| a[1] == sid && a[2] == "agent-a1" && a[3].split(' ').count() == 2 && a[4].contains("Explore")));
    assert_eq!(o.tagged("Z"), vec![vec!["Z", sid]]);
    assert_eq!(o.tagged("N"), vec![vec!["N", sid, "abc_1", "completed", "2026-12-06T00:00:01Z"]]);
    let off = (l1.len() + l2.len()).to_string();
    assert_eq!(o.tagged("O"), vec![vec!["O", sid, off.as_str()]]);
    let m = o.tagged("M");
    assert_eq!(m.len(), 1);
    assert_eq!(m[0][2], "claude-opus-5-5");
    let key = m[0][3].to_string();
    // Same key: no model scan.
    let o2 = run(&["round", &format!("C:{slug}:{sid}:{off}:{key}")], &env, 20);
    assert!(o2.tagged("M").is_empty(), "{}", o2.stdout);
    assert_eq!(o2.tagged("O"), vec![vec!["O", sid, "0"]]);
    // Shrunk: R, read from 0.
    std::fs::write(&t, l2).unwrap();
    let o3 = run(&["round", &format!("C:{slug}:{sid}:{off}:{key}")], &env, 20);
    assert_eq!(o3.tagged("R"), vec![vec!["R", sid]]);
    assert_eq!(o3.tagged("N").len(), 1);
    assert_eq!(o3.tagged("M")[0][2], "", "M also for an empty result");
    // session: the pid itself, and found below the test process (a descendant).
    let s = run(&["session", &f.pid.to_string()], &env, 20);
    assert!(s.stdout.starts_with(&format!("{}\t{{", f.pid)), "{}", s.stdout);
    let s2 = run(&["session", "0", &std::process::id().to_string()], &env, 20);
    assert!(s2.stdout.starts_with(&format!("{}\t", f.pid)), "{}", s2.stdout);
    // The Claude folder it read (CLAUDE_CONFIG_DIR here), so the mod finds the transcript in the same place.
    assert!(s.stdout.lines().any(|l| l == format!("D\t{}", c.display())), "{}", s.stdout);
    let elsewhere = tmp("claude-config");
    std::fs::create_dir_all(elsewhere.join("sessions")).unwrap();
    std::fs::copy(c.join("sessions").join(format!("{}.json", f.pid)), elsewhere.join("sessions").join(format!("{}.json", f.pid))).unwrap();
    let mut env2 = env.clone();
    env2.retain(|(k, _)| *k != "CLAUDE_CONFIG_DIR");
    env2.push(("CLAUDE_CONFIG_DIR", elsewhere.display().to_string()));
    let s3 = run(&["session", &f.pid.to_string()], &env2, 20);
    eprintln!("RESULT: t6 session with CLAUDE_CONFIG_DIR elsewhere: {:?}", s3.stdout);
    assert!(s3.stdout.starts_with(&format!("{}\t{{", f.pid)), "{}", s3.stdout);
    assert!(s3.stdout.lines().any(|l| l == format!("D\t{}", elsewhere.display())), "{}", s3.stdout);
    // edits on the same transcript, u:-encoded arguments.
    let mut h = std::fs::OpenOptions::new().append(true).open(&t).unwrap();
    writeln!(h, "{{\"type\":\"assistant\",\"timestamp\":\"T9\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"name\":\"Edit\",\"input\":{{\"file_path\":\"c:\\\\Users\\\\me\\\\proj\\\\ü.rs\"}}}}]}}}}").unwrap();
    drop(h);
    let ts = t.display().to_string();
    let e = run(&["edits", &enc(&subs.display().to_string()), &enc(&ts), "0", &enc(cwd)], &env, 20);
    eprintln!("RESULT: t6 edits:\n{}", e.stdout);
    assert_eq!(e.code, 0);
    assert!(e.stdout.contains(&format!("F\t{ts}\n")));
    assert!(e.stdout.contains("E\tT9\tC:/Users/me/proj/ü.rs\n"));
    assert!(e.stdout.contains("agent-a1.jsonl\nOFF\t3\n"));
    // roots without git.exe.
    std::fs::create_dir_all(home.join("repo").join(".git")).unwrap();
    std::fs::write(home.join("repo").join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::create_dir_all(home.join("repo").join("a, b")).unwrap();
    let d = home.join("repo").join("a, b").join("missing").display().to_string();
    let r = run(&["roots", &enc(&d), &enc("C:\\")], &env, 20);
    eprintln!("RESULT: t6 roots: {:?}", r.stdout);
    let want = home.join("repo").display().to_string().replace('\\', "/");
    assert!(r.stdout.starts_with(&format!("{d}\t")), "{}", r.stdout);
    assert!(r.stdout.lines().next().unwrap().ends_with(&want[1..]), "{}", r.stdout);
}

#[test]
fn t8_reveal_comma_and_non_ascii() {
    let home = tmp("reveal");
    let d = home.join("a,b ü");
    std::fs::create_dir_all(&d).unwrap();
    let f = d.join("x, ş.txt");
    std::fs::write(&f, "x").unwrap();
    let o = run(&["reveal", &enc(&f.display().to_string())], &[], 30);
    eprintln!("RESULT: t8 reveal code {} took {:?} stderr {:?}", o.code, o.took, o.stderr);
    assert_eq!(o.code, 0);
    std::thread::sleep(Duration::from_secs(3));
    let seen = powershell("$s = New-Object -ComObject Shell.Application; foreach ($w in @($s.Windows())) { try { $p = $w.Document.Folder.Self.Path; $sel = @($w.Document.SelectedItems() | ForEach-Object { $_.Path }) -join '|'; Write-Output (\"window: \" + $p + \" selected: \" + $sel); $w.Quit() } catch { Write-Output (\"window: ?\" + $_) } }");
    eprintln!("RISK: t8 Explorer windows after reveal (best effort):\n{seen}");
    let missing = run(&["reveal", &enc(&home.join("nope").display().to_string())], &[], 20);
    assert_eq!(missing.code, 1);
}
