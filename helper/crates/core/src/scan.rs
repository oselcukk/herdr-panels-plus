//! Byte-level ports of the perl/grep patterns in `LINUX_SCRIPT` (perl reads bytes, so `.{0,900}` is
//! 900 bytes, not characters). Hand-written instead of a regex engine: each pattern is fixed-shape.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::UNIX_EPOCH;

pub fn find(h: &[u8], n: &[u8], from: usize) -> Option<usize> {
    if n.is_empty() || from > h.len() || h.len() - from < n.len() {
        return None;
    }
    let first = n[0];
    let last = h.len() - n.len();
    let mut i = from;
    while i <= last {
        i += h[i..=last].iter().position(|&b| b == first)?;
        if &h[i..i + n.len()] == n {
            return Some(i);
        }
        i += 1;
    }
    None
}

pub fn contains(h: &[u8], n: &[u8]) -> bool {
    find(h, n, 0).is_some()
}

/// `"<key>":"([^"]+)"`: the first occurrence that matches (an empty value is skipped, as the regex
/// would move on).
pub fn quoted_value<'a>(line: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut pat = Vec::with_capacity(key.len() + 5);
    pat.push(b'"');
    pat.extend_from_slice(key);
    pat.extend_from_slice(b"\":\"");
    let mut from = 0;
    while let Some(i) = find(line, &pat, from) {
        let s = i + pat.len();
        if let Some(len) = line[s..].iter().position(|&b| b == b'"') {
            if len > 0 {
                return Some(&line[s..s + len]);
            }
        }
        from = i + 1;
    }
    None
}

fn run(b: &[u8], at: usize, ok: impl Fn(u8) -> bool) -> usize {
    b[at.min(b.len())..].iter().take_while(|&&c| ok(c)).count()
}

/// Every `task-id>([A-Za-z0-9_-]+)</task-id>.{0,900}?<status>([a-z_]+)</status>` in a line, in order,
/// with perl's `/g` semantics (`.` is any byte but `\n`).
pub fn task_notes(line: &[u8]) -> Vec<(String, String)> {
    const OPEN: &[u8] = b"task-id>";
    const CLOSE: &[u8] = b"</task-id>";
    const SOPEN: &[u8] = b"<status>";
    const SCLOSE: &[u8] = b"</status>";
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(i) = find(line, OPEN, pos) {
        let id0 = i + OPEN.len();
        let idn = run(line, id0, |c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-');
        let after_id = id0 + idn;
        let mut matched = None;
        if idn > 0 && line[after_id..].starts_with(CLOSE) {
            let g0 = after_id + CLOSE.len();
            for gap in 0..=900usize {
                let p = g0 + gap;
                if p > line.len() {
                    break;
                }
                if gap > 0 && line[p - 1] == b'\n' {
                    break;
                }
                if line[p..].starts_with(SOPEN) {
                    let s0 = p + SOPEN.len();
                    let sn = run(line, s0, |c| c.is_ascii_lowercase() || c == b'_');
                    if sn > 0 && line[s0 + sn..].starts_with(SCLOSE) {
                        let id = String::from_utf8_lossy(&line[id0..after_id]).into_owned();
                        let st = String::from_utf8_lossy(&line[s0..s0 + sn]).into_owned();
                        matched = Some((id, st, s0 + sn + SCLOSE.len()));
                        break;
                    }
                }
            }
        }
        match matched {
            Some((id, st, end)) => {
                out.push((id, st));
                pos = end;
            }
            None => pos = i + 1,
        }
    }
    out
}

/// The model of the last line in `buf` that has `"type":"assistant"` and whose first `"model":"…"`
/// is not `<synthetic>` (the perl in `mo()` plus `tail -1`).
pub fn last_model(buf: &[u8]) -> Option<String> {
    let mut best = None;
    for line in buf.split(|&b| b == b'\n') {
        if !contains(line, b"\"type\":\"assistant\"") {
            continue;
        }
        if let Some(m) = quoted_value(line, b"model") {
            if m != b"<synthetic>" {
                best = Some(m);
            }
        }
    }
    best.map(|m| String::from_utf8_lossy(m).into_owned())
}

/// The last `"type":"(task_started|task_complete|turn_aborted)"` in `buf`, the whole match.
pub fn last_turn_event(buf: &[u8]) -> Option<&'static str> {
    const PATS: [&str; 3] = ["\"type\":\"task_started\"", "\"type\":\"task_complete\"", "\"type\":\"turn_aborted\""];
    let mut best: Option<(usize, &'static str)> = None;
    for p in PATS {
        let mut from = 0;
        let mut last = None;
        while let Some(i) = find(buf, p.as_bytes(), from) {
            last = Some(i);
            from = i + 1;
        }
        if let Some(i) = last {
            if best.is_none_or(|(b, _)| i > b) {
                best = Some((i, p));
            }
        }
    }
    best.map(|(_, p)| p)
}

/// Size and whole-second mtime (`stat -c '%s %Y'`).
pub fn size_mtime(p: &Path) -> Option<(u64, u64)> {
    let m = std::fs::metadata(p).ok()?;
    Some((m.len(), secs(m.modified().ok()?)))
}

/// `stat -c '%W %Y'`: birth (0 when the file system has none) and mtime, whole seconds.
pub fn birth_mtime(p: &Path) -> Option<String> {
    let m = std::fs::metadata(p).ok()?;
    let b = m.created().map(secs).unwrap_or(0);
    Some(format!("{} {}", b, secs(m.modified().ok()?)))
}

pub fn mtime(p: &Path) -> Option<u64> {
    std::fs::metadata(p).ok()?.modified().ok().map(secs)
}

fn secs(t: std::time::SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The last `n` bytes (`tail -c n`).
pub fn tail(p: &Path, n: u64) -> std::io::Result<Vec<u8>> {
    let mut f = File::open(p)?;
    let len = f.metadata()?.len();
    let start = len.saturating_sub(n);
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity((len - start) as usize);
    f.take(n).read_to_end(&mut buf)?;
    Ok(buf)
}

/// From byte `off` to the end, at most `cap` bytes.
pub fn read_from(p: &Path, off: u64, cap: u64) -> std::io::Result<Vec<u8>> {
    let mut f = File::open(p)?;
    f.seek(SeekFrom::Start(off))?;
    let mut buf = Vec::new();
    f.take(cap).read_to_end(&mut buf)?;
    Ok(buf)
}

/// The whole file, or `None`.
pub fn read(p: &Path) -> Option<Vec<u8>> {
    std::fs::read(p).ok()
}

/// File names in `dir` that start with `prefix` and end with `suffix`, sorted by bytes (as a glob).
pub fn glob(dir: &Path, prefix: &str, suffix: &str) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut v: Vec<String> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.len() >= prefix.len() + suffix.len() && n.starts_with(prefix) && n.ends_with(suffix) && !n.starts_with('.'))
        .collect();
    v.sort();
    v
}

/// `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`.
pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, &c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            _ => c.is_ascii_digit() || (b'a'..=b'f').contains(&c),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_like_perl() {
        let l = br#"{"x":"<task-id>a_1</task-id> blah <status>completed</status> <task-id>b-2</task-id><status>killed</status>"}"#;
        assert_eq!(task_notes(l), vec![("a_1".into(), "completed".into()), ("b-2".into(), "killed".into())]);
        // The lazy gap stops at the first <status> that completes the match.
        let l = b"task-id>x</task-id><status>Bad</status> <status>ok</status>";
        assert_eq!(task_notes(l), vec![("x".into(), "ok".into())]);
        // 900 bytes of gap is the limit.
        let mut l = b"task-id>x</task-id>".to_vec();
        l.extend(std::iter::repeat_n(b'.', 900));
        l.extend(b"<status>done</status>");
        assert_eq!(task_notes(&l).len(), 1);
        l.insert(25, b'.');
        assert_eq!(task_notes(&l).len(), 0);
        // A newline in the gap breaks it.
        assert!(task_notes(b"task-id>x</task-id>\n<status>done</status>").is_empty());
        // A failed start is retried at the next occurrence.
        assert_eq!(task_notes(b"task-id>task-id>y</task-id><status>s</status>").len(), 1);
    }

    #[test]
    fn values() {
        assert_eq!(quoted_value(br#"{"timestamp":"","timestamp":"T1"}"#, b"timestamp"), Some(&b"T1"[..]));
        assert_eq!(quoted_value(br#"{"model":"x"#, b"model"), None);
        let buf = b"{\"type\":\"assistant\",\"message\":{\"model\":\"m1\"}}\n{\"type\":\"assistant\",\"model\":\"<synthetic>\"}\n{\"type\":\"user\",\"model\":\"u\"}\n";
        assert_eq!(last_model(buf).as_deref(), Some("m1"));
        assert_eq!(last_model(b"").as_deref(), None);
        assert_eq!(last_turn_event(br#"x"type":"task_complete" "type":"task_started"y"#), Some("\"type\":\"task_started\""));
        assert!(is_uuid("11111111-2222-3333-4444-555555555555"));
        assert!(!is_uuid("11111111-2222-3333-4444-55555555555A"));
    }
}
