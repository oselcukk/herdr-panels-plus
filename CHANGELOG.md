# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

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
- Partial native Windows support (no WSL) via Windows PowerShell: main agent list, Claude Code
  sub-agents with model and notes, Files listing, Changes panel (needs `git`), Copy path, Send to
  agent, New file/folder, Rename, and **Reveal in Explorer**. Codex and Antigravity sub-agents,
  one-shot and orphan CLI rows, project-follow (panels show the launch folder), and Delete (hidden
  because Windows can turn a Recycle Bin move into a permanent delete when the bin is off or full)
  are off. Untested on real Windows (exercised only under PowerShell 7 on macOS with stand-ins).
- `agents-plus` honours `CLAUDE_CONFIG_DIR` and `CODEX_HOME` on Linux, WSL, and remote machines,
  and `CLAUDE_CONFIG_DIR` on native Windows (macOS local still uses `~/.claude` and `~/.codex`).
- Unit test suite (`node --test tests/`, using stand-ins for Herdr and external programs) and a
  manual Linux smoke script (`tests/files-plus/linux-smoke.mjs`).

### Changed

- `files-plus` right-click menu adapts its reveal label and Delete availability per platform
  (**Reveal in Finder** on macOS, **Show in File Manager** on Linux, **Reveal in Explorer** on
  Windows/WSL; Delete hidden when no safe trash tool is available, on native Windows, and on remote
  machines).
- Extracted platform detection, `LINUX_SCRIPT`, `parseRound`, and native Windows PowerShell scripts
  into `mods/agents-plus/platform.js`, and per-platform file menu/command builders into
  `mods/files-plus/fsops.js`.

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
