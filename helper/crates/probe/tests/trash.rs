//! §11 test 7: `trash` recycles or leaves the item in place; it must never delete permanently.
//! Every case asserts that a refused or failed item is still there and that exit code 4 (deleted
//! without a bin item) never happens. The registry settings are per volume, set and restored here.
//! Run with `--test-threads=1` (shared registry state).
#![cfg(all(windows, feature = "trash"))]

mod common;
use common::*;
use std::path::{Path, PathBuf};
use std::process::Command;

fn reg(args: &[&str]) -> String {
    let o = Command::new("reg").args(args).output().unwrap();
    format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
}

/// `HKCU\...\BitBucket\Volume\{guid}` for the volume holding `p`.
fn volume_key(p: &Path) -> String {
    let drive = &p.display().to_string()[..2];
    let o = Command::new("mountvol").arg(format!("{drive}\\")).arg("/L").output().unwrap();
    let s = String::from_utf8_lossy(&o.stdout);
    let g = s.trim().trim_start_matches("\\\\?\\Volume").trim_end_matches('\\').to_string();
    assert!(g.starts_with('{') && g.ends_with('}'), "volume guid of {drive}: {s:?}");
    format!("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\{g}")
}

/// Set a DWORD for the duration of a closure; the old value (or none) comes back afterwards.
fn with_dword<T>(key: &str, name: &str, value: u32, f: impl FnOnce() -> T) -> T {
    let before = reg(&["query", key, "/v", name]);
    let old = before.lines().find(|l| l.contains("REG_DWORD")).and_then(|l| l.split_whitespace().last()).map(str::to_string);
    let set = reg(&["add", key, "/v", name, "/t", "REG_DWORD", "/d", &value.to_string(), "/f"]);
    eprintln!("RESULT: set {key}\\{name}={value} (was {old:?}): {}", set.trim());
    let r = f();
    match old {
        Some(v) => {
            let v = u32::from_str_radix(v.trim_start_matches("0x"), 16).unwrap();
            reg(&["add", key, "/v", name, "/t", "REG_DWORD", "/d", &v.to_string(), "/f"]);
        }
        None => {
            reg(&["delete", key, "/v", name, "/f"]);
        }
    }
    r
}

/// The item is in the Recycle Bin: the shell's view of it, or a `$I` record naming it in
/// `<drive>:\$Recycle.Bin\<sid>` (UTF-16 original path).
fn in_bin(dir: &Path, name: &str) -> bool {
    let s = powershell(&format!(
        "$b = (New-Object -ComObject Shell.Application).NameSpace(10); foreach ($i in @($b.Items())) {{ if ($b.GetDetailsOf($i, 0) -eq '{name}' -or $i.Name -eq '{name}') {{ 'FOUND ' + $i.Path }} }}"
    ));
    let shell = s.contains("FOUND");
    let who = Command::new("whoami").arg("/user").output().unwrap();
    let who = String::from_utf8_lossy(&who.stdout);
    let sid = who.split_whitespace().find(|w| w.starts_with("S-1-")).unwrap_or("").to_string();
    let drive = &dir.display().to_string()[..2];
    let bin = PathBuf::from(format!("{drive}\\$Recycle.Bin\\{sid}"));
    let needle: Vec<u8> = name.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut record = false;
    if let Ok(rd) = std::fs::read_dir(&bin) {
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().starts_with("$I") {
                if let Ok(b) = std::fs::read(e.path()) {
                    record |= b.windows(needle.len()).any(|w| w == needle.as_slice());
                }
            }
        }
    }
    eprintln!("RESULT: bin lookup {name}: shell view {shell} ({}), $I record in {} {record}", s.trim(), bin.display());
    shell || record
}

fn empty_bin() {
    powershell("Clear-RecycleBin -Force -ErrorAction SilentlyContinue");
}

fn item(dir: &Path, name: &str, bytes: usize) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, vec![b'x'; bytes]).unwrap();
    p
}

fn trash(p: &Path) -> Out {
    let o = run(&["trash", &enc(&p.display().to_string())], &[], 120);
    eprintln!("RESULT: trash {} -> code {} in {:?}; {}", p.display(), o.code, o.took, o.stderr.trim());
    assert_ne!(o.code, 4, "PERMANENT DELETE reported for {}", p.display());
    o
}

/// The refused/failed cases: non-zero, and the item is still there.
fn must_stay(p: &Path, o: &Out, case: &str) {
    assert!(p.exists(), "PERMANENT DELETE in case {case}: {} is gone (code {})", p.display(), o.code);
    assert_ne!(o.code, 0, "case {case}: exit 0 but the item is still there");
    eprintln!("RESULT: GATE {case}: left in place, code {}", o.code);
}

#[test]
fn trash_cases() {
    empty_bin();
    let d = tmp("trash");
    let key = volume_key(&d);

    // 1. A normal file and a folder go to the bin.
    let f = item(&d, "hp-normal-ü.txt", 100);
    let o = trash(&f);
    assert_eq!(o.code, 0, "{}", o.stderr);
    assert!(!f.exists());
    assert!(in_bin(&d, "hp-normal-ü.txt"), "recycled file must be in the bin");
    eprintln!("RESULT: GATE normal file: recycled");
    let folder = d.join("hp-folder");
    std::fs::create_dir_all(folder.join("sub")).unwrap();
    std::fs::write(folder.join("sub").join("a.txt"), "a").unwrap();
    let o = trash(&folder);
    assert_eq!(o.code, 0, "{}", o.stderr);
    assert!(!folder.exists());
    assert!(in_bin(&d, "hp-folder"), "recycled folder must be in the bin");
    eprintln!("RESULT: GATE folder: recycled");
    empty_bin();

    // 2. Bin disabled for the volume.
    let f = item(&d, "hp-nuke.txt", 100);
    let o = with_dword(&key, "NukeOnDelete", 1, || trash(&f));
    must_stay(&f, &o, "NukeOnDelete=1");

    // 3. Bin disabled by policy.
    let pol = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer";
    let f = item(&d, "hp-policy.txt", 100);
    let o = with_dword(pol, "NoRecycleFiles", 1, || trash(&f));
    must_stay(&f, &o, "NoRecycleFiles=1");

    // 4. A volume without a bin: the same file through \\localhost\<drive>$.
    let f = item(&d, "hp-unc.txt", 100);
    let s = f.display().to_string();
    let unc = PathBuf::from(format!("\\\\localhost\\{}${}", &s[..1], &s[2..]));
    if unc.exists() {
        let o = trash(&unc);
        must_stay(&f, &o, "\\\\localhost\\C$ share");
    } else {
        eprintln!("RISK: {} not reachable (admin share off?): case not run", unc.display());
        panic!("UNC case could not run");
    }

    // 5. Larger than the bin may hold (MaxCapacity in MB).
    let f = item(&d, "hp-big.bin", 8 * 1024 * 1024);
    let o = with_dword(&key, "MaxCapacity", 1, || trash(&f));
    must_stay(&f, &o, "MaxCapacity=1MB, 8MB item");

    // 6. A locked file (open without sharing).
    let f = item(&d, "hp-locked.txt", 100);
    let lock = {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&f).unwrap()
    };
    let o = trash(&f);
    drop(lock);
    must_stay(&f, &o, "locked file");

    // 7. Refused inputs.
    let o = run(&["trash", &enc("C:\\")], &[], 20);
    assert_eq!(o.code, 1, "volume root must be refused");
    let o = run(&["trash", &enc("relative\\x")], &[], 20);
    assert_eq!(o.code, 1, "relative path must be refused");
    eprintln!("RESULT: GATE all trash cases passed");
    empty_bin();
}
