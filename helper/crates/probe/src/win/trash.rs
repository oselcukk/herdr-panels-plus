//! `trash <path>`: the Recycle Bin, or Windows' own permanent-delete question (design §7, as changed by
//! the user's decision of 2026-12-06): an item goes to the Recycle Bin; when Windows cannot recycle it (too
//! big for the bin, the bin off for the volume or by policy, a volume without a bin), Windows' own question
//! about deleting it for good asks the user, and the user decides. Never allowed: a permanent delete that
//! Windows did not ask about as a permanent delete; where Windows would not ask, the item is left in place
//! (exit 2).
//!
//! Two `IFileOperation`s at most, each with a progress sink and a window watcher; which question counts is
//! decided by when it appeared, never by its (localised) text: see `crate::verdict`.
//!
//! 1. The recycle pass (`RECYCLE_FLAGS`): `FOF_NOCONFIRMATION`, so Windows shows no "move to the Recycle
//!    Bin?" and no up-front "permanently delete?" question; `FOF_WANTNUKEWARNING` keeps the one warning
//!    that an item handed to the bin cannot be recycled after all (too big). A `PreDeleteItem` without
//!    TSF_DELETE_RECYCLE_IF_POSSIBLE (the shell has decided not to recycle) is vetoed (E_ABORT).
//! 2. After such a veto only, the permanent pass (`PERMANENT_FLAGS`): no FOF_ALLOWUNDO, so the shell is
//!    asked to delete for good and any question it shows is about that. Its `PreDeleteItem` is vetoed
//!    unless a question was seen first.
//!
//! The watcher thread lists this process's visible top-level windows every 10 ms while an operation runs
//! (FOF_SILENT: there is no progress window, so a new window is a shell question); the sink also lists them
//! at each `PreDeleteItem` / `PostDeleteItem`, so it knows what was seen before that point. Listing uses no
//! call that sends a window message, so it cannot block on the thread that shows the question.
//!
//! Exit codes: 0 recycled; 3 Windows asked about deleting it for good and the answer was No (or Cancel),
//! left in place; 5 deleted for good after Windows asked about deleting it for good and the user said Yes;
//! 2 refused (would be permanent and Windows did not ask about it), left in place; 1 error (also a delete
//! that failed after a Yes, e.g. a locked file), left in place; 4 deleted for good although Windows did
//! not ask about a permanent delete (never expected; reported loudly).

use crate::verdict::{judge, veto, Pass, Record, Verdict};
use std::cell::{Cell, RefCell};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::core::{implement, ComObject, Ref, Result as WinResult, HRESULT, HSTRING, PCWSTR};
use windows::Win32::Foundation::E_ABORT;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
use windows::Win32::UI::Shell::{
    FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName, FILEOPERATION_FLAGS,
    FOFX_ADDUNDORECORD, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING,
};
use windows_sys::Win32::Foundation::{HWND, LPARAM};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GetClassNameW, GetWindowThreadProcessId, InternalGetWindowText, IsWindowVisible,
};

/// The recycle pass (PROTOCOL.md, "trash"):
/// - FOF_ALLOWUNDO | FOFX_RECYCLEONDELETE: recycle when the volume can; FOFX_ADDUNDORECORD: Explorer's Undo.
/// - FOF_NOCONFIRMATION: no question before the shell starts, so the only window it can show is the next one
///   (the mod asked its own "Move … to the Recycle Bin?" already).
/// - FOF_WANTNUKEWARNING: "Send a warning if a file or folder is being destroyed during a delete operation
///   rather than recycled" (Microsoft, IFileOperation::SetOperationFlags). With FOF_NOCONFIRMATION it still
///   showed the too-big question on both runners (run 47597403300), after PreDeleteItem; the other no-bin
///   cases came to PreDeleteItem without TSF_DELETE_RECYCLE_IF_POSSIBLE and no question (vetoed here).
/// - FOF_SILENT: no progress window, so every new window of ours is a question (the watcher).
/// - FOF_NOERRORUI: errors (a locked file, ...) come back to us; the mod shows them. FOFX_EARLYFAILURE.
const RECYCLE_FLAGS: u32 = FOF_ALLOWUNDO.0
    | FOFX_RECYCLEONDELETE.0
    | FOFX_ADDUNDORECORD.0
    | FOF_WANTNUKEWARNING.0
    | FOF_NOCONFIRMATION.0
    | FOF_SILENT.0
    | FOF_NOERRORUI.0
    | FOFX_EARLYFAILURE.0;

/// The permanent pass: a delete without FOF_ALLOWUNDO (as Shift+Delete) and without FOF_NOCONFIRMATION, so
/// the shell's own confirmation, if it shows one, is about deleting for good.
const PERMANENT_FLAGS: u32 = FOF_SILENT.0 | FOF_NOERRORUI.0 | FOFX_EARLYFAILURE.0;

/// A window of ours that the watcher saw: when (ms after the operation started), class, title, and the
/// texts of its child windows (classic dialogs; DirectUI dialogs keep theirs inside).
#[derive(Clone)]
struct Seen {
    at: u128,
    class: String,
    title: String,
    texts: Vec<String>,
}

/// The windows seen so far in one operation (shared by the watcher thread and the sink).
#[derive(Default)]
struct Windows {
    known: Vec<isize>,
    seen: Vec<Seen>,
}

type State = Arc<Mutex<Windows>>;

/// List our windows now; new ones are recorded. Returns how many were seen in this operation so far.
fn scan(st: &State, t0: Instant) -> usize {
    let now = our_windows();
    let Ok(mut s) = st.lock() else { return 0 };
    for h in now {
        if !s.known.contains(&h) {
            s.known.push(h);
            let w = describe(h, t0);
            s.seen.push(w);
        }
    }
    s.seen.len()
}

struct Watch {
    state: State,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Watch {
    fn start(t0: Instant) -> Watch {
        // Windows that were there before the operation are not questions.
        let state: State = Arc::new(Mutex::new(Windows { known: our_windows(), seen: Vec::new() }));
        let stop = Arc::new(AtomicBool::new(false));
        let (s, st) = (state.clone(), stop.clone());
        let thread = std::thread::spawn(move || {
            while !st.load(Ordering::SeqCst) {
                scan(&s, t0);
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        Watch { state, stop, thread: Some(thread) }
    }
    fn finish(mut self, t0: Instant) -> Vec<Seen> {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        scan(&self.state, t0);
        self.state.lock().map(|v| v.seen.clone()).unwrap_or_default()
    }
}

/// Visible top-level windows of this process, console windows left out.
fn our_windows() -> Vec<isize> {
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> windows_sys::core::BOOL {
        // SAFETY: `l` is the `&mut Vec<isize>` passed to EnumWindows below, alive for the whole call.
        let out = unsafe { &mut *(l as *mut Vec<isize>) };
        let mut pid = 0u32;
        // SAFETY: a window handle from EnumWindows and a valid out-pointer; no message is sent.
        unsafe { GetWindowThreadProcessId(h, &mut pid) };
        // SAFETY: as above.
        if pid == std::process::id() && unsafe { IsWindowVisible(h) } != 0 {
            let c = class_of(h);
            if c != "ConsoleWindowClass" && c != "PseudoConsoleWindow" {
                out.push(h as isize);
            }
        }
        1
    }
    let mut out: Vec<isize> = Vec::new();
    // SAFETY: the callback only reads its arguments and pushes into `out`, which outlives the call.
    unsafe { EnumWindows(Some(each), &mut out as *mut Vec<isize> as LPARAM) };
    out
}

fn class_of(h: HWND) -> String {
    let mut b = [0u16; 256];
    // SAFETY: a valid buffer and its length; GetClassNameW sends no message.
    let n = unsafe { GetClassNameW(h, b.as_mut_ptr(), b.len() as i32) };
    String::from_utf16_lossy(&b[..n.max(0) as usize])
}

/// The window's text without WM_GETTEXT (InternalGetWindowText reads the window structure), so a window
/// whose thread is busy cannot block the watcher.
fn text_of(h: HWND) -> String {
    let mut b = [0u16; 512];
    // SAFETY: a valid buffer and its length.
    let n = unsafe { InternalGetWindowText(h, b.as_mut_ptr(), b.len() as i32) };
    String::from_utf16_lossy(&b[..n.max(0) as usize]).replace(['\r', '\n', '\t'], " ")
}

fn describe(h: isize, t0: Instant) -> Seen {
    unsafe extern "system" fn kid(h: HWND, l: LPARAM) -> windows_sys::core::BOOL {
        // SAFETY: `l` is the `&mut Vec<String>` passed to EnumChildWindows below.
        let out = unsafe { &mut *(l as *mut Vec<String>) };
        let t = text_of(h);
        if !t.trim().is_empty() && out.len() < 24 {
            out.push(t);
        }
        1
    }
    let hw = h as HWND;
    let mut texts: Vec<String> = Vec::new();
    // SAFETY: the callback only pushes into `texts`, which outlives the call.
    unsafe { EnumChildWindows(hw, Some(kid), &mut texts as *mut Vec<String> as LPARAM) };
    Seen { at: t0.elapsed().as_millis(), class: class_of(hw), title: text_of(hw), texts }
}

#[implement(IFileOperationProgressSink)]
struct Sink {
    pass: Pass,
    t0: Instant,
    state: State,
    rec: RefCell<Record>,
    pre: Cell<u32>,
    pre_at: Cell<Option<u128>>,
    post_at: Cell<Option<u128>>,
    flags: Cell<u32>,
}

impl IFileOperationProgressSink_Impl for Sink_Impl {
    fn StartOperations(&self) -> WinResult<()> {
        Ok(())
    }
    fn FinishOperations(&self, _hr: HRESULT) -> WinResult<()> {
        Ok(())
    }
    fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> {
        Ok(())
    }
    fn PostRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> {
        Ok(())
    }
    fn PreMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> {
        Ok(())
    }
    fn PostMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> {
        Ok(())
    }
    fn PreCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> {
        Ok(())
    }
    fn PostCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> {
        Ok(())
    }
    fn PreDeleteItem(&self, dwflags: u32, _item: Ref<IShellItem>) -> WinResult<()> {
        let n = scan(&self.state, self.t0);
        self.pre.set(self.pre.get() + 1);
        if self.pre_at.get().is_none() {
            self.pre_at.set(Some(self.t0.elapsed().as_millis()));
        }
        self.flags.set(self.flags.get() | dwflags);
        let mut r = self.rec.borrow_mut();
        if r.pre.is_none() {
            r.pre = Some((dwflags, n));
        }
        if veto(self.pass, dwflags, n) {
            r.vetoed += 1;
            return Err(E_ABORT.into());
        }
        Ok(())
    }
    fn PostDeleteItem(&self, _: u32, _item: Ref<IShellItem>, hrdelete: HRESULT, newly: Ref<IShellItem>) -> WinResult<()> {
        let n = scan(&self.state, self.t0);
        self.post_at.set(Some(self.t0.elapsed().as_millis()));
        let mut r = self.rec.borrow_mut();
        if hrdelete.is_ok() {
            if newly.is_null() {
                r.nobin += 1;
                if r.nobin_windows.is_none() {
                    r.nobin_windows = Some(n);
                }
            } else {
                r.recycled += 1;
            }
        } else if !(r.vetoed > 0 && hrdelete == E_ABORT) && r.failed.is_none() {
            r.failed = Some(hrdelete.0 as u32);
        }
        Ok(())
    }
    fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> {
        Ok(())
    }
    fn PostNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR, _: &PCWSTR, _: u32, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> {
        Ok(())
    }
    fn UpdateProgress(&self, _: u32, _: u32) -> WinResult<()> {
        Ok(())
    }
    fn ResetTimer(&self) -> WinResult<()> {
        Ok(())
    }
    fn PauseTimer(&self) -> WinResult<()> {
        Ok(())
    }
    fn ResumeTimer(&self) -> WinResult<()> {
        Ok(())
    }
}

pub struct Outcome {
    pub code: i32,
    pub message: String,
}

fn out(code: i32, message: impl Into<String>) -> Outcome {
    Outcome { code, message: message.into() }
}

/// Recycle `path`, or let Windows ask before a permanent delete.
pub fn trash(path: &str) -> Outcome {
    let raw = Path::new(path);
    if !raw.is_absolute() {
        return out(1, format!("refused: not an absolute path: {path}"));
    }
    let Ok(abs) = std::path::absolute(raw) else { return out(1, format!("cannot resolve {path}")) };
    if abs.parent().is_none() {
        return out(1, format!("refused: a volume root: {path}"));
    }
    if std::fs::symlink_metadata(&abs).is_err() {
        return out(1, format!("no such file or folder: {path}"));
    }
    match both(&abs) {
        Ok(o) => o,
        Err(e) => {
            if std::fs::symlink_metadata(&abs).is_err() {
                out(4, format!("DELETED WITHOUT A RECYCLE BIN ITEM after an error ({e}): {}", abs.display()))
            } else {
                out(1, format!("error: {e}"))
            }
        }
    }
}

/// The recycle pass; the permanent pass only when the first one's veto says the shell will not recycle.
fn both(abs: &Path) -> WinResult<Outcome> {
    // SAFETY: COM is initialised once on this thread, single-threaded apartment as the shell needs.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok()? };
    let (r1, d1) = run(abs, Pass::Recycle)?;
    let exists = std::fs::symlink_metadata(abs).is_ok();
    match judge(Pass::Recycle, &r1, exists) {
        Verdict::Exit(code, why) => Ok(out(code, format!("{why}: {} (recycle pass: {d1})", abs.display()))),
        Verdict::NextPass => {
            let (r2, d2) = run(abs, Pass::Permanent)?;
            let exists = std::fs::symlink_metadata(abs).is_ok();
            let (code, why) = match judge(Pass::Permanent, &r2, exists) {
                Verdict::Exit(c, w) => (c, w),
                Verdict::NextPass => (1, "error: no further pass"),
            };
            Ok(out(code, format!("{why}: {} (recycle pass, vetoed: {d1}; permanent pass: {d2})", abs.display())))
        }
    }
}

/// One operation: its record for `crate::verdict` and a one-line description for stderr.
fn run(abs: &Path, pass: Pass) -> WinResult<(Record, String)> {
    let p = HSTRING::from(abs.as_os_str());
    // SAFETY: plain COM calls on interfaces we own; arguments outlive each call.
    let item: IShellItem = unsafe { SHCreateItemFromParsingName(&p, None)? };
    let op: IFileOperation = unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_ALL)? };
    let t0 = Instant::now();
    let watch = Watch::start(t0);
    let sink = ComObject::new(Sink {
        pass,
        t0,
        state: watch.state.clone(),
        rec: RefCell::new(Record::default()),
        pre: Cell::new(0),
        pre_at: Cell::new(None),
        post_at: Cell::new(None),
        flags: Cell::new(0),
    });
    let iface: IFileOperationProgressSink = sink.to_interface();
    let flags = if pass == Pass::Recycle { RECYCLE_FLAGS } else { PERMANENT_FLAGS };
    // SAFETY: as above.
    let performed = (|| -> WinResult<()> {
        unsafe {
            op.SetOperationFlags(FILEOPERATION_FLAGS(flags))?;
            let cookie = op.Advise(&iface)?;
            op.DeleteItem(&item, None)?;
            let r = op.PerformOperations();
            let _ = op.Unadvise(cookie);
            r
        }
    })();
    // SAFETY: as above.
    let aborted = unsafe { op.GetAnyOperationsAborted() }.map(|b| b.as_bool()).unwrap_or(false);
    let seen = watch.finish(t0);
    let mut rec = sink.rec.borrow().clone();
    rec.performed = match &performed {
        Ok(()) => 0,
        Err(e) => e.code().0 as u32,
    };
    rec.aborted = aborted;
    rec.windows = seen.len();
    let windows = seen
        .iter()
        .map(|w| format!("@{}ms [{}] \"{}\"{}", w.at, w.class, w.title, if w.texts.is_empty() { String::new() } else { format!(" {:?}", w.texts) }))
        .collect::<Vec<_>>()
        .join("; ");
    let ms = |v: Option<u128>| v.map(|m| format!("{m}ms")).unwrap_or_else(|| "-".into());
    let detail = format!(
        "op={:#x} pre={} pre@{} flags={:#x} windows@pre={} vetoed={} recycled={} nobin={} windows@nobin={} post@{} aborted={} hr={:#010x} failed={} windows={}",
        flags,
        sink.pre.get(),
        ms(sink.pre_at.get()),
        sink.flags.get(),
        rec.pre.map(|p| p.1.to_string()).unwrap_or_else(|| "-".into()),
        rec.vetoed,
        rec.recycled,
        rec.nobin,
        rec.nobin_windows.map(|n| n.to_string()).unwrap_or_else(|| "-".into()),
        ms(sink.post_at.get()),
        aborted,
        rec.performed,
        rec.failed.map(|h| format!("{h:#010x}")).unwrap_or_else(|| "-".into()),
        if seen.is_empty() { "none".into() } else { windows }
    );
    Ok((rec, detail))
}
