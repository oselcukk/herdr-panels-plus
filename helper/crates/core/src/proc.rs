//! The process table and its `P <pid> <ppid> <etime> <args>` lines (design §1, §2).

use std::collections::HashMap;

/// One process as the host saw it.
#[derive(Clone, Debug, Default)]
pub struct Proc {
    pub pid: u32,
    /// Parent pid as the OS reports it (Windows never re-parents; see [`Table::ppid`]).
    pub ppid: u32,
    /// Creation time, seconds since the Unix epoch; `None` when the process could not be opened.
    pub start: Option<f64>,
    /// The argument vector; empty when the command line could not be read.
    pub argv: Vec<String>,
    /// The executable's file name (Toolhelp `szExeFile`, Linux `comm`): the args when argv is empty.
    pub name: String,
}

/// A snapshot with lookups.
#[derive(Clone, Debug, Default)]
pub struct Table {
    pub procs: Vec<Proc>,
    index: HashMap<u32, usize>,
}

/// A pid argument's `:<start>` may differ from the creation time by this much (seconds) and still be
/// the same process.
pub const START_SLACK: f64 = 3.0;

impl Table {
    pub fn new(procs: Vec<Proc>) -> Self {
        let index = procs.iter().enumerate().map(|(i, p)| (p.pid, i)).collect();
        Table { procs, index }
    }

    pub fn get(&self, pid: u32) -> Option<&Proc> {
        self.index.get(&pid).map(|&i| &self.procs[i])
    }

    pub fn alive(&self, pid: u32) -> bool {
        self.index.contains_key(&pid)
    }

    /// The parent pid to print: 0 when the parent pid now names a process created after the child
    /// (the parent died and its pid was reused), or names the child itself.
    pub fn ppid(&self, p: &Proc) -> u32 {
        if p.ppid == p.pid {
            return 0;
        }
        if let (Some(cs), Some(parent)) = (p.start, self.get(p.ppid)) {
            if let Some(ps) = parent.start {
                if ps > cs {
                    return 0;
                }
            }
        }
        p.ppid
    }

    /// Whether a pid argument names a live process; with `start`, also that it is the same one.
    pub fn matches(&self, pid: u32, start: Option<f64>) -> bool {
        match (self.get(pid), start) {
            (None, _) => false,
            (Some(_), None) => true,
            (Some(p), Some(s)) => p.start.is_none_or(|ps| (ps - s).abs() <= START_SLACK),
        }
    }

    /// Children of every pid, in table order.
    pub fn children(&self) -> HashMap<u32, Vec<u32>> {
        let mut m: HashMap<u32, Vec<u32>> = HashMap::new();
        for p in &self.procs {
            let pp = self.ppid(p);
            if pp != 0 {
                m.entry(pp).or_default().push(p.pid);
            }
        }
        m
    }

    /// Descendants of `pid` breadth first (not `pid` itself), at most `cap`.
    pub fn descendants(&self, pid: u32, cap: usize) -> Vec<u32> {
        let kids = self.children();
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::from([pid]);
        let mut queue = std::collections::VecDeque::from([pid]);
        while let Some(x) = queue.pop_front() {
            for &k in kids.get(&x).map(Vec::as_slice).unwrap_or(&[]) {
                if out.len() >= cap {
                    return out;
                }
                if seen.insert(k) {
                    out.push(k);
                    queue.push_back(k);
                }
            }
        }
        out
    }

    /// The `P` lines, pids ascending.
    pub fn p_lines(&self, now: f64, out: &mut String) {
        let mut ps: Vec<&Proc> = self.procs.iter().filter(|p| p.pid != 0).collect();
        ps.sort_by_key(|p| p.pid);
        for p in ps {
            let et = p.start.map(|s| etime((now - s).max(0.0) as u64)).unwrap_or_else(|| "00:00".into());
            out.push_str(&format!("P {} {} {} {}\n", p.pid, self.ppid(p), et, args_of(p)));
        }
    }
}

/// `ps` etime: `[[dd-]hh:]mm:ss`.
pub fn etime(secs: u64) -> String {
    let (d, h, m, s) = (secs / 86400, secs / 3600 % 24, secs / 60 % 60, secs % 60);
    if d > 0 {
        format!("{d}-{h:02}:{m:02}:{s:02}")
    } else if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

const EXTS: [&str; 7] = [".exe", ".cmd", ".bat", ".com", ".js", ".mjs", ".cjs"];

/// Word 0 (and word 1 behind node/bun/deno) made readable for `main.js`'s tokenizer: `\` -> `/`,
/// whitespace -> `_`, one trailing `.exe .cmd .bat .com .js .mjs .cjs` removed (any case).
pub fn norm_program(w: &str) -> String {
    let mut s: String = w
        .chars()
        .map(|c| {
            if c == '\\' {
                '/'
            } else if c.is_whitespace() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let lower = s.to_ascii_lowercase();
    if let Some(e) = EXTS.iter().find(|e| lower.ends_with(*e) && lower.len() > e.len()) {
        s.truncate(s.len() - e.len());
    }
    s
}

/// Any word: `\n` -> `\012`, `\t` -> `\011` (what `firstLines` reads), other control characters -> `?`.
pub fn norm_word(w: &str) -> String {
    let mut s = String::with_capacity(w.len());
    for c in w.chars() {
        match c {
            '\n' => s.push_str("\\012"),
            '\t' => s.push_str("\\011"),
            c if c.is_control() => s.push('?'),
            c => s.push(c),
        }
    }
    s
}

/// The program's base name after [`norm_program`], lower case: `C:/x/Node` -> `node`.
pub fn base_lower(w: &str) -> String {
    w.rsplit('/').next().unwrap_or(w).to_ascii_lowercase()
}

/// The `args` field of a `P` line.
pub fn args_of(p: &Proc) -> String {
    let fallback;
    let argv: &[String] = if p.argv.is_empty() {
        fallback = [p.name.clone()];
        &fallback
    } else {
        &p.argv
    };
    let mut words = Vec::with_capacity(argv.len());
    let mut runtime = false;
    for (i, w) in argv.iter().enumerate() {
        if i == 0 || (i == 1 && runtime) {
            let n = norm_program(w);
            if i == 0 {
                runtime = matches!(base_lower(&n).as_str(), "node" | "bun" | "deno");
            }
            words.push(norm_word(&n));
        } else {
            words.push(norm_word(w));
        }
    }
    // As `ps` prints it: no trailing blanks (an empty last argument leaves none).
    words.join(" ").trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, start: Option<f64>, argv: &[&str]) -> Proc {
        Proc { pid, ppid, start, argv: argv.iter().map(|s| s.to_string()).collect(), name: "x.exe".into() }
    }

    #[test]
    fn etimes() {
        assert_eq!(etime(0), "00:00");
        assert_eq!(etime(65), "01:05");
        assert_eq!(etime(3600 + 65), "01:01:05");
        assert_eq!(etime(2 * 86400 + 3 * 3600 + 4 * 60 + 5), "2-03:04:05");
    }

    #[test]
    fn args_normalised() {
        let a = args_of(&p(1, 0, None, &["C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\a b\\codex.js", "exec", "do\tit\nnow\u{7}"]));
        assert_eq!(a, "C:/Program_Files/nodejs/node C:/Users/a_b/codex exec do\\011it\\012now?");
        let b = args_of(&p(1, 0, None, &["C:\\x\\codex.EXE", "C:\\keep\\me.js"]));
        assert_eq!(b, "C:/x/codex C:\\keep\\me.js");
        let c = args_of(&Proc { pid: 1, ppid: 0, start: None, argv: vec![], name: "System".into() });
        assert_eq!(c, "System");
        assert_eq!(norm_program(".exe"), ".exe");
        assert_eq!(norm_program("claude.cmd"), "claude");
    }

    #[test]
    fn stale_parent_is_zero() {
        let t = Table::new(vec![p(10, 5, Some(100.0), &["a"]), p(5, 1, Some(200.0), &["b"]), p(11, 5, Some(300.0), &["c"]), p(12, 12, Some(1.0), &["d"])]);
        assert_eq!(t.ppid(t.get(10).unwrap()), 0, "pid 5 was reused after 10 started");
        assert_eq!(t.ppid(t.get(11).unwrap()), 5);
        assert_eq!(t.ppid(t.get(12).unwrap()), 0);
        assert!(t.matches(10, Some(102.0)));
        assert!(!t.matches(10, Some(104.0)));
        assert!(t.matches(10, None));
        assert!(!t.matches(99, None));
        let mut out = String::new();
        t.p_lines(400.0, &mut out);
        assert!(out.contains("P 10 0 05:00 a\n"), "{out}");
        assert_eq!(t.descendants(5, 10), vec![11]);
    }
}
