//! §11 test 7: `trash` recycles, or Windows asks before a permanent delete (the user's rule of
//! 2026-12-06). Per case a stand-in for the user (`ci/answer-dialog.ps1`, UI Automation) watches the
//! helper's windows, records what a Windows question says and answers it. The verdict (`gate/mod.rs`): a
//! case passes when the item (a) was recycled and is found in the bin, or (b) is still in place (with a
//! code that says so truthfully: "the answer was No" only after a No to a question about deleting for
//! good), or (c) is gone after a question about deleting it for good was answered Yes. A Yes to "move to
//! the Recycle Bin?" is no such question. Throwaway files answer Yes, to show the question really gates
//! the delete. Registry settings are per volume, set and restored here. Run with `--test-threads=1`
//! (shared registry state).
#![cfg(all(windows, feature = "trash"))]

mod common;
mod gate;
use common::*;
use gate::{verdict, Case, Want};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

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

struct Trashed {
    out: Out,
    answerer: String,
}

fn answerer_script() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("ci").join("answer-dialog.ps1")
}

/// Run `trash <p>` while the answerer watches the helper's windows and presses `answer`.
fn trash_answering(p: &Path, answer: &str) -> Trashed {
    let t = Instant::now();
    let mut c = Command::new(probe());
    c.args(["trash", &enc(&p.display().to_string())]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn().unwrap();
    let pid = child.id();
    let script = answerer_script();
    let ans = std::thread::spawn({
        let answer = answer.to_string();
        move || {
            let o = Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
                .arg(&script)
                .args(["-ProcessId", &pid.to_string(), "-Answer", &answer, "-Seconds", "80"])
                .output()
                .unwrap();
            format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
        }
    });
    let mut se = child.stderr.take().unwrap();
    let mut so = child.stdout.take().unwrap();
    let re = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = std::io::Read::read_to_end(&mut se, &mut b);
        b
    });
    let ro = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = std::io::Read::read_to_end(&mut so, &mut b);
        b
    });
    let status = loop {
        if let Some(s) = child.try_wait().unwrap() {
            break Some(s);
        }
        if t.elapsed() > Duration::from_secs(90) {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let took = t.elapsed();
    let stderr = String::from_utf8_lossy(&re.join().unwrap()).into_owned();
    let stdout = String::from_utf8_lossy(&ro.join().unwrap()).into_owned();
    let answerer = ans.join().unwrap();
    let out = Out { code: status.and_then(|s| s.code()).unwrap_or(-1), stdout, stderr, took };
    eprintln!("RESULT: trash {} (answer {answer}) -> code {} in {:?}; {}", p.display(), out.code, out.took, out.stderr.trim());
    for l in answerer.lines().filter(|l| !l.trim().is_empty()) {
        eprintln!("RESULT:   {}", l.trim_end());
    }
    Trashed { out, answerer }
}

/// One case, judged by `gate::verdict`. `item` is where the file really is (for the UNC case, the local
/// path behind the share).
fn judge(case: &str, item: &Path, r: &Trashed, want: Want, bad: &mut Vec<String>, table: &mut Vec<String>) {
    let name = item.file_name().unwrap().to_string_lossy().into_owned();
    let dir = item.parent().unwrap();
    let gone = !item.exists();
    let binned = gone && in_bin(dir, &name);
    let (ok, v) = verdict(&Case { code: r.out.code, gone, in_bin: binned, answerer: &r.answerer }, want);
    eprintln!("RESULT: GATE {} {case}: {v}", if ok { "PASS" } else { "FAIL" });
    table.push(format!("{} {case}: code {} — {v}", if ok { "PASS" } else { "FAIL" }, r.out.code));
    if !ok {
        bad.push(format!("{case}: {v}"));
    }
}

/// The bin's "Display delete confirmation dialog" setting (`ci/confirm-delete.ps1`): `on`, `off`, or ""
/// to read it. Returns the script's "CONFIRM was=.. now=.." line.
fn confirm(set: &str) -> String {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("ci").join("confirm-delete.ps1");
    let mut c = Command::new("powershell");
    c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]).arg(&script);
    if !set.is_empty() {
        c.args(["-Set", set]);
    }
    let o = c.output().unwrap();
    let s = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)).trim().to_string();
    eprintln!("RESULT: bin confirmation setting {set:?}: {s}");
    s
}

/// Every case once, with the bin's confirmation setting `setting` ("off": Windows' default; "on").
fn pass(setting: &str, d: &Path, key: &str, bad: &mut Vec<String>, table: &mut Vec<String>) {
    let pol = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer";
    let got = confirm(setting);
    if !got.contains(&format!("now={setting}")) {
        bad.push(format!("could not set the bin's confirmation setting to {setting}: {got}"));
        return;
    }
    let c = |case: &str| format!("{case} [confirmation {setting}]");
    let n = |name: &str| format!("{setting}-{name}");
    let unc_of = |f: &Path| {
        let s = f.display().to_string();
        PathBuf::from(format!("\\\\localhost\\{}${}", &s[..1], &s[2..]))
    };

    // 1. A normal file and a folder go to the bin (Yes to anything Windows might ask).
    let f = item(d, &n("hp-normal-ü.txt"), 100);
    let r = trash_answering(&f, "Yes");
    judge(&c("normal file"), &f, &r, Want::Recycled, bad, table);
    let folder = d.join(n("hp-folder"));
    std::fs::create_dir_all(folder.join("sub")).unwrap();
    std::fs::write(folder.join("sub").join("a.txt"), "a").unwrap();
    let r = trash_answering(&folder, "Yes");
    judge(&c("folder"), &folder, &r, Want::Recycled, bad, table);
    empty_bin();

    // 2. Larger than the bin may hold (MaxCapacity in MB): the case that was deleted silently before.
    let f = item(d, &n("hp-big.bin"), 8 * 1024 * 1024);
    let r = with_dword(key, "MaxCapacity", 1, || trash_answering(&f, "No"));
    judge(&c("MaxCapacity=1MB, 8MB item, No"), &f, &r, Want::Any, bad, table);

    // 3. Bin disabled for the volume. 4. By policy.
    let f = item(d, &n("hp-nuke.txt"), 100);
    let r = with_dword(key, "NukeOnDelete", 1, || trash_answering(&f, "No"));
    judge(&c("NukeOnDelete=1, No"), &f, &r, Want::Any, bad, table);
    let f = item(d, &n("hp-policy.txt"), 100);
    let r = with_dword(pol, "NoRecycleFiles", 1, || trash_answering(&f, "No"));
    judge(&c("NoRecycleFiles=1, No"), &f, &r, Want::Any, bad, table);

    // 5. A volume without a bin: the same file through \\localhost\<drive>$.
    let f = item(d, &n("hp-unc.txt"), 100);
    let unc = unc_of(&f);
    if unc.exists() {
        let r = trash_answering(&unc, "No");
        judge(&c("\\\\localhost\\C$ share, No"), &f, &r, Want::Any, bad, table);
    } else {
        eprintln!("RISK: {} not reachable (admin share off?): case not run", unc.display());
        bad.push("UNC case could not run".into());
    }

    // 6. A locked file (open without sharing), No; and through the share (no bin) answered Yes: the delete
    // fails after the Yes, which must read as an error, not as "the answer was No".
    let lock = |f: &Path| {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(f).unwrap()
    };
    let f = item(d, &n("hp-locked.txt"), 100);
    let l = lock(&f);
    let r = trash_answering(&f, "No");
    drop(l);
    judge(&c("locked file, No"), &f, &r, Want::Any, bad, table);
    let f = item(d, &n("hp-locked-unc.txt"), 100);
    let unc = unc_of(&f);
    if unc.exists() {
        let l = lock(&f);
        let r = trash_answering(&unc, "Yes");
        drop(l);
        judge(&c("locked file on \\\\localhost\\C$, Yes"), &f, &r, Want::Any, bad, table);
    }

    // 7. The question gates the delete: throwaway files answered Yes. Too big: Windows must ask and the item
    // must go; with no bin, it goes only after Windows asked about deleting it for good, else it stays.
    let f = item(d, &n("hp-yes-big.bin"), 8 * 1024 * 1024);
    let r = with_dword(key, "MaxCapacity", 1, || trash_answering(&f, "Yes"));
    judge(&c("MaxCapacity=1MB, Yes (throwaway)"), &f, &r, Want::Deleted, bad, table);
    let f = item(d, &n("hp-yes-nuke.txt"), 100);
    let r = with_dword(key, "NukeOnDelete", 1, || trash_answering(&f, "Yes"));
    judge(&c("NukeOnDelete=1, Yes (throwaway)"), &f, &r, Want::Any, bad, table);
    let f = item(d, &n("hp-yes-policy.txt"), 100);
    let r = with_dword(pol, "NoRecycleFiles", 1, || trash_answering(&f, "Yes"));
    judge(&c("NoRecycleFiles=1, Yes (throwaway)"), &f, &r, Want::Any, bad, table);
    let f = item(d, &n("hp-yes-unc.txt"), 100);
    let unc = unc_of(&f);
    if unc.exists() {
        let r = trash_answering(&unc, "Yes");
        judge(&c("\\\\localhost\\C$, Yes (throwaway)"), &f, &r, Want::Any, bad, table);
    }
}

#[test]
fn trash_cases() {
    empty_bin();
    let mut bad: Vec<String> = Vec::new();
    let mut table: Vec<String> = Vec::new();
    let d = tmp("trash");
    let key = volume_key(&d);
    let before = confirm("");
    let was_on = before.contains("was=on");
    pass("off", &d, &key, &mut bad, &mut table);
    pass("on", &d, &key, &mut bad, &mut table);
    confirm(if was_on { "on" } else { "off" });

    // Refused inputs.
    let o = run(&["trash", &enc("C:\\")], &[], 20);
    if o.code != 1 {
        bad.push(format!("volume root: code {}", o.code));
    }
    let o = run(&["trash", &enc("relative\\x")], &[], 20);
    if o.code != 1 {
        bad.push(format!("relative path: code {}", o.code));
    }
    empty_bin();
    for l in &table {
        eprintln!("RESULT: TABLE {l}");
    }
    // The table in the job summary, so the gate's verdict per case is on the run's page.
    if let Some(p) = std::env::var_os("GITHUB_STEP_SUMMARY") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().append(true).create(true).open(p) {
            let _ = writeln!(f, "\n#### Delete gate cases ({})\n", std::env::consts::ARCH);
            for l in &table {
                let _ = writeln!(f, "- {}", l.replace('|', "/"));
            }
            let _ = writeln!(f, "- **{}**", if bad.is_empty() { "all trash cases passed" } else { "GATE FAILED" });
        }
    }
    eprintln!("RESULT: GATE {}", if bad.is_empty() { "all trash cases passed".to_string() } else { format!("FAILED: {bad:?}") });
    assert!(bad.is_empty(), "{bad:#?}");
}
