# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.0] - 2026-12-06

### Added

- Linux desktop support across `agents-plus`, `files-plus`, and `changes-plus`:
  - `agents-plus` polls locally every ~4 s with the shared Linux script (no folder watch); needs
    `ps` (procps), GNU `stat`, `perl`, and `sqlite3` or `python3` for Codex sub-agents.
  - `files-plus` / `changes-plus` project-follow uses `/proc` instead of `lsof`, falls back to
    `python3` when `sqlite3` is absent, and needs `perl` with `JSON::PP`.
  - `files-plus` right-click menu adds **Show in File Manager** (D-Bus `FileManager1` via
    `dbus-send`, else `xdg-open` on the parent folder) and **Delete…** via `gio trash` or
    `trash-put` (hidden if neither is installed).
  - The `agents-plus` Linux script ran against real data on a Linux server; the `files-plus` Linux
    scripts have not run on Linux yet.
- Windows with WSL support (when selected in Herdr Settings → Machines): treated as Linux inside
  the distro, with **Reveal in Explorer** via `wslpath` and `powershell.exe`. Untested on real WSL.
- Native Windows support (no WSL) with full parity via the new Rust helper `herdrplus-probe`
  (`helper/` Cargo workspace, protocol in `helper/PROTOCOL.md`, unsigned reproducible x64 and arm64
  binaries in `mods/*/bin/` with `SHA256SUMS` and GitHub build provenance attestations):
  - Claude Code, Codex and Antigravity sub-agents, one-shot and orphan CLI rows, project-follow,
    **Reveal in Explorer** (`SHOpenFolderAndSelectItems`, falling back to `explorer.exe /select,`),
    and **Delete…** (**Move to Recycle Bin**).
  - Delete on Windows shows the mod's confirmation first, then sends the item to the Recycle Bin;
    when Windows cannot recycle it, Windows' own permanent-delete confirmation decides; if Windows
    would delete permanently without asking (Recycle Bin off and Windows' "Display delete
    confirmation dialog" setting off), the helper refuses (exit 2) and leaves the file in place.
  - PowerShell fallback when the helper is missing, blocked by security software, wrong version, or
    failing (retried after 10 minutes): main agent list, Claude Code sub-agents with model and
    notes, Files listing, Changes panel (needs `git`), Copy path, Send to agent, New file/folder,
    Rename, and **Reveal in Explorer**; Codex/Antigravity sub-agents, CLI rows, project-follow, and
    Delete stay off.
  - Tested on GitHub's Windows runners (`windows-latest` x64 and `windows-11-arm` arm64), including
    the Recycle Bin gate cases (recycled, kept, or deleted only after a Yes to Windows' question
    about deleting it for good) with Windows' delete confirmation setting both off and on; not tried by
    hand on a Windows 11 desktop.
- `agents-plus` honours `CLAUDE_CONFIG_DIR` and `CODEX_HOME` on Linux, WSL, native Windows (with
  the helper; PowerShell fallback honours `CLAUDE_CONFIG_DIR` only), and remote machines (macOS
  local still uses `~/.claude` and `~/.codex`).
- Test suites and CI workflow (`.github/workflows/helper.yml`): JS unit tests (`node --test tests/`),
  Rust core tests (`cargo test --locked -p herdrplus-core`), Linux differential test
  (`helper/tests/differential.mjs`), Windows runner integration, trash gate, and benchmark
  tests (`helper/crates/probe/tests/{windows,trash,bench}.rs`), reproducible binary publishing with
  `SHA256SUMS` and `gh attestation verify`, plus a manual Linux smoke script
  (`tests/files-plus/linux-smoke.mjs`).

### Changed

- `files-plus` right-click menu adapts its reveal label and Delete availability per platform
  (**Reveal in Finder** on macOS, **Show in File Manager** on Linux, **Reveal in Explorer** on
  Windows/WSL; **Move to Recycle Bin** on native Windows when `herdrplus-probe` reports `trash`;
  Delete hidden when no safe trash tool is available, on native Windows without the helper, and on
  remote machines).
- Extracted platform detection, `LINUX_SCRIPT`, `parseRound`, and native Windows PowerShell scripts
  into `mods/agents-plus/platform.js`, per-platform file menu/command builders into
  `mods/files-plus/fsops.js`, and native Windows helper discovery/handshake/retry logic into
  `helper.js` (byte-identical across all three mods).

### Fixed

- Codex sub-agents of agents on remote machines now appear (the remote parser previously read the
  wrong tab field for `Q` lines, leaving the thread list empty).

## [0.1.0] - 2026-12-01

First release.

### Added

- `main-plus` layout: Herdr's own `main` window with the three panels below.
- **agents-plus**: the Agents list shows Claude Code, Codex and Antigravity sub-agents as nested
  rows under the agent that started them, with each agent's model.
  - One-shot CLI runs (`codex exec`, `claude -p`, `agy -p`, `opencode run`) appear as rows with
    their CLI's icon, also behind launch wrappers such as `caffeinate`, `env` or `timeout`.
  - Agents on remote machines (`hc --on`) are listed with the machine name.
  - Lanes started by Pheidias's heighliner show their CLI's icon and a `one-shot` or `long` badge;
    remote child rows show the machine and the elapsed time.
- **files-plus / changes-plus**: the Files and Changes panels follow the git repo the focused agent
  is editing, with a **Launch** / **Project** switch when it differs from where the agent opened.
- **files-plus right-click menu**: send a file to the focused agent, copy path, reveal in Finder,
  new file or folder, rename, and delete to the Trash (always asks).
