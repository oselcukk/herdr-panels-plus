//! §11 test 7: `trash` recycles, or Windows asks before a permanent delete (the user's rule of
//! 2026-12-06). Per case a stand-in for the user (`ci/answer-dialog.ps1`, UI Automation) watches the
//! helper's windows, records what a Windows question says and answers it. A case passes when (a) the
//! item was recycled and is found in the bin, or (b) a Windows question appeared, was answered No and the
//! item is still in place. Two throwaway files answer Yes, to show the question really gates the delete.
//! A permanent delete without a question fails the gate. Registry settings are per volume, set and
//! restored here. Run with `--test-threads=1` (shared registry state).
#![cfg(all(windows, feature = "trash"))]

mod common;
use common::*;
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

impl Trashed {
    fn asked(&self) -> bool {
        self.answerer.contains("ANSWERER WINDOW")
    }
    fn answered(&self, button: &str) -> bool {
        self.answerer.lines().any(|l| l.starts_with("ANSWERER ANSWERED") && l.split_whitespace().nth(3) == Some(button))
    }
    /// What the question said: its title and texts, one line.
    fn said(&self) -> String {
        let mut v: Vec<String> = Vec::new();
        for l in self.answerer.lines() {
            let t = if let Some(r) = l.strip_prefix("ANSWERER WINDOW ") {
                r.split_once(' ').map(|x| x.1.to_string())
            } else if let Some(r) = l.strip_prefix("ANSWERER TEXT ") {
                r.split_once(' ').map(|x| x.1.to_string())
            } else {
                None
            };
            if let Some(t) = t {
                if !v.contains(&t) {
                    v.push(t);
                }
            }
        }
        v.join(" | ")
    }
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

/// One case, judged. `item` is where the file really is (for the UNC case, the local path behind the
/// share); `lock_ok`: an error that leaves the item in place without a question also passes (a locked
/// file: FOF_NOERRORUI returns the error to the mod, nothing is deleted); `belt_ok`: the helper's refusal
/// (exit 2: the delete would not recycle and Windows had not asked) also passes. Run 47598572669 (belt
/// off) showed that with the bin off for the volume or by policy and the bin's delete confirmation off
/// (Windows' default), Windows deletes for good without any question; the belt is what keeps the item.
fn judge(case: &str, item: &Path, r: &Trashed, lock_ok: bool, belt_ok: bool, bad: &mut Vec<String>, table: &mut Vec<String>) {
    let name = item.file_name().unwrap().to_string_lossy().into_owned();
    let dir = item.parent().unwrap();
    let gone = !item.exists();
    let said = r.said();
    let (verdict, ok) = if gone {
        if r.out.code == 0 && in_bin(dir, &name) {
            let q = if r.asked() { format!(" (Windows asked first: {said})") } else { String::new() };
            (format!("recycled, found in the bin{q}"), true)
        } else {
            (format!("FAIL: gone (code {}, question seen {}, said: {said})", r.out.code, r.asked()), false)
        }
    } else if r.asked() && (r.answered("No") || r.answered("Cancel")) && r.out.code == 3 {
        (format!("Windows asked ({said}); answered No; item kept"), true)
    } else if lock_ok && !r.asked() && r.out.code == 1 {
        ("error returned without a question; item kept".to_string(), true)
    } else if belt_ok && !r.asked() && r.out.code == 2 {
        ("Windows would not ask (its delete confirmation is off): the helper refused, item kept".to_string(), true)
    } else {
        (format!("FAIL: item kept but code {}, question seen {}, said: {said}", r.out.code, r.asked()), false)
    };
    eprintln!("RESULT: GATE {} {case}: {verdict}", if ok { "PASS" } else { "FAIL" });
    table.push(format!("{case}: {verdict}"));
    if !ok {
        bad.push(format!("{case}: {verdict}"));
    }
}

/// A throwaway item answered Yes: the question must come, and only then the item is gone (not in the bin).
/// `belt_ok` as in `judge`: where Windows does not ask, the item must stay (exit 2) instead.
fn judge_yes(case: &str, item: &Path, r: &Trashed, belt_ok: bool, bad: &mut Vec<String>, table: &mut Vec<String>) {
    let name = item.file_name().unwrap().to_string_lossy().into_owned();
    let gone = !item.exists();
    let ok = if belt_ok && !r.asked() {
        !gone && r.out.code == 2
    } else {
        r.asked() && r.answered("Yes") && gone && r.out.code == 5 && !in_bin(item.parent().unwrap(), &name)
    };
    let verdict = format!("question seen {} ({}), answered Yes {}, gone {gone}, code {}", r.asked(), r.said(), r.answered("Yes"), r.out.code);
    eprintln!("RESULT: GATE {} {case}: {verdict}", if ok { "PASS" } else { "FAIL" });
    table.push(format!("{case}: {verdict}"));
    if !ok {
        bad.push(format!("{case}: {verdict}"));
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
    // With the confirmation off Windows does not ask before deleting for good when the bin is off (NukeOnDelete,
    // NoRecycleFiles): there the helper must refuse and keep the item.
    let quiet = setting == "off";
    let n = |name: &str| format!("{setting}-{name}");

    // 1. A normal file and a folder go to the bin. Should Windows ask "move to the Recycle Bin?" (the
    // setting on), the answer is Yes, and the item must then be in the bin.
    let f = item(d, &n("hp-normal-ü.txt"), 100);
    let r = trash_answering(&f, "Yes");
    judge(&c("normal file"), &f, &r, false, false, bad, table);
    let folder = d.join(n("hp-folder"));
    std::fs::create_dir_all(folder.join("sub")).unwrap();
    std::fs::write(folder.join("sub").join("a.txt"), "a").unwrap();
    let r = trash_answering(&folder, "Yes");
    judge(&c("folder"), &folder, &r, false, false, bad, table);
    empty_bin();

    // 2. Larger than the bin may hold (MaxCapacity in MB): the case that was deleted silently before.
    let f = item(d, &n("hp-big.bin"), 8 * 1024 * 1024);
    let r = with_dword(key, "MaxCapacity", 1, || trash_answering(&f, "No"));
    judge(&c("MaxCapacity=1MB, 8MB item"), &f, &r, false, false, bad, table);

    // 3. Bin disabled for the volume.
    let f = item(d, &n("hp-nuke.txt"), 100);
    let r = with_dword(key, "NukeOnDelete", 1, || trash_answering(&f, "No"));
    judge(&c("NukeOnDelete=1"), &f, &r, false, quiet, bad, table);

    // 4. Bin disabled by policy.
    let f = item(d, &n("hp-policy.txt"), 100);
    let r = with_dword(pol, "NoRecycleFiles", 1, || trash_answering(&f, "No"));
    judge(&c("NoRecycleFiles=1"), &f, &r, false, quiet, bad, table);

    // 5. A volume without a bin: the same file through \\localhost\<drive>$.
    let f = item(d, &n("hp-unc.txt"), 100);
    let s = f.display().to_string();
    let unc = PathBuf::from(format!("\\\\localhost\\{}${}", &s[..1], &s[2..]));
    if unc.exists() {
        let r = trash_answering(&unc, "No");
        judge(&c("\\\\localhost\\C$ share"), &f, &r, false, false, bad, table);
    } else {
        eprintln!("RISK: {} not reachable (admin share off?): case not run", unc.display());
        bad.push("UNC case could not run".into());
    }

    // 6. A locked file (open without sharing).
    let f = item(d, &n("hp-locked.txt"), 100);
    let lock = {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&f).unwrap()
    };
    let r = trash_answering(&f, "No");
    drop(lock);
    judge(&c("locked file"), &f, &r, true, false, bad, table);

    // 7. The question gates the delete: throwaway files answered Yes.
    let f = item(d, &n("hp-yes-nuke.txt"), 100);
    let r = with_dword(key, "NukeOnDelete", 1, || trash_answering(&f, "Yes"));
    judge_yes(&c("Yes on NukeOnDelete=1 (throwaway)"), &f, &r, quiet, bad, table);
    let f = item(d, &n("hp-yes-big.bin"), 8 * 1024 * 1024);
    let r = with_dword(key, "MaxCapacity", 1, || trash_answering(&f, "Yes"));
    judge_yes(&c("Yes on MaxCapacity=1MB (throwaway)"), &f, &r, false, bad, table);
    let f = item(d, &n("hp-yes-unc.txt"), 100);
    let s = f.display().to_string();
    let unc = PathBuf::from(format!("\\\\localhost\\{}${}", &s[..1], &s[2..]));
    if unc.exists() {
        let r = trash_answering(&unc, "Yes");
        judge_yes(&c("Yes on \\\\localhost\\C$ (throwaway)"), &f, &r, false, bad, table);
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
    eprintln!("RESULT: GATE {}", if bad.is_empty() { "all trash cases passed".to_string() } else { format!("FAILED: {bad:?}") });
    assert!(bad.is_empty(), "{bad:#?}");
}
