//! `round`: `LINUX_SCRIPT`'s tagged lines from one process, over a [`Host`] (design §1–§6).
//! `codex-threads` shares the Codex half.

use crate::out::{failed, field, line, one_line};
use crate::proc::{base_lower, norm_program, Table};
use crate::scan::{self, birth_mtime, glob, is_uuid, last_model, last_turn_event, mtime, quoted_value, size_mtime, task_notes};
use std::collections::{BTreeSet, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// What the OS side provides.
pub trait Host {
    /// The process table (Windows: every process; Linux test host: this user's).
    fn table(&self) -> Result<Table, String>;
    /// Seconds since the Unix epoch.
    fn now(&self) -> f64;
    /// A variable from another process's environment; `None` when unset or unreadable (printed empty).
    fn env_var(&self, pid: u32, name: &str) -> Option<String>;
    /// Files and folders any of `pids` hold open, as `(pid, path)`. `candidates` yields the paths worth
    /// asking about (`(path, is_folder)`); a host that lists a process's open files may ignore it.
    fn open_files(&self, pids: &[u32], candidates: &mut dyn FnMut() -> Vec<(PathBuf, bool)>) -> Result<Vec<(u32, PathBuf)>, String>;
}

/// Where the CLIs keep their state.
#[derive(Clone, Debug)]
pub struct Dirs {
    pub home: PathBuf,
    pub claude: PathBuf,
    pub codex: PathBuf,
    pub agy: PathBuf,
}

impl Dirs {
    /// `CLAUDE_CONFIG_DIR` / `CODEX_HOME` as Herdr reads them (`configDir` in `platform.js`).
    pub fn new(home: PathBuf, claude_var: Option<&str>, codex_var: Option<&str>) -> Self {
        Dirs {
            claude: config_dir(claude_var, &home, ".claude"),
            codex: config_dir(codex_var, &home, ".codex"),
            agy: home.join(".gemini").join("antigravity-cli"),
            home,
        }
    }
}

/// Empty means unset, a leading `~` is the home folder, trailing separators go.
pub fn config_dir(value: Option<&str>, home: &Path, rel: &str) -> PathBuf {
    let v = value.unwrap_or("").trim();
    if v.is_empty() {
        return home.join(rel);
    }
    if v == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = v.strip_prefix("~/").or_else(|| v.strip_prefix("~\\")) {
        return home.join(rest);
    }
    let t = v.trim_end_matches(['/', '\\']);
    PathBuf::from(if t.is_empty() { v } else { t })
}

pub const ENV_NAME: &str = "HC_TERMINAL_ID";
const MODEL_TAIL: u64 = 262_144;
const MODEL_TAIL_BIG: u64 = 4_194_304;
const W_TAIL: u64 = 65_536;
const AGY_TAIL: u64 = 262_144;

fn pid_arg(f: &[&str]) -> Option<(u32, Option<f64>)> {
    let pid = f.get(1)?.trim().parse::<u32>().ok()?;
    let start = f.get(2).and_then(|s| s.trim().parse::<f64>().ok());
    Some((pid, start))
}

/// A slug or session id used as one path component.
fn component_ok(s: &str) -> bool {
    !s.is_empty() && s != "." && s != ".." && !s.contains(['/', '\\', ':', '\0'])
}

/// One `round`.
pub fn round(host: &dyn Host, dirs: &Dirs, header: &str, args: &[String]) -> String {
    let mut out = String::with_capacity(64 * 1024);
    out.push_str(header);
    let now = host.now();
    let t0 = std::time::Instant::now();
    let table = match host.table() {
        Ok(t) => Some(t),
        Err(e) => {
            failed(&mut out, "procs", &e);
            None
        }
    };
    timing("table", t0, &table.as_ref().map(|t| format!("{} processes", t.procs.len())).unwrap_or_default());
    if let Some(t) = &table {
        t.p_lines(now, &mut out);
        let sessions = dirs.claude.join("sessions");
        for name in glob(&sessions, "", ".json") {
            let Ok(pid) = name[..name.len() - 5].parse::<u32>() else { continue };
            if !t.alive(pid) {
                continue;
            }
            if let Some(b) = scan::read(&sessions.join(&name)) {
                line(&mut out, &["C", &pid.to_string(), &one_line(&b)]);
            }
        }
    }
    let codex_model = scan::read(&dirs.codex.join("config.toml"))
        .map(|b| {
            String::from_utf8_lossy(&b)
                .lines()
                .find(|l| {
                    let t = l.trim_start();
                    t.strip_prefix("model").is_some_and(|r| r.trim_start().starts_with('='))
                })
                .map(|l| l.trim_end_matches('\r').to_string())
                .unwrap_or_default()
        })
        .unwrap_or_default();
    line(&mut out, &["K", "codex", &field(&codex_model)]);
    let agy_settings = scan::read(&dirs.agy.join("settings.json")).map(|b| one_line(&b)).unwrap_or_default();
    line(&mut out, &["K", "agy", &agy_settings]);

    let mut xp: Vec<u32> = Vec::new();
    let mut gp: Vec<u32> = Vec::new();
    let mut known: HashSet<String> = HashSet::new();
    let keep = |pid: u32, start: Option<f64>| table.as_ref().is_none_or(|t| t.matches(pid, start));
    for a in args {
        let f: Vec<&str> = a.split(':').collect();
        match f[0] {
            "C" if f.len() >= 4 => {
                let off = f[3].trim().parse::<u64>().unwrap_or(0);
                let key = f.get(4).copied().filter(|k| !k.is_empty());
                claude_session(&mut out, &dirs.claude, f[1], f[2], off, key);
            }
            "X" => {
                if let Some((pid, start)) = pid_arg(&f) {
                    if keep(pid, start) && !xp.contains(&pid) {
                        xp.push(pid);
                    }
                }
            }
            "G" => {
                if let Some((pid, start)) = pid_arg(&f) {
                    if keep(pid, start) && !gp.contains(&pid) {
                        gp.push(pid);
                    }
                }
            }
            "T" if f.len() >= 3 => {
                known.insert(format!("{}:{}", f[1], f[2]));
            }
            "E" => {
                if let Some((pid, start)) = pid_arg(&f) {
                    let alive = table.as_ref().is_none_or(|t| t.alive(pid));
                    if alive && !keep(pid, start) {
                        continue;
                    }
                    let v = if alive { host.env_var(pid, ENV_NAME).unwrap_or_default() } else { String::new() };
                    line(&mut out, &["E", &pid.to_string(), &field(&v)]);
                }
            }
            _ => {}
        }
    }
    if !xp.is_empty() {
        let t = std::time::Instant::now();
        codex(&mut out, host, dirs, &xp, true, table.as_ref());
        timing("codex", t, "");
    }
    if !gp.is_empty() {
        agy(&mut out, host, dirs, &gp, &known);
    }
    out
}

/// `cl()`: sub-agents, notes from `off`, the model unless the transcript's key is unchanged.
fn claude_session(out: &mut String, claude: &Path, slug: &str, sid: &str, off: u64, key: Option<&str>) {
    if !component_ok(slug) || !component_ok(sid) {
        return;
    }
    let dir = claude.join("projects").join(slug);
    let f = dir.join(format!("{sid}.jsonl"));
    let subs = dir.join(sid).join("subagents");
    for m in glob(&subs, "agent-", ".meta.json") {
        let id = &m[..m.len() - ".meta.json".len()];
        let times = birth_mtime(&subs.join(format!("{id}.jsonl"))).unwrap_or_default();
        let meta = scan::read(&subs.join(&m)).map(|b| one_line(&b)).unwrap_or_default();
        line(out, &["A", sid, id, &times, &meta]);
    }
    line(out, &["Z", sid]);
    let Some((size, mt)) = size_mtime(&f) else { return };
    let nk = format!("{size}-{mt}");
    let mut off = off;
    if size < off {
        off = 0;
        line(out, &["R", sid]);
    }
    let n = notes(out, &f, off, sid);
    line(out, &["O", sid, &n.to_string()]);
    if key == Some(nk.as_str()) {
        return;
    }
    let mut m = scan::tail(&f, MODEL_TAIL).ok().and_then(|b| last_model(&b));
    if m.is_none() && size > MODEL_TAIL {
        m = scan::tail(&f, MODEL_TAIL_BIG).ok().and_then(|b| last_model(&b));
    }
    line(out, &["M", sid, &field(&m.unwrap_or_default()), &nk]);
}

/// The perl `-ne` over `tail -c +off+1`: complete lines only; returns the bytes consumed.
fn notes(out: &mut String, f: &Path, off: u64, sid: &str) -> u64 {
    let Ok(mut file) = std::fs::File::open(f) else { return 0 };
    if file.seek(SeekFrom::Start(off)).is_err() {
        return 0;
    }
    let mut r = BufReader::with_capacity(256 * 1024, file);
    let mut n = 0u64;
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match r.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if buf.last() != Some(&b'\n') {
            break;
        }
        n += buf.len() as u64;
        if !scan::contains(&buf, b"task-id>") {
            continue;
        }
        let ts = quoted_value(&buf, b"timestamp").map(|t| String::from_utf8_lossy(t).into_owned()).unwrap_or_default();
        for (id, st) in task_notes(&buf) {
            line(out, &["N", sid, &id, &st, &field(&ts)]);
        }
    }
    n
}

/// The thread id of a rollout file name (`rollout-…<uuid>.jsonl`).
pub fn rollout_id(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let stem = name.strip_suffix(".jsonl")?;
    if !name.starts_with("rollout-") || stem.len() < "rollout-".len() + 36 {
        return None;
    }
    let id = &stem[stem.len() - 36..];
    is_uuid(id).then(|| id.to_string())
}

/// `HERDRPLUS_PROBE_TIMING` set: section timings on stderr (debugging and the benchmark).
pub fn timing(what: &str, t: std::time::Instant, extra: &str) {
    if std::env::var_os("HERDRPLUS_PROBE_TIMING").is_some() {
        eprintln!("timing\t{what}\t{:.1}ms\t{extra}", t.elapsed().as_secs_f64() * 1000.0);
    }
}

/// Rollouts always asked about regardless of age (the newest by mtime).
pub const NEWEST_ROLLOUTS: usize = 16;
/// Slack under the earliest holder's start for "written since it started".
pub const SINCE_SLACK: f64 = 2.0;

/// Every `rollout-*.jsonl` under `<codex>/sessions` (depth-limited). With `since` (the earliest
/// creation time of the processes asked about), only rollouts written after it (less 2 s) and the
/// [`NEWEST_ROLLOUTS`] newest: a file a process holds open was created or appended by it after it
/// started. Asking about every rollout costs 1.3 ms (x64) to 4 ms (arm64) each on the CI runners (benchmark).
pub fn codex_candidates_since(codex: &Path, since: Option<f64>) -> Vec<(PathBuf, bool)> {
    let all = rollouts(codex);
    let Some(since) = since else { return all.into_iter().map(|(p, _)| (p, false)).collect() };
    let mut v: Vec<(f64, PathBuf)> = all.into_iter().map(|(p, m)| (m, p)).collect();
    v.sort_by(|a, b| b.0.total_cmp(&a.0));
    v.into_iter().enumerate().filter(|(i, (m, _))| *i < NEWEST_ROLLOUTS || *m >= since - SINCE_SLACK).map(|(_, (_, p))| (p, false)).collect()
}

/// Every `rollout-*.jsonl` under `<codex>/sessions` (depth-limited).
pub fn codex_candidates(codex: &Path) -> Vec<(PathBuf, bool)> {
    rollouts(codex).into_iter().map(|(p, _)| (p, false)).collect()
}

/// Rollout files with the later of their creation and modification times (seconds). On Windows the
/// modification time of a file another process holds open and appends to can stay at its old value
/// until that handle closes (seen on the CI runners), so a resumed old rollout is found only while it
/// is among the [`NEWEST_ROLLOUTS`]; a rollout created by the holder is always found.
fn rollouts(codex: &Path) -> Vec<(PathBuf, f64)> {
    let mut out = Vec::new();
    let mut stack = vec![(codex.join("sessions"), 0usize)];
    while let Some((d, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            let p = e.path();
            if ft.is_dir() {
                if depth < 6 {
                    stack.push((p, depth + 1));
                }
            } else if rollout_id(&p).is_some() {
                let m =
                    e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0.0, |d| d.as_secs_f64());
                out.push((p, m));
            }
        }
    }
    out
}

fn components(p: &Path) -> Vec<String> {
    p.to_string_lossy().split(['/', '\\']).filter(|s| !s.is_empty()).map(str::to_string).collect()
}

/// `antigravity-cli/(conversations/<id>.db|brain/<id>)` -> `<id>` (36 of `[0-9a-f-]`, as the script).
pub fn agy_id(p: &Path) -> Option<String> {
    let c = components(p);
    let [.., root, kind, name] = c.as_slice() else { return None };
    if root != "antigravity-cli" {
        return None;
    }
    let id = match kind.as_str() {
        "conversations" => name.strip_suffix(".db")?,
        "brain" => name.as_str(),
        _ => return None,
    };
    (id.len() == 36 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')).then(|| id.to_string())
}

/// `conversations/*.db` files and `brain/*` folders whose names look like ids.
pub fn agy_candidates(agy: &Path) -> Vec<(PathBuf, bool)> {
    let mut out = Vec::new();
    for (sub, folders) in [("conversations", false), ("brain", true)] {
        let Ok(rd) = std::fs::read_dir(agy.join(sub)) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) == folders && agy_id(&p).is_some() {
                out.push((p, folders));
            }
        }
    }
    out
}

/// Thread ids of the rollouts `pids` hold open, sorted. `since`: see [`codex_candidates_since`].
pub fn open_rollouts(host: &dyn Host, dirs: &Dirs, pids: &[u32], since: Option<f64>) -> Result<Vec<String>, String> {
    let t = std::time::Instant::now();
    let mut n = 0;
    let held = host.open_files(pids, &mut || {
        let c = codex_candidates_since(&dirs.codex, since);
        n = c.len();
        timing("codex-candidates", t, &format!("{} files", c.len()));
        c
    })?;
    timing("codex-open", t, &format!("{n} candidates"));
    let ids: BTreeSet<String> = held.iter().filter_map(|(_, p)| rollout_id(p)).collect();
    Ok(ids.into_iter().collect())
}

/// The earliest creation time of `pids` (None when any is unknown).
fn earliest(table: Option<&Table>, pids: &[u32]) -> Option<f64> {
    let t = table?;
    pids.iter().map(|p| t.get(*p).and_then(|x| x.start)).try_fold(f64::INFINITY, |a, s| s.map(|s| a.min(s))).filter(|v| v.is_finite())
}

/// The X section: `F`, `Q`, and with `w` the `W` lines.
pub fn codex(out: &mut String, host: &dyn Host, dirs: &Dirs, pids: &[u32], w: bool, table: Option<&Table>) {
    let ids = match open_rollouts(host, dirs, pids, earliest(table, pids)) {
        Ok(i) => i,
        Err(e) => return failed(out, "codex-open", &e),
    };
    for i in &ids {
        line(out, &["F", i]);
    }
    if ids.is_empty() {
        if !w {
            line(out, &["Q", "[]"]);
        }
        return;
    }
    match threads(&dirs.codex.join("state_5.sqlite"), &ids) {
        Err(e) => failed(out, "codex-db", &e),
        Ok((json, paths)) => {
            line(out, &["Q", &json]);
            if w {
                for p in paths {
                    if p.contains(['\t', '\n', '\r']) {
                        continue;
                    }
                    let pb = PathBuf::from(&p);
                    let mt = mtime(&pb).map(|m| m.to_string()).unwrap_or_default();
                    let ev = scan::tail(&pb, W_TAIL).ok().and_then(|b| last_turn_event(&b)).unwrap_or("");
                    line(out, &["W", &p, &mt, ev]);
                }
            }
        }
    }
}

#[cfg(feature = "sqlite")]
fn threads(db: &Path, ids: &[String]) -> Result<(String, Vec<String>), String> {
    crate::codexdb::threads(db, ids)
}

#[cfg(not(feature = "sqlite"))]
fn threads(_db: &Path, _ids: &[String]) -> Result<(String, Vec<String>), String> {
    Err("built without sqlite".into())
}

/// A Codex binary name: `codex`, or a platform build such as `codex-x86_64-pc-windows-msvc`.
fn codex_name(base: &str) -> bool {
    base == "codex" || (base.starts_with("codex-") && base.contains("windows"))
}

/// Codex CLI processes: the native `codex` binary (not its node launcher).
pub fn codex_pids(t: &Table) -> Vec<u32> {
    let mut v: Vec<u32> = t
        .procs
        .iter()
        .filter(|p| {
            let w0 = p.argv.first().map(|a| norm_program(a)).unwrap_or_else(|| norm_program(&p.name));
            codex_name(&base_lower(&w0)) || codex_name(&base_lower(&norm_program(&p.name)))
        })
        .map(|p| p.pid)
        .collect();
    v.sort_unstable();
    v
}

/// `codex-threads`: `F\t<id>` per open rollout of any Codex process, then `Q\t<rows json>`.
pub fn codex_threads(host: &dyn Host, dirs: &Dirs, header: &str) -> String {
    let mut out = String::from(header);
    match host.table() {
        Err(e) => failed(&mut out, "procs", &e),
        Ok(t) => {
            let pids = codex_pids(&t);
            if pids.is_empty() {
                line(&mut out, &["Q", "[]"]);
            } else {
                codex(&mut out, host, dirs, &pids, false, Some(&t));
            }
        }
    }
    out
}

/// The G section: `D` per (pid, conversation), then the brain walk (`G`, `S`, `U`, `T`).
fn agy(out: &mut String, host: &dyn Host, dirs: &Dirs, pids: &[u32], known: &HashSet<String>) {
    let held = match host.open_files(pids, &mut || agy_candidates(&dirs.agy)) {
        Ok(h) => h,
        Err(e) => return failed(out, "agy-open", &e),
    };
    let dl: BTreeSet<String> = held.iter().filter(|(p, _)| pids.contains(p)).filter_map(|(p, path)| agy_id(path).map(|id| format!("D\t{p}\t{id}"))).collect();
    if dl.is_empty() {
        return;
    }
    let mut q: VecDeque<String> = dl.iter().map(|l| l.rsplit('\t').next().unwrap_or("").to_string()).collect::<BTreeSet<_>>().into_iter().collect();
    for l in &dl {
        out.push_str(l);
        out.push('\n');
    }
    let brain = dirs.agy.join("brain");
    if !brain.is_dir() {
        return;
    }
    let mut seen = HashSet::new();
    while let Some(c) = q.pop_front() {
        if !component_ok(&c) || !seen.insert(c.clone()) {
            continue;
        }
        let g = brain.join(&c).join(".system_generated");
        let times = birth_mtime(&g.join("logs").join("transcript.jsonl")).unwrap_or_default();
        line(out, &["G", &c, &times]);
        let sd = g.join("subagents");
        for s in glob(&sd, "", ".json") {
            let body = scan::read(&sd.join(&s)).map(|b| one_line(&b)).unwrap_or_default();
            line(out, &["S", &c, &body]);
            let k = s[..s.len() - 5].to_string();
            if !component_ok(&k) {
                continue;
            }
            q.push_back(k.clone());
            let tf = brain.join(&k).join(".system_generated").join("logs").join("transcript.jsonl");
            let Some(mt) = mtime(&tf) else { continue };
            if known.contains(&format!("{k}:{mt}")) {
                continue;
            }
            line(out, &["U", &k, &mt.to_string()]);
            if let Ok(b) = scan::tail(&tf, AGY_TAIL) {
                let body = b.strip_suffix(b"\n").unwrap_or(&b);
                if !b.is_empty() {
                    for l in body.split(|&c| c == b'\n') {
                        line(out, &["T", &k, &String::from_utf8_lossy(l)]);
                    }
                }
            }
        }
    }
}
