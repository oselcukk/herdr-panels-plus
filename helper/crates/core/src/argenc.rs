//! `u:<enc>` argument encoding for free-form paths (design §1): the UTF-8 bytes, `[A-Za-z0-9.-]`
//! literal, every other byte `_HH` (two hex digits; [`encode`] writes upper case, [`decode`] reads
//! both). The alphabet survives any quoting layer a command line may pass through.

/// `s` as `u:<enc>`.
pub fn encode(s: &str) -> String {
    let mut out = String::with_capacity(2 + s.len());
    out.push_str("u:");
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || b == b'.' || b == b'-' {
            out.push(b as char);
        } else {
            out.push('_');
            out.push_str(&format!("{b:02X}"));
        }
    }
    out
}

/// An argument as the helper reads it: `u:<enc>` is decoded; anything else is taken as it is (so a
/// caller may send plain ASCII such as `-` or a number unencoded).
pub fn decode(arg: &str) -> Result<String, String> {
    let Some(enc) = arg.strip_prefix("u:") else {
        return Ok(arg.to_string());
    };
    let b = enc.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if c == b'_' {
            let hex = b
                .get(i + 1..i + 3)
                .and_then(|h| std::str::from_utf8(h).ok())
                .and_then(|h| u8::from_str_radix(h, 16).ok())
                .ok_or_else(|| format!("bad escape at byte {i} of {arg:?}"))?;
            out.push(hex);
            i += 3;
        } else if c.is_ascii_alphanumeric() || c == b'.' || c == b'-' {
            out.push(c);
            i += 1;
        } else {
            return Err(format!("byte {c:#04x} not allowed in {arg:?}"));
        }
    }
    String::from_utf8(out).map_err(|_| format!("not UTF-8 after decoding: {arg:?}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        for s in ["", "-", "C:\\Users\\a b\\x,y\\", "/tmp/ü/ş", "a_b", "\\\\srv\\share\\\"q\"", "日本"] {
            let e = encode(s);
            assert!(e[2..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_'), "{e}");
            assert_eq!(decode(&e).unwrap(), s);
        }
    }

    #[test]
    fn examples() {
        assert_eq!(encode("C:\\a b"), "u:C_3A_5Ca_20b");
        assert_eq!(decode("u:C_3a_5ca").unwrap(), "C:\\a");
        assert_eq!(decode("-").unwrap(), "-");
        assert_eq!(decode("u:").unwrap(), "");
        assert!(decode("u:_4").is_err());
        assert!(decode("u:a b").is_err());
        assert!(decode("u:_FF").is_err());
    }

    #[test]
    fn shared_vectors() {
        let text = include_str!("../../../testdata/argenc.json");
        let v: serde_json::Value = serde_json::from_str(text).unwrap();
        let cases = v["cases"].as_array().unwrap();
        assert!(cases.len() >= 10);
        for c in cases {
            let s = c["s"].as_str().unwrap();
            let e = c["enc"].as_str().unwrap();
            assert_eq!(encode(s), e, "encode {s:?}");
            assert_eq!(decode(e).unwrap(), s, "decode {e:?}");
        }
    }
}
