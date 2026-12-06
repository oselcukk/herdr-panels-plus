//! `trash <path>`: the Recycle Bin, or Windows' own permanent-delete question (design §7, as changed by
//! the user's decision of 2026-12-06): an item goes to the Recycle Bin; when Windows cannot recycle it (too
//! big for the bin, the bin off for the volume or by policy, a volume without a bin), the shell's own
//! "permanently delete?" warning asks the user, and the user decides. Never allowed: a permanent delete
//! that Windows did not ask about; where Windows would not ask (the bin off and its delete confirmation
//! off), the item is left in place (exit 2).
//!
//! `IFileOperation` with the flags in `flags()` (each one's reason is there), plus:
//!
//! - a progress sink: `PreDeleteItem` notes the transfer flags (TSF_DELETE_RECYCLE_IF_POSSIBLE or not) and,
//!   with `BELT` on, vetoes (E_ABORT) a delete that will not recycle when no Windows question has been seen
//!   yet; `PostDeleteItem` tells a Recycle Bin item (`psiNewlyCreated` set) from a permanent delete (null);
//! - a watcher thread that lists this process's visible top-level windows every 10 ms while the operation
//!   runs (FOF_SILENT: there is no progress window, so a new window is a shell question). It uses no call
//!   that sends a window message, so it cannot block on the thread that shows the question.
//!
//! Exit codes: 0 recycled; 3 Windows asked and the answer was No (or Cancel), left in place; 5 deleted
//! for good after Windows asked and the user said Yes; 2 refused by the belt (would be permanent and
//! Windows had not asked), left in place; 1 error, left in place; 4 deleted for good although no Windows
//! question was seen (never expected; reported loudly).

use std::cell::Cell;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::core::{implement, ComObject, Ref, Result as WinResult, HRESULT, HSTRING, PCWSTR};
use windows::Win32::Foundation::E_ABORT;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
use windows::Win32::UI::Shell::{
    FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName, FILEOPERATION_FLAGS,
    FOFX_ADDUNDORECORD, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, TSF_DELETE_RECYCLE_IF_POSSIBLE,
};
use windows_sys::Win32::Foundation::{HWND, LPARAM};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GetClassNameW, GetWindowThreadProcessId, InternalGetWindowText, IsWindowVisible,
};

/// The operation flags (PROTOCOL.md, "trash"):
/// - FOF_ALLOWUNDO | FOFX_RECYCLEONDELETE: recycle when the volume can.
/// - FOFX_ADDUNDORECORD: Explorer's Undo knows about it.
/// - FOF_WANTNUKEWARNING: "Send a warning if a file or folder is being destroyed during a delete
///   operation rather than recycled" (Microsoft, IFileOperation::SetOperationFlags): the "too big to
///   recycle" question.
/// - no FOF_NOCONFIRMATION: with it, Windows deleted for good without asking on \\localhost\C$ (no bin)
///   too, not only with the bin off (CI runners, run 47597403300); FOF_WANTNUKEWARNING only "partially
///   overrides" it (Microsoft) and kept the too-big question alone. Without it Windows asks "permanently
///   delete?" for a volume without a bin and "too big to recycle?" whatever the bin's "Display delete
///   confirmation dialog" setting; with that setting on it also asks "move to the Recycle Bin?" and, for a
///   bin that is off (NukeOnDelete, NoRecycleFiles), "permanently delete?". With the setting off (Windows'
///   default) and the bin off, Windows deletes for good without a question (run 47598572669, belt off):
///   the belt refuses that delete (exit 2).
/// - FOF_SILENT: no progress window, so every new window of ours is a question (the watcher).
/// - FOF_NOERRORUI: errors (a locked file, ...) come back to us; the mod shows them.
/// - FOFX_EARLYFAILURE: stop at the first error.
fn flags() -> u32 {
    FOF_ALLOWUNDO.0 | FOFX_RECYCLEONDELETE.0 | FOFX_ADDUNDORECORD.0 | FOF_WANTNUKEWARNING.0 | FOF_SILENT.0 | FOF_NOERRORUI.0 | FOFX_EARLYFAILURE.0
}

/// The belt: `PreDeleteItem` vetoes a delete that will not recycle (no TSF_DELETE_RECYCLE_IF_POSSIBLE)
/// while no Windows question has been seen, so Windows cannot delete for good without asking. On the CI
/// runners every question Windows asks for such a delete came before `PreDeleteItem` (the shell asks first,
/// then deletes); a no-recycle `PreDeleteItem` without one was always followed by a silent permanent delete.
const BELT: bool = true;

/// A window of ours that the watcher saw: when (ms after the operation started), class, title, and the
/// texts of its child windows (classic dialogs; DirectUI dialogs keep theirs inside).
#[derive(Clone)]
struct Seen {
    at: u128,
    class: String,
    title: String,
    texts: Vec<String>,
}

struct Watch {
    seen: Arc<Mutex<Vec<Seen>>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Watch {
    fn start(t0: Instant) -> Watch {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let before = our_windows();
        let (s, st) = (seen.clone(), stop.clone());
        let thread = std::thread::spawn(move || {
            let mut known: Vec<isize> = before;
            while !st.load(Ordering::SeqCst) {
                for h in our_windows() {
                    if known.contains(&h) {
                        continue;
                    }
                    known.push(h);
                    let w = describe(h, t0);
                    if let Ok(mut v) = s.lock() {
                        v.push(w);
                    }
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        Watch { seen, stop, thread: Some(thread) }
    }
    fn finish(mut self) -> Vec<Seen> {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        self.seen.lock().map(|v| v.clone()).unwrap_or_default()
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
    t0: Instant,
    asked: Arc<Mutex<Vec<Seen>>>,
    pre: Cell<u32>,
    pre_at: Cell<Option<u128>>,
    vetoed: Cell<u32>,
    recycled: Cell<u32>,
    no_bin: Cell<u32>,
    post_at: Cell<Option<u128>>,
    failed: Cell<Option<HRESULT>>,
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
        self.pre.set(self.pre.get() + 1);
        if self.pre_at.get().is_none() {
            self.pre_at.set(Some(self.t0.elapsed().as_millis()));
        }
        self.flags.set(self.flags.get() | dwflags);
        let asked = self.asked.lock().map(|v| !v.is_empty()).unwrap_or(false);
        if BELT && dwflags & (TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32) == 0 && !asked {
            self.vetoed.set(self.vetoed.get() + 1);
            return Err(E_ABORT.into());
        }
        Ok(())
    }
    fn PostDeleteItem(&self, _: u32, _item: Ref<IShellItem>, hrdelete: HRESULT, newly: Ref<IShellItem>) -> WinResult<()> {
        self.post_at.set(Some(self.t0.elapsed().as_millis()));
        if hrdelete.is_ok() {
            if newly.is_null() {
                self.no_bin.set(self.no_bin.get() + 1);
            } else {
                self.recycled.set(self.recycled.get() + 1);
            }
        } else {
            self.failed.set(Some(hrdelete));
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
    match run(&abs) {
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

fn run(abs: &Path) -> WinResult<Outcome> {
    // SAFETY: COM is initialised once on this thread, single-threaded apartment as the shell needs.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok()? };
    let p = HSTRING::from(abs.as_os_str());
    // SAFETY: plain COM calls on interfaces we own; arguments outlive each call.
    let item: IShellItem = unsafe { SHCreateItemFromParsingName(&p, None)? };
    let op: IFileOperation = unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_ALL)? };
    let t0 = Instant::now();
    let watch = Watch::start(t0);
    let sink = ComObject::new(Sink {
        t0,
        asked: watch.seen.clone(),
        pre: Cell::new(0),
        pre_at: Cell::new(None),
        vetoed: Cell::new(0),
        recycled: Cell::new(0),
        no_bin: Cell::new(0),
        post_at: Cell::new(None),
        failed: Cell::new(None),
        flags: Cell::new(0),
    });
    let iface: IFileOperationProgressSink = sink.to_interface();
    // SAFETY: as above.
    let performed = (|| -> WinResult<()> {
        unsafe {
            op.SetOperationFlags(FILEOPERATION_FLAGS(flags()))?;
            let cookie = op.Advise(&iface)?;
            op.DeleteItem(&item, None)?;
            let r = op.PerformOperations();
            let _ = op.Unadvise(cookie);
            r
        }
    })();
    // SAFETY: as above.
    let aborted = unsafe { op.GetAnyOperationsAborted() }.map(|b| b.as_bool()).unwrap_or(false);
    let seen = watch.finish();
    let exists = std::fs::symlink_metadata(abs).is_ok();
    let asked = !seen.is_empty();
    let windows = seen
        .iter()
        .map(|w| format!("@{}ms [{}] \"{}\"{}", w.at, w.class, w.title, if w.texts.is_empty() { String::new() } else { format!(" {:?}", w.texts) }))
        .collect::<Vec<_>>()
        .join("; ");
    let ms = |v: Option<u128>| v.map(|m| format!("{m}ms")).unwrap_or_else(|| "-".into());
    let detail = format!(
        "pre={} pre@{} flags={:#x} vetoed={} recycled={} nobin={} post@{} aborted={} hr={} windows={}",
        sink.pre.get(),
        ms(sink.pre_at.get()),
        sink.flags.get(),
        sink.vetoed.get(),
        sink.recycled.get(),
        sink.no_bin.get(),
        ms(sink.post_at.get()),
        aborted,
        match (&performed, sink.failed.get()) {
            (Err(e), _) => format!("{:#010x}", e.code().0 as u32),
            (Ok(()), Some(h)) => format!("{:#010x}", h.0 as u32),
            _ => "0".into(),
        },
        if asked { windows } else { "none".into() }
    );
    if !exists {
        if sink.recycled.get() > 0 && sink.no_bin.get() == 0 && performed.is_ok() {
            return Ok(out(0, format!("recycled ({detail})")));
        }
        if asked {
            return Ok(out(5, format!("deleted for good after Windows asked and the answer was yes: {} ({detail})", abs.display())));
        }
        return Ok(out(4, format!("DELETED WITHOUT A RECYCLE BIN ITEM AND WITHOUT A WINDOWS QUESTION: {} ({detail})", abs.display())));
    }
    if sink.vetoed.get() > 0 {
        return Ok(out(2, format!("refused: the delete would be permanent and Windows did not ask; left in place ({detail})")));
    }
    if asked {
        return Ok(out(3, format!("kept: Windows asked and the answer was no; left in place ({detail})")));
    }
    Ok(out(1, format!("not recycled; left in place ({detail})")))
}
