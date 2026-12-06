//! Path forms shared by `edits`, `roots` and `codex-threads`.

/// A Windows path: a drive (`C:\`, `C:/`, `C:`) or UNC (`\\server\share`), as `logic.js` `winPath`.
pub fn is_win(p: &str) -> bool {
    let b = p.as_bytes();
    (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b.len() == 2 || b[2] == b'\\' || b[2] == b'/'))
        || (b.len() >= 3 && b[0] == b'\\' && b[1] == b'\\' && b[2] != b'\\' && b[2] != b'/')
}

/// Absolute as `edits` reads transcripts (design §6): `^[A-Za-z]:[\\/]`, `\\`, or `/`.
pub fn is_abs(p: &str) -> bool {
    let b = p.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')) || p.starts_with("\\\\") || p.starts_with('/')
}

/// The one spelling paths leave the helper in (design §1): Windows paths get `/` separators and an
/// upper-case drive letter (a `\\?\` prefix goes); POSIX paths are unchanged. No trailing `/` is added
/// or removed.
pub fn canonical(p: &str) -> String {
    let p = if let Some(rest) = p.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{rest}")
    } else if let Some(rest) = p.strip_prefix("\\\\?\\") {
        rest.to_string()
    } else {
        p.to_string()
    };
    if !is_win(&p) {
        return p;
    }
    let mut s = p.replace('\\', "/");
    if s.as_bytes()[1] == b':' {
        let d = s[..1].to_ascii_uppercase();
        s.replace_range(..1, &d);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_forms() {
        assert_eq!(canonical("c:\\Users\\a\\x.rs"), "C:/Users/a/x.rs");
        assert_eq!(canonical("D:/x"), "D:/x");
        assert_eq!(canonical("\\\\srv\\share\\a"), "//srv/share/a");
        assert_eq!(canonical("\\\\?\\c:\\a"), "C:/a");
        assert_eq!(canonical("\\\\?\\UNC\\srv\\s\\a"), "//srv/s/a");
        assert_eq!(canonical("/home/a\\b"), "/home/a\\b");
        assert_eq!(canonical("rel\\x"), "rel\\x");
    }

    #[test]
    fn absolute() {
        for p in ["C:\\x", "c:/x", "\\\\srv\\s", "/x"] {
            assert!(is_abs(p), "{p}");
        }
        for p in ["C:", "C:x", "x/y", "", "\\x"] {
            assert!(!is_abs(p), "{p}");
        }
    }
}
