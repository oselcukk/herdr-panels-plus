//! `edits`: the port of `EXTRACT_PL` (files-plus/changes-plus `project.js`). Reads every transcript from
//! where the last read stopped, complete lines only, and prints per file `F\t<file>`, an
//! `E\t<timestamp>\t<absolute path>` per edit, then `OFF\t<bytes read up to>`. Paths in `E` are in
//! canonical form ([`crate::paths::canonical`]).

use crate::out::{field, line};
use crate::paths::{canonical, is_abs, is_win};
use crate::scan::{contains, glob};
use serde_json::Value;
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Seek, SeekFrom};

/// A first read looks at the session transcript's last 16 MiB, a sub-agent's last 2 MiB.
pub const FIRST_BYTES: u64 = 16 * 1024 * 1024;
pub const FIRST_SUB_BYTES: u64 = 2 * 1024 * 1024;

/// `edits <subdir|-> [<file> <offset> <cwd>]...` with the arguments already decoded.
pub fn edits(dir: &str, files: &[(String, i64, String)]) -> String {
    let mut out = String::new();
    let mut seen = HashSet::new();
    for (f, off, cwd) in files {
        seen.insert(f.clone());
        one(&mut out, f, *off, FIRST_BYTES, cwd);
    }
    if dir != "-" {
        for name in glob(std::path::Path::new(dir), "agent-", ".jsonl") {
            let f = join(dir, &name);
            if !seen.contains(&f) {
                one(&mut out, &f, -1, FIRST_SUB_BYTES, "");
            }
        }
    }
    out
}

/// `logic.js` `joinPath`: the folder's own separator.
fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') || (is_win(dir) && dir.ends_with('\\')) {
        return format!("{dir}{name}");
    }
    let sep = if is_win(dir) && (dir.contains('\\') || !dir.contains('/')) { '\\' } else { '/' };
    format!("{dir}{sep}{name}")
}

fn one(out: &mut String, f: &str, off: i64, cap: u64, cwd: &str) {
    let Ok(meta) = std::fs::metadata(f) else { return };
    let size = meta.len();
    let mut off: u64 = if off < 0 { size.saturating_sub(cap) } else { off as u64 };
    if size < off {
        off = 0;
    }
    line(out, &["F", &field(f)]);
    if size == off {
        line(out, &["OFF", &off.to_string()]);
        return;
    }
    let opened = std::fs::File::open(f).and_then(|mut h| h.seek(SeekFrom::Start(off)).map(|_| h));
    let Ok(h) = opened else {
        line(out, &["OFF", &off.to_string()]);
        return;
    };
    let mut cwd = cwd.to_string();
    let mut r = BufReader::with_capacity(256 * 1024, h);
    let mut n = 0u64;
    let mut l = Vec::new();
    loop {
        l.clear();
        match r.read_until(b'\n', &mut l) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if l.last() != Some(&b'\n') {
            break;
        }
        n += l.len() as u64;
        scan_line(out, &l, &mut cwd);
    }
    line(out, &["OFF", &(off + n).to_string()]);
}

const EDIT_NAMES: [&str; 4] = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

fn is_edit_line(l: &[u8]) -> bool {
    EDIT_NAMES.iter().any(|n| contains(l, format!("\"name\":\"{n}\"").as_bytes())) && contains(l, b"\"type\":\"assistant\"")
}

fn is_patch_line(l: &[u8]) -> bool {
    [&b"*** Add File: "[..], b"*** Update File: ", b"*** Delete File: ", b"*** Move to: ", b"\"patch_apply_"].iter().any(|p| contains(l, p))
}

/// A JSON scalar as perl prints it (`undef` and references give nothing).
fn scalar(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(if *b { "1".into() } else { String::new() }),
        _ => None,
    }
}

/// `abs_`: trimmed, no tab or newline, absolute or joined to the thread's cwd; canonical.
fn abs_path(p: &str, cwd: &str) -> Option<String> {
    let p = p.trim_matches(|c: char| matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0b' | '\x0c'));
    if p.is_empty() || p.contains(['\t', '\n']) {
        return None;
    }
    if is_abs(p) {
        return Some(canonical(p));
    }
    if cwd.is_empty() {
        return None;
    }
    Some(canonical(&format!("{cwd}/{p}")))
}

fn emit(out: &mut String, ts: &str, p: &str) {
    line(out, &["E", &field(ts), p]);
}

fn scan_line(out: &mut String, l: &[u8], cwd: &mut String) {
    if is_edit_line(l) {
        let Ok(j) = serde_json::from_slice::<Value>(l) else { return };
        if j.get("type").and_then(Value::as_str) != Some("assistant") {
            return;
        }
        let Some(content) = j.get("message").and_then(|m| m.get("content")).and_then(Value::as_array) else { return };
        let ts = scalar(j.get("timestamp")).unwrap_or_default();
        for b in content {
            if b.get("type").and_then(Value::as_str) != Some("tool_use") {
                continue;
            }
            if !b.get("name").and_then(Value::as_str).is_some_and(|n| EDIT_NAMES.contains(&n)) {
                continue;
            }
            let Some(input) = b.get("input").filter(|i| i.is_object()) else { continue };
            let fp = input.get("file_path").filter(|v| !v.is_null()).or_else(|| input.get("notebook_path"));
            if let Some(a) = scalar(fp).and_then(|p| abs_path(&p, cwd)) {
                emit(out, &ts, &a);
            }
        }
    } else if contains(l, b"\"type\":\"turn_context\"") || contains(l, b"\"type\":\"session_meta\"") {
        let Ok(j) = serde_json::from_slice::<Value>(l) else { return };
        if let Some(c) = j.get("payload").and_then(|p| p.get("cwd")).and_then(Value::as_str) {
            if is_abs(c) {
                *cwd = c.to_string();
            }
        }
    } else if is_patch_line(l) {
        let Ok(j) = serde_json::from_slice::<Value>(l) else { return };
        let Some(p) = j.get("payload").filter(|p| p.is_object()) else { return };
        let ts = scalar(j.get("timestamp")).unwrap_or_default();
        let t = p.get("type").and_then(Value::as_str).unwrap_or("");
        if t.starts_with("patch_apply_") {
            if let Some(ch) = p.get("changes").and_then(Value::as_object) {
                for k in ch.keys() {
                    if let Some(a) = abs_path(k, cwd) {
                        emit(out, &ts, &a);
                    }
                }
            }
        } else if matches!(t, "custom_tool_call" | "function_call" | "local_shell_call") {
            let x = p.get("input").filter(|v| !v.is_null()).or_else(|| p.get("arguments")).cloned().unwrap_or(Value::Null);
            for text in texts(&x) {
                for h in patch_headers(&text) {
                    if let Some(a) = abs_path(&h, cwd) {
                        emit(out, &ts, &a);
                    }
                }
            }
        }
    }
}

/// The text(s) a tool call's input/arguments carry: a string that is itself JSON (function_call
/// arguments) gives its string leaves, a structure gives its string leaves, a plain string itself.
/// Decoding instead of perl's `s/\\n/\n/g` keeps Windows backslashes in paths intact.
fn texts(x: &Value) -> Vec<String> {
    fn leaves(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::String(s) => out.push(s.clone()),
            Value::Array(a) => a.iter().for_each(|e| leaves(e, out)),
            Value::Object(o) => o.values().for_each(|e| leaves(e, out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    match x {
        Value::String(s) => match serde_json::from_str::<Value>(s) {
            Ok(v @ (Value::Array(_) | Value::Object(_))) => leaves(&v, &mut out),
            _ => out.push(s.clone()),
        },
        Value::Array(_) | Value::Object(_) => leaves(x, &mut out),
        _ => {}
    }
    out
}

/// `^\*\*\* (?:(?:Add|Update|Delete) File|Move to): ([^\n"]+)` per line.
fn patch_headers(text: &str) -> Vec<String> {
    const HEADS: [&str; 4] = ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "];
    let mut out = Vec::new();
    for l in text.split('\n') {
        for h in HEADS {
            if let Some(rest) = l.strip_prefix(h) {
                let p: String = rest.chars().take_while(|&c| c != '"' && c != '\r').collect();
                if !p.is_empty() {
                    out.push(p);
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("hpcore-edits-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn claude_codex_and_offsets() {
        let d = tmp("a");
        let f = d.join("s.jsonl");
        let mut h = std::fs::File::create(&f).unwrap();
        writeln!(h, r#"{{"type":"assistant","timestamp":"T1","message":{{"content":[{{"type":"tool_use","name":"Edit","input":{{"file_path":"c:\\r\\a.rs"}}}},{{"type":"tool_use","name":"Write","input":{{"file_path":"rel/b.rs"}}}}]}}}}"#).unwrap();
        writeln!(h, r#"{{"type":"turn_context","payload":{{"cwd":"D:\\proj"}}}}"#).unwrap();
        writeln!(h, r#"{{"timestamp":"T2","type":"response_item","payload":{{"type":"function_call","arguments":"{{\"command\":[\"apply_patch\",\"*** Begin Patch\\n*** Update File: src\\\\x.rs\\n*** Move to: C:\\\\abs\\\\y.rs\\n\"]}}"}}}}"#).unwrap();
        writeln!(h, r#"{{"timestamp":"T3","type":"event_msg","payload":{{"type":"patch_apply_end","changes":{{"/u/z.rs":{{}}}}}}}}"#).unwrap();
        write!(h, r#"{{"type":"assistant","partial":"#).unwrap();
        drop(h);
        let fs = f.to_string_lossy().to_string();
        let out = edits("-", &[(fs.clone(), 0, "C:\\cwd".into())]);
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines[0], format!("F\t{fs}"));
        assert!(lines.contains(&"E\tT1\tC:/r/a.rs"), "{out}");
        assert!(lines.contains(&"E\tT1\tC:/cwd/rel/b.rs"), "{out}");
        assert!(lines.contains(&"E\tT2\tD:/proj/src/x.rs"), "{out}");
        assert!(lines.contains(&"E\tT2\tC:/abs/y.rs"), "{out}");
        assert!(lines.contains(&"E\tT3\t/u/z.rs"), "{out}");
        let complete = std::fs::read(&f).unwrap().iter().rposition(|&b| b == b'\n').unwrap() + 1;
        assert_eq!(*lines.last().unwrap(), format!("OFF\t{complete}"));
        // From the end: nothing new.
        let again = edits("-", &[(fs.clone(), complete as i64, String::new())]);
        assert_eq!(again, format!("F\t{fs}\nOFF\t{complete}\n"));
        // Missing file: nothing at all.
        assert_eq!(edits("-", &[("/nope/x".into(), 0, String::new())]), "");
    }

    #[test]
    fn subagents_and_first_read_cap() {
        let d = tmp("b");
        let sub = d.join("subagents");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("agent-1.jsonl"), "x\n").unwrap();
        std::fs::write(sub.join("other.jsonl"), "x\n").unwrap();
        let ds = sub.to_string_lossy().to_string();
        let out = edits(&ds, &[]);
        assert_eq!(out, format!("F\t{}\nOFF\t2\n", join(&ds, "agent-1.jsonl")));
        assert_eq!(join("C:\\a", "b"), "C:\\a\\b");
        assert_eq!(join("C:/a", "b"), "C:/a/b");
        assert_eq!(join("/a/", "b"), "/a/b");
    }
}
