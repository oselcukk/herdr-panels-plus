//! The Windows host: the only place with `unsafe` (FFI), a SAFETY note per block.

pub mod files;
pub mod process;
pub mod reveal;
#[cfg(feature = "trash")]
pub mod trash;

use hpcore::proc::Table;
use hpcore::round::Host;
use std::path::PathBuf;
use windows_sys::Win32::System::SystemInformation::{IMAGE_FILE_MACHINE, IMAGE_FILE_MACHINE_AMD64, IMAGE_FILE_MACHINE_ARM64, IMAGE_FILE_MACHINE_I386};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, IsWow64Process2};

pub struct WinHost;

impl Host for WinHost {
    fn table(&self) -> Result<Table, String> {
        process::table().map(Table::new)
    }
    fn now(&self) -> f64 {
        crate::now()
    }
    fn env_var(&self, pid: u32, name: &str) -> Option<String> {
        process::env_var(pid, name).ok().and_then(|(v, _)| v)
    }
    fn open_files(&self, pids: &[u32], candidates: &mut dyn FnMut() -> Vec<(PathBuf, bool)>) -> Result<Vec<(u32, PathBuf)>, String> {
        files::open_by(pids, candidates())
    }
}

/// The machine's native architecture (`IsWow64Process2`): what an x64 build under emulation on an
/// arm64 machine reports as "arm64", so the caller can switch to the native build.
pub fn native_arch() -> &'static str {
    let mut process: IMAGE_FILE_MACHINE = 0;
    let mut native: IMAGE_FILE_MACHINE = 0;
    // SAFETY: the current-process pseudo handle and two valid out-pointers.
    let ok = unsafe { IsWow64Process2(GetCurrentProcess(), &mut process, &mut native) } != 0;
    if !ok {
        return crate::BUILD_ARCH;
    }
    match native {
        IMAGE_FILE_MACHINE_AMD64 => "x64",
        IMAGE_FILE_MACHINE_ARM64 => "arm64",
        IMAGE_FILE_MACHINE_I386 => "x86",
        _ => "unknown",
    }
}

pub fn home() -> PathBuf {
    if let Some(h) = std::env::var_os("USERPROFILE").filter(|h| !h.is_empty()) {
        return PathBuf::from(h);
    }
    let mut h = std::env::var_os("HOMEDRIVE").unwrap_or_default();
    h.push(std::env::var_os("HOMEPATH").unwrap_or_default());
    PathBuf::from(h)
}
