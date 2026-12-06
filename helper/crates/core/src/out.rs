//! Output built in memory and written once: a killed helper leaves no half round.

/// One `\n`-terminated line of tab-separated fields.
pub fn line(out: &mut String, fields: &[&str]) {
    for (i, f) in fields.iter().enumerate() {
        if i > 0 {
            out.push('\t');
        }
        out.push_str(f);
    }
    out.push('\n');
}

/// A field that must not break the line or add a field: `\t`, `\r` and `\n` become a space.
pub fn field(s: &str) -> String {
    s.chars().map(|c| if matches!(c, '\t' | '\n' | '\r') { ' ' } else { c }).collect()
}

/// `!\t<section>\t<message>`: a section that failed; its own lines are left out.
pub fn failed(out: &mut String, section: &str, msg: &str) {
    line(out, &["!", section, &field(msg)]);
}

/// File contents on one line, as `tr -d '\n'` gives them (and `\r` too: JSON does not need it).
pub fn one_line(bytes: &[u8]) -> String {
    let s = String::from_utf8_lossy(bytes);
    s.chars().filter(|&c| c != '\n' && c != '\r').collect()
}
