# herdr-panels-plus

A layout for the [Herdr](https://herdr.dev) desktop app: Herdr's own `main` window plus

- **agents-plus**: the Agents list also shows Claude Code, Codex and Antigravity sub-agents and
  one-shot CLI runs (`codex exec`, `claude -p`, `agy -p`, `opencode run`) as rows under the agent
  that started them, and each agent's model;
- **files-plus right-click menu**: send a file to the focused agent (typed into its prompt, no Enter; `@path` for Claude Code), copy path, reveal in Finder / File Manager / Explorer, new file/folder, rename, and delete to the Trash / Recycle Bin (always asks; macOS, Linux/WSL when `gio` or `trash-put` is installed, and native Windows when the helper runs).
- **files-plus / changes-plus**: the Files and Changes panels follow the git repo the focused agent
  is editing, with a **Launch** / **Project** switch when that differs from where it opened.

![preview](preview.png)

See [RECIPE.md](RECIPE.md) for exactly what it shows, how it works and its limits.

## Install

Ask your agent in Herdr: `add herdr.dev/layouts/oselcukk/herdr-panels-plus` (or give it this repo's URL).

By hand: copy `layouts/main-plus.json` into `~/.config/herdr-app/layouts/` and the three folders
in `mods/` into `~/.config/herdr-app/mods/` (rename them if those names are taken), then:

```sh
herdr-app check ~/.config/herdr-app/mods/agents-plus
herdr-app check ~/.config/herdr-app/mods/files-plus
herdr-app check ~/.config/herdr-app/mods/changes-plus
herdr-app do layout.switch '{"name":"main-plus"}'
```

## Undo

`herdr-app do layout.switch '{"name":"main"}'` (or `ctrl-shift-l`) goes back to Herdr's own
layout. Delete `layouts/main-plus.json` and the three `mods/*-plus` folders to remove it. Herdr's
shipped layouts and mods are not touched.

## Platforms

- **macOS**: full support (unchanged).
- **Linux desktop**: full support. `agents-plus` polls locally every ~4 s (no folder watch) using the
  same Linux script it runs on remote machines; needs `ps` (procps), GNU `stat`, `perl` (`JSON::PP`
  for project-follow), and `sqlite3` or `python3` for Codex sub-agents. `files-plus` uses D-Bus
  `FileManager1` (`dbus-send`) or `xdg-open` for **Show in File Manager**, and `gio trash` or
  `trash-put` for **Delete…** (hidden if neither is installed). The `agents-plus` Linux script ran
  against real data on a Linux server; the `files-plus` Linux scripts have not run on Linux yet.
- **Windows with WSL** (selected in Herdr Settings → Machines): treated as Linux inside the distro.
  **Reveal in Explorer** translates paths with `wslpath` and opens Explorer via `powershell.exe`.
  Untested on real WSL.
- **Native Windows** (no WSL): full parity when the shipped Rust helper `herdrplus-probe` runs
  (`mods/*/bin/herdrplus-probe-{x64,arm64}.exe`, protocol in [`helper/PROTOCOL.md`](helper/PROTOCOL.md)):
  Claude Code, Codex and Antigravity sub-agents, one-shot and orphan CLI rows, project-follow,
  **Reveal in Explorer**, and **Delete…** (**Move to Recycle Bin**). Delete shows the mod's
  confirmation first, then sends the item to the Recycle Bin; when Windows cannot recycle it (too
  big, bin off, or a drive without one), Windows' own permanent-delete confirmation asks and
  decides; if Windows would delete permanently without asking (bin off and Windows' "Display delete
  confirmation dialog" setting off), the helper refuses and leaves the item in place. Without the
  helper (missing, blocked by security software, or wrong version), the mods fall back to Windows
  PowerShell with a reduced feature set (main agent list, Claude Code sub-agents, Files, Changes,
  Copy path, Send to agent, New file/folder, Rename, and **Reveal in Explorer**; Codex/Antigravity
  sub-agents, CLI rows, project-follow, and Delete off) and retry the helper after 10 minutes.
  Tested on GitHub's Windows runners (`windows-latest` x64 and `windows-11-arm` arm64), including
  the Recycle Bin gate cases (each must end recycled, kept, or deleted only after a Yes to Windows'
  question about deleting it for good) with Windows' delete confirmation setting both off and on; not tried by hand
  on a Windows 11 desktop (for example, whether Windows' dialog comes to the front over Herdr).
- **Remote machines**: expected to be Linux.

`agents-plus` honours `CLAUDE_CONFIG_DIR` and `CODEX_HOME` on Linux, WSL, native Windows (with the
helper; PowerShell fallback honours `CLAUDE_CONFIG_DIR` only), and remote machines (macOS local
still uses `~/.claude` and `~/.codex`).

## Privacy and permissions

The mods run local programs and read, never write, `~/.claude` (or `CLAUDE_CONFIG_DIR`), `~/.codex`
(or `CODEX_HOME`) and `~/.gemini/antigravity-cli` to find sub-agents and edited files:

- **macOS**: `ps`, `pgrep`, `lsof`, `stat`, `tail`, `perl`, `sqlite3`, `git`, `sh`, `open`, `hc`.
- **Linux / WSL**: `sh`, `ps`, `stat`, `tail`, `perl`, `sqlite3` or `python3`, `git`, `hc`, plus
  `dbus-send`/`xdg-open` and `gio`/`trash-put` on Linux, or `wslpath` and `powershell.exe` on WSL.
- **Native Windows**: `herdrplus-probe` (shipped in `mods/*/bin/`), `powershell`, `git`, `hc`.
  `herdrplus-probe` reads the process list, command lines, other same-user processes' environment
  (`HC_TERMINAL_ID`), which processes hold Codex and Antigravity files open, Codex's SQLite DB
  (`state_5.sqlite`), and Claude/Codex transcripts. It is read-only except `trash` (and `reveal`
  opens Explorer), and makes no network requests. The binaries are unsigned for now (some security
  software may block them; the mods then fall back to PowerShell). They are built reproducibly in
  CI with `SHA256SUMS` and a GitHub build provenance attestation (`gh attestation verify`).

For agents on machines you added to Herdr they run one `sh` script there over Herdr's existing ssh
connection. Everything is read and shown locally; nothing is sent anywhere, and the mods make no
network requests of their own.

## License

Derived from Herdr's shipped mods and layout, and from Herdr's Windows process-inspection code for
`herdrplus-probe` (Apache-2.0). See [NOTICE.md](NOTICE.md) and [`LICENSES/`](LICENSES/).
