//! Which processes hold a file or folder open (design §4): our own handle with FILE_READ_ATTRIBUTES and
//! every sharing mode, then `NtQueryInformationFile(FileProcessIdsUsingFileInformation)` (class 47).
//! No foreign handle is ever touched, so a process blocked on a pipe cannot hang the helper.

use std::os::windows::ffi::OsStrExt;
use std::sync::atomic::{AtomicU64, Ordering};

static OPEN_NS: AtomicU64 = AtomicU64::new(0);
static QUERY_NS: AtomicU64 = AtomicU64::new(0);
use std::path::{Path, PathBuf};
use windows_sys::Wdk::Storage::FileSystem::{FileProcessIdsUsingFileInformation, NtQueryInformationFile};
use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE, NTSTATUS, STATUS_BUFFER_OVERFLOW, STATUS_INFO_LENGTH_MISMATCH};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

// Statuses that mean the class itself is refused (the whole section fails rather than guessing).
const STATUS_INVALID_INFO_CLASS: NTSTATUS = 0xC000_0003_u32 as i32;
const STATUS_NOT_IMPLEMENTED: NTSTATUS = 0xC000_0002_u32 as i32;
const STATUS_NOT_SUPPORTED: NTSTATUS = 0xC000_00BB_u32 as i32;

pub enum Held {
    Pids(Vec<u32>),
    /// The file could not be opened or queried (gone, no access): treated as not held.
    Skip,
}

fn wide(p: &Path) -> Vec<u16> {
    p.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
}

/// The pids holding `path` open (including this process while it asks).
pub fn holders(path: &Path) -> Result<Held, String> {
    let w = wide(path);
    let t = std::time::Instant::now();
    // SAFETY: `w` is NUL-terminated and outlives the call; no security attributes or template.
    let h = unsafe {
        CreateFileW(
            w.as_ptr(),
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            std::ptr::null_mut(),
        )
    };
    OPEN_NS.fetch_add(t.elapsed().as_nanos() as u64, Ordering::Relaxed);
    if h == INVALID_HANDLE_VALUE {
        return Ok(Held::Skip);
    }
    let t = std::time::Instant::now();
    struct Spent(std::time::Instant);
    impl Drop for Spent {
        fn drop(&mut self) {
            QUERY_NS.fetch_add(self.0.elapsed().as_nanos() as u64, Ordering::Relaxed);
        }
    }
    let _spent = Spent(t);
    struct Close(windows_sys::Win32::Foundation::HANDLE);
    impl Drop for Close {
        fn drop(&mut self) {
            // SAFETY: owned handle, closed once.
            unsafe { CloseHandle(self.0) };
        }
    }
    let _c = Close(h);
    // FILE_PROCESS_IDS_USING_FILE_INFORMATION: a ULONG count, then ULONG_PTR pids (pointer-aligned).
    let mut buf: Vec<usize> = vec![0; 64];
    for _ in 0..8 {
        let mut iosb = IO_STATUS_BLOCK::default();
        let bytes = (buf.len() * size_of::<usize>()) as u32;
        // SAFETY: `buf` is `bytes` long and pointer-aligned; `iosb` is a valid out-pointer.
        let st = unsafe { NtQueryInformationFile(h, &mut iosb, buf.as_mut_ptr().cast(), bytes, FileProcessIdsUsingFileInformation) };
        if st == STATUS_INFO_LENGTH_MISMATCH || st == STATUS_BUFFER_OVERFLOW {
            let n = buf.len() * 4;
            buf = vec![0; n];
            continue;
        }
        if st == STATUS_INVALID_INFO_CLASS || st == STATUS_NOT_IMPLEMENTED || st == STATUS_NOT_SUPPORTED {
            return Err(format!("FileProcessIdsUsingFileInformation refused: NTSTATUS {:#010x}", st as u32));
        }
        if st < 0 {
            return Ok(Held::Skip);
        }
        let count = (buf[0] & 0xFFFF_FFFF) as usize;
        let count = count.min(buf.len() - 1);
        return Ok(Held::Pids(buf[1..1 + count].iter().map(|&p| p as u32).collect()));
    }
    Ok(Held::Skip)
}

/// `(pid, path)` for every candidate held by one of `pids`. Candidates are asked in parallel when many.
pub fn open_by(pids: &[u32], candidates: Vec<(PathBuf, bool)>) -> Result<Vec<(u32, PathBuf)>, String> {
    let t = std::time::Instant::now();
    let n = candidates.len();
    let r = open_by_inner(pids, candidates);
    let ms = |a: &AtomicU64| a.load(Ordering::Relaxed) as f64 / 1e6;
    hpcore::round::timing("class47", t, &format!("{n} files; CreateFileW {:.1}ms, query {:.1}ms (summed over threads)", ms(&OPEN_NS), ms(&QUERY_NS)));
    r
}

fn open_by_inner(pids: &[u32], candidates: Vec<(PathBuf, bool)>) -> Result<Vec<(u32, PathBuf)>, String> {
    let ask = |part: &[(PathBuf, bool)]| -> Result<Vec<(u32, PathBuf)>, String> {
        let mut out = Vec::new();
        for (p, _) in part {
            if let Held::Pids(hs) = holders(p)? {
                for h in hs {
                    if pids.contains(&h) {
                        out.push((h, p.clone()));
                    }
                }
            }
        }
        Ok(out)
    };
    if candidates.len() < 128 {
        return ask(&candidates);
    }
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).clamp(2, 8);
    let size = candidates.len().div_ceil(threads);
    let results: Vec<Result<Vec<(u32, PathBuf)>, String>> = std::thread::scope(|s| {
        let hs: Vec<_> = candidates.chunks(size).map(|c| s.spawn(move || ask(c))).collect();
        hs.into_iter().map(|h| h.join().unwrap_or_else(|_| Err("worker panicked".into()))).collect()
    });
    let mut out = Vec::new();
    for r in results {
        out.extend(r?);
    }
    Ok(out)
}
