//! `reveal <path>`: select the item in Explorer (design §8). `SHOpenFolderAndSelectItems` (COM
//! initialised as its documentation requires); on failure `explorer.exe /select,"<path>"` started here,
//! so the path never crosses a shell command line.

use std::os::windows::process::CommandExt;
use std::path::Path;
use windows::core::HSTRING;
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName};

/// 0 shown, 1 error; the message says which way it went.
pub fn reveal(path: &str) -> (i32, String) {
    let p = Path::new(path);
    if !p.is_absolute() || std::fs::symlink_metadata(p).is_err() {
        return (1, format!("no such file or folder: {path}"));
    }
    let abs = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    match select(&abs) {
        Ok(()) => (0, "selected".into()),
        Err(e) => {
            let arg = format!("/select,\"{}\"", abs.display());
            match std::process::Command::new("explorer.exe").raw_arg(arg).spawn() {
                Ok(_) => (0, format!("explorer /select fallback ({e})")),
                Err(e2) => (1, format!("SHOpenFolderAndSelectItems: {e}; explorer: {e2}")),
            }
        }
    }
}

fn select(abs: &Path) -> windows::core::Result<()> {
    let name = HSTRING::from(abs.as_os_str());
    // SAFETY: COM initialised once on this thread (apartment-threaded, as the shell expects); the pidl
    // SHParseDisplayName allocates is freed with CoTaskMemFree after use.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        SHParseDisplayName(&name, None, &mut pidl, 0, None)?;
        let r = SHOpenFolderAndSelectItems(pidl, None, 0);
        CoTaskMemFree(Some(pidl as *const _));
        r
    }
}
