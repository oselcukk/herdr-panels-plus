//! `trash <path>`: recycle or fail, never a permanent delete (design §7).
//!
//! `IFileOperation` with FOF_ALLOWUNDO | FOFX_RECYCLEONDELETE (and no UI), plus our own progress sink:
//! `PreDeleteItem` vetoes (E_ABORT) any delete whose flags lack TSF_DELETE_RECYCLE_IF_POSSIBLE, which
//! cancels it and every later operation before any dialog; `PostDeleteItem` counts success only when
//! a Recycle Bin item was created. Exit codes: 0 recycled, 2 refused (would be permanent), 1 error,
//! 4 deleted without a bin item (never expected; reported loudly).

use std::cell::Cell;
use std::path::Path;
use windows::core::{implement, ComObject, Ref, Result as WinResult, HRESULT, HSTRING, PCWSTR};
use windows::Win32::Foundation::E_ABORT;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
use windows::Win32::UI::Shell::{
    FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName, FILEOPERATION_FLAGS,
    FOFX_ADDUNDORECORD, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, TSF_DELETE_RECYCLE_IF_POSSIBLE,
};

#[derive(Default)]
#[implement(IFileOperationProgressSink)]
struct Sink {
    pre: Cell<u32>,
    vetoed: Cell<u32>,
    recycled: Cell<u32>,
    no_bin: Cell<u32>,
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
        self.flags.set(self.flags.get() | dwflags);
        if dwflags & (TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32) == 0 {
            self.vetoed.set(self.vetoed.get() + 1);
            return Err(E_ABORT.into());
        }
        Ok(())
    }
    fn PostDeleteItem(&self, _: u32, _item: Ref<IShellItem>, hrdelete: HRESULT, newly: Ref<IShellItem>) -> WinResult<()> {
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

/// Recycle `path` or leave it in place.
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
    let flags = FOF_ALLOWUNDO.0 | FOFX_RECYCLEONDELETE.0 | FOFX_ADDUNDORECORD.0 | FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_NOERRORUI.0 | FOFX_EARLYFAILURE.0;
    let sink = ComObject::new(Sink::default());
    let iface: IFileOperationProgressSink = sink.to_interface();
    // SAFETY: as above.
    let performed = unsafe {
        op.SetOperationFlags(FILEOPERATION_FLAGS(flags))?;
        let cookie = op.Advise(&iface)?;
        op.DeleteItem(&item, None)?;
        let r = op.PerformOperations();
        let _ = op.Unadvise(cookie);
        r
    };
    let exists = std::fs::symlink_metadata(abs).is_ok();
    let detail = format!(
        "pre={} flags={:#x} vetoed={} recycled={} nobin={} hr={}",
        sink.pre.get(),
        sink.flags.get(),
        sink.vetoed.get(),
        sink.recycled.get(),
        sink.no_bin.get(),
        match (&performed, sink.failed.get()) {
            (Err(e), _) => format!("{:#010x}", e.code().0 as u32),
            (Ok(()), Some(h)) => format!("{:#010x}", h.0 as u32),
            _ => "0".into(),
        }
    );
    if sink.no_bin.get() > 0 || (!exists && sink.recycled.get() == 0) {
        return Ok(out(4, format!("DELETED WITHOUT A RECYCLE BIN ITEM: {} ({detail})", abs.display())));
    }
    if sink.vetoed.get() > 0 {
        return Ok(out(2, format!("refused: the delete would be permanent; left in place ({detail})")));
    }
    if sink.recycled.get() > 0 && !exists && performed.is_ok() {
        return Ok(out(0, format!("recycled ({detail})")));
    }
    Ok(out(1, format!("not recycled; {} ({detail})", if exists { "left in place" } else { "gone" })))
}
