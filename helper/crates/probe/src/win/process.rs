// Modified from herdr@e8d7d97 src/platform/windows.rs (https://github.com/herdrdev/herdr), licensed
// under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt). Adapted parts: the Toolhelp
// snapshot (snapshot_processes), the command line read without PROCESS_VM_READ
// (read_process_command_line, command_line_to_argv), creation time (process_creation_time), the PEB
// and environment readers (read_process_parameters, read_process_environment,
// environment_variable_from_utf16, read_process_value, read_unicode_string, the Peb/Peb32/
// RtlUserProcessParameters prefixes) and the WOW64 cwd branch. Changes: a table of every process with
// creation time and argv for `P` lines; the environment reader takes a variable name and gains a WOW64
// fallback (32-bit PEB) used only when the native read fails; error paths return None instead of
// logging; SAFETY notes per unsafe block.

use hpcore::proc::Proc;
use std::ffi::c_void;
use std::mem::{size_of, MaybeUninit};
use std::ptr::null_mut;
use windows_sys::Wdk::System::Threading::{NtQueryInformationProcess, ProcessBasicInformation, ProcessCommandLineInformation, ProcessWow64Information};
use windows_sys::Win32::Foundation::{
    CloseHandle, LocalFree, FILETIME, HANDLE, INVALID_HANDLE_VALUE, NTSTATUS, STATUS_BUFFER_OVERFLOW, STATUS_BUFFER_TOO_SMALL, STATUS_INFO_LENGTH_MISMATCH,
    STATUS_SUCCESS, UNICODE_STRING,
};
use windows_sys::Win32::System::Diagnostics::Debug::ReadProcessMemory;
use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
use windows_sys::Win32::System::Memory::{VirtualQueryEx, MEMORY_BASIC_INFORMATION};
use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_BASIC_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ};
use windows_sys::Win32::UI::Shell::CommandLineToArgvW;

const MAX_PROCESS_ENVIRONMENT_BYTES: usize = 256 * 1024;
const PROCESS_ENVIRONMENT_READ_CHUNK_BYTES: usize = 16 * 1024;

pub struct Handle(pub HANDLE);

impl Handle {
    pub fn open(pid: u32, access: u32) -> Option<Self> {
        if pid == 0 {
            return None;
        }
        // SAFETY: OpenProcess takes plain values; a null result is checked.
        let h = unsafe { OpenProcess(access, 0, pid) };
        (!h.is_null()).then_some(Handle(h))
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the handle is owned and closed once.
        unsafe { CloseHandle(self.0) };
    }
}

/// FILETIME (100 ns since 1601) -> seconds since 1970.
pub fn filetime_secs(ft: FILETIME) -> f64 {
    let t = (u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime);
    t as f64 / 1e7 - 11_644_473_600.0
}

/// Every process: Toolhelp for pid/ppid/name; per pid creation time and argv with
/// PROCESS_QUERY_LIMITED_INFORMATION only. A process that cannot be opened keeps its name.
pub fn table() -> Result<Vec<Proc>, String> {
    // SAFETY: plain flags; the result is checked against INVALID_HANDLE_VALUE.
    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == INVALID_HANDLE_VALUE {
        return Err(format!("CreateToolhelp32Snapshot: {}", std::io::Error::last_os_error()));
    }
    let snap = Handle(snap);
    let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
    let mut out = Vec::with_capacity(512);
    // SAFETY: `entry` is a PROCESSENTRY32W with dwSize set, valid for the call.
    let mut ok = unsafe { Process32FirstW(snap.0, &mut entry) } != 0;
    while ok {
        let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
        let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
        out.push(Proc { pid: entry.th32ProcessID, ppid: entry.th32ParentProcessID, start: None, argv: Vec::new(), name });
        // SAFETY: as above.
        ok = unsafe { Process32NextW(snap.0, &mut entry) } != 0;
    }
    if out.is_empty() {
        return Err("empty process snapshot".into());
    }
    for p in &mut out {
        if let Some(h) = Handle::open(p.pid, PROCESS_QUERY_LIMITED_INFORMATION) {
            p.start = creation_time(h.0).map(filetime_secs);
            p.argv = read_command_line(h.0).and_then(|c| command_line_to_argv(&c)).unwrap_or_default();
        }
    }
    Ok(out)
}

pub fn creation_time(process: HANDLE) -> Option<FILETIME> {
    let mut c = FILETIME::default();
    let mut e = FILETIME::default();
    let mut k = FILETIME::default();
    let mut u = FILETIME::default();
    // SAFETY: four valid FILETIME out-pointers for the duration of the call.
    let ok = unsafe { GetProcessTimes(process, &mut c, &mut e, &mut k, &mut u) } != 0;
    ok.then_some(c)
}

/// The command line with only PROCESS_QUERY_LIMITED_INFORMATION (`ProcessCommandLineInformation`,
/// Windows 8.1+), which hardened runtimes do not deny as they deny PROCESS_VM_READ.
fn read_command_line(process: HANDLE) -> Option<String> {
    let mut required = 0u32;
    // SAFETY: a null buffer of length 0 only asks for the size; `required` is a valid out-pointer.
    let status = unsafe { NtQueryInformationProcess(process, ProcessCommandLineInformation, null_mut(), 0, &mut required) };
    if status != STATUS_BUFFER_TOO_SMALL && status != STATUS_INFO_LENGTH_MISMATCH && status != STATUS_BUFFER_OVERFLOW {
        return None;
    }
    let mut buffer = vec![0u8; required as usize];
    for _ in 0..2 {
        // SAFETY: `buffer` is `required` bytes; the kernel writes at most that and updates `required`.
        let status = unsafe { NtQueryInformationProcess(process, ProcessCommandLineInformation, buffer.as_mut_ptr().cast(), required, &mut required) };
        if status == STATUS_BUFFER_OVERFLOW || status == STATUS_BUFFER_TOO_SMALL || status == STATUS_INFO_LENGTH_MISMATCH {
            buffer = vec![0u8; required as usize];
            continue;
        }
        if status < 0 {
            return None;
        }
        break;
    }
    if buffer.len() < size_of::<UNICODE_STRING>() {
        return None;
    }
    // SAFETY: on success the buffer starts with a UNICODE_STRING; a Vec<u8> is only byte-aligned,
    // so it is read unaligned.
    let u = unsafe { buffer.as_ptr().cast::<UNICODE_STRING>().read_unaligned() };
    let len = usize::from(u.Length);
    let off = size_of::<UNICODE_STRING>();
    if len == 0 || !len.is_multiple_of(2) || off + len > buffer.len() {
        return None;
    }
    let units: Vec<u16> = buffer[off..off + len].as_chunks::<2>().0.iter().map(|c| u16::from_ne_bytes(*c)).collect();
    String::from_utf16(&units).ok().filter(|s| !s.is_empty())
}

fn command_line_to_argv(command_line: &str) -> Option<Vec<String>> {
    let wide: Vec<u16> = command_line.encode_utf16().chain(std::iter::once(0)).collect();
    let mut argc = 0;
    // SAFETY: `wide` is NUL-terminated and outlives the call; the result is freed with LocalFree below.
    let argv = unsafe { CommandLineToArgvW(wide.as_ptr(), &mut argc) };
    if argv.is_null() || argc <= 0 {
        return None;
    }
    // SAFETY: CommandLineToArgvW returned `argc` valid NUL-terminated pointers.
    let ptrs = unsafe { std::slice::from_raw_parts(argv, argc as usize) };
    let mut out = Vec::with_capacity(argc as usize);
    for &a in ptrs {
        if a.is_null() {
            continue;
        }
        let mut n = 0;
        // SAFETY: each argument is NUL-terminated inside the block CommandLineToArgvW allocated.
        unsafe {
            while *a.add(n) != 0 {
                n += 1;
            }
            out.push(String::from_utf16_lossy(std::slice::from_raw_parts(a, n)));
        }
    }
    // SAFETY: the block came from CommandLineToArgvW and is freed once.
    unsafe { LocalFree(argv.cast()) };
    Some(out)
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Peb {
    reserved1: [u8; 2],
    being_debugged: u8,
    reserved2: [u8; 1],
    reserved3: [*mut c_void; 2],
    ldr: *mut c_void,
    process_parameters: *mut RtlUserProcessParameters,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CurDir {
    dos_path: UNICODE_STRING,
    handle: HANDLE,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct RtlUserProcessParameters {
    maximum_length: u32,
    length: u32,
    flags: u32,
    debug_flags: u32,
    console_handle: HANDLE,
    console_flags: u32,
    standard_input: HANDLE,
    standard_output: HANDLE,
    standard_error: HANDLE,
    current_directory: CurDir,
    dll_path: UNICODE_STRING,
    image_path_name: UNICODE_STRING,
    command_line: UNICODE_STRING,
    environment: *mut c_void,
}

// The x86 PEB and RTL_USER_PROCESS_PARAMETERS prefixes (32-bit remote pointers).
#[repr(C)]
#[derive(Clone, Copy)]
struct Peb32 {
    reserved: [u32; 4],
    process_parameters: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Str32 {
    length: u16,
    maximum_length: u16,
    buffer: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Params32 {
    reserved: [u32; 9],
    current_directory: Str32,
    current_directory_handle: u32,
    dll_path: Str32,
    image_path_name: Str32,
    command_line: Str32,
    environment: u32,
}

fn read_value<T: Copy>(process: HANDLE, address: *const c_void) -> Option<T> {
    if address.is_null() {
        return None;
    }
    let mut v = MaybeUninit::<T>::uninit();
    let mut n = 0;
    // SAFETY: `v` has room for size_of::<T>() bytes; the read is checked for completeness before use.
    let ok = unsafe { ReadProcessMemory(process, address, v.as_mut_ptr().cast(), size_of::<T>(), &mut n) } != 0;
    // SAFETY: T is plain data (repr(C) integers/pointers) and every byte was written.
    (ok && n == size_of::<T>()).then(|| unsafe { v.assume_init() })
}

fn read_parameters(process: HANDLE) -> Option<RtlUserProcessParameters> {
    let mut bi = MaybeUninit::<PROCESS_BASIC_INFORMATION>::uninit();
    // SAFETY: the buffer is exactly one PROCESS_BASIC_INFORMATION.
    let st = unsafe {
        NtQueryInformationProcess(process, ProcessBasicInformation, bi.as_mut_ptr().cast(), size_of::<PROCESS_BASIC_INFORMATION>() as u32, null_mut())
    };
    if st != STATUS_SUCCESS as NTSTATUS {
        return None;
    }
    // SAFETY: the call succeeded and filled the struct.
    let bi = unsafe { bi.assume_init() };
    let peb = read_value::<Peb>(process, bi.PebBaseAddress.cast())?;
    read_value::<RtlUserProcessParameters>(process, peb.process_parameters.cast())
}

/// The 32-bit PEB address of a WOW64 process (0 for a native one).
fn wow64_peb(process: HANDLE) -> Option<usize> {
    let mut peb32 = 0usize;
    // SAFETY: the output is one ULONG_PTR of its exact size.
    let st = unsafe { NtQueryInformationProcess(process, ProcessWow64Information, (&mut peb32 as *mut usize).cast(), size_of::<usize>() as u32, null_mut()) };
    (st == STATUS_SUCCESS as NTSTATUS).then_some(peb32)
}

fn read_params32(process: HANDLE) -> Option<Params32> {
    let peb32 = wow64_peb(process)?;
    if peb32 == 0 {
        return None;
    }
    let peb = read_value::<Peb32>(process, peb32 as *const c_void)?;
    read_value::<Params32>(process, peb.process_parameters as usize as *const c_void)
}

fn read_environment(process: HANDLE, address: *const c_void) -> Option<Vec<u16>> {
    if address.is_null() {
        return None;
    }
    let mut mem = MaybeUninit::<MEMORY_BASIC_INFORMATION>::uninit();
    // SAFETY: `mem` is one MEMORY_BASIC_INFORMATION of the size passed.
    if unsafe { VirtualQueryEx(process, address, mem.as_mut_ptr(), size_of::<MEMORY_BASIC_INFORMATION>()) } == 0 {
        return None;
    }
    // SAFETY: VirtualQueryEx succeeded and filled it.
    let mem = unsafe { mem.assume_init() };
    let addr = address as usize;
    let available = mem.RegionSize.checked_sub(addr.checked_sub(mem.BaseAddress as usize)?)?;
    let max_units = available.min(MAX_PROCESS_ENVIRONMENT_BYTES) / 2;
    if max_units == 0 {
        return None;
    }
    let chunk_units = PROCESS_ENVIRONMENT_READ_CHUNK_BYTES / 2;
    let mut env: Vec<u16> = Vec::new();
    while env.len() < max_units {
        let units = (max_units - env.len()).min(chunk_units);
        let mut chunk = vec![0u16; units];
        let mut n = 0;
        let at = addr.checked_add(env.len() * 2)?;
        // SAFETY: `chunk` has room for `units * 2` bytes; `n` reports how many were written.
        if unsafe { ReadProcessMemory(process, at as *const c_void, chunk.as_mut_ptr().cast(), units * 2, &mut n) } == 0 {
            break;
        }
        chunk.truncate(n / 2);
        if chunk.is_empty() {
            break;
        }
        env.extend_from_slice(&chunk);
        if let Some(end) = env.windows(2).position(|w| w == [0, 0]) {
            env.truncate(end + 2);
            return Some(env);
        }
        if n < units * 2 {
            break;
        }
    }
    None
}

fn variable(env: &[u16], name: &str) -> Option<String> {
    for v in env.split(|&u| u == 0) {
        if v.is_empty() {
            break;
        }
        // Skip the first unit: per-drive variables start with '=' ("=C:=C:\x").
        let Some(sep) = v.iter().skip(1).position(|&u| u == u16::from(b'=')).map(|i| i + 1) else { continue };
        let Ok(n) = String::from_utf16(&v[..sep]) else { continue };
        if n.eq_ignore_ascii_case(name) {
            return String::from_utf16(&v[sep + 1..]).ok();
        }
    }
    None
}

/// How an environment was read: the native PEB or the 32-bit one of a WOW64 process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvRead {
    Native,
    Wow64,
}

/// `Ok((value or None when unset, how))`, or `Err` when the block could not be read.
pub fn env_var(pid: u32, name: &str) -> Result<(Option<String>, EnvRead), String> {
    let h =
        Handle::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ).ok_or_else(|| format!("OpenProcess: {}", std::io::Error::last_os_error()))?;
    if let Some(env) = read_parameters(h.0).and_then(|p| read_environment(h.0, p.environment)) {
        return Ok((variable(&env, name), EnvRead::Native));
    }
    if let Some(env) = read_params32(h.0).and_then(|p| read_environment(h.0, p.environment as usize as *const c_void)) {
        return Ok((variable(&env, name), EnvRead::Wow64));
    }
    Err("environment block not readable".into())
}

fn read_unicode(process: HANDLE, buf: usize, len: u16) -> Option<String> {
    if buf == 0 || len == 0 || !len.is_multiple_of(2) {
        return None;
    }
    let mut v = vec![0u16; usize::from(len / 2)];
    let mut n = 0;
    // SAFETY: `v` has room for `len` bytes; completeness is checked.
    let ok = unsafe { ReadProcessMemory(process, buf as *const c_void, v.as_mut_ptr().cast(), usize::from(len), &mut n) } != 0;
    (ok && n == usize::from(len)).then(|| String::from_utf16(&v).ok()).flatten()
}

/// A process's current folder (debugging: `procs --cwd`). WOW64 processes are read through their own
/// 32-bit layout, as Herdr does: the native PEB can report another folder for them.
pub fn cwd(pid: u32) -> Option<String> {
    let h = Handle::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ)?;
    if let Some(peb32) = wow64_peb(h.0) {
        if peb32 != 0 {
            let p = read_params32(h.0)?;
            return read_unicode(h.0, p.current_directory.buffer as usize, p.current_directory.length);
        }
    }
    let p = read_parameters(h.0)?;
    let d = p.current_directory.dos_path;
    read_unicode(h.0, d.Buffer as usize, d.Length)
}
