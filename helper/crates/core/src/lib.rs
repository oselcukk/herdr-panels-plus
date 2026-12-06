//! Platform-free part of `herdrplus-probe`: the line protocol, `u:` argument decoding, path canonical
//! form, the transcript/notes/model scanners (ports of the perl in `LINUX_SCRIPT`), `edits`
//! (`EXTRACT_PL`), `roots` (`ROOT_SCRIPT`), `session` (`SESSION_SCRIPT`) and the `round` logic over a
//! [`round::Host`] that the binary implements per OS. See `helper/PROTOCOL.md`.
#![forbid(unsafe_code)]

pub mod argenc;
#[cfg(feature = "sqlite")]
pub mod codexdb;
pub mod edits;
pub mod out;
pub mod paths;
pub mod proc;
pub mod roots;
pub mod round;
pub mod scan;
pub mod session;

/// Protocol version printed as the second field of the `V` line.
pub const PROTOCOL: u32 = 1;
/// The helper's semver (the workspace version).
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
