# Herdr Panels Plus

Herdr's own `main` window, with two additions. The **Agents** list in the left sidebar also shows
what your agents start behind the scenes: Claude Code sub-agents (the Agent tool), Codex and
Antigravity sub-agents, and one-shot CLI runs (`codex exec`, `claude -p`, `agy -p`,
`opencode run`), each as an italic row with a dashed connector under the agent that started it,
plus the model next to every agent. The **Files** and **Changes** panels on the right follow the
git repository the focused agent is really working in, not only the folder its terminal opened in,
with a small **Launch** / **Project** tab strip to switch between the two.

![Herdr Panels Plus](preview.png)

## What you see

Left to right, the same frame as Herdr's `main` layout:

- **Sidebar** (268px, `chrome` background, 44–480px, folds to a rail under 160px): brand bar
  (46px, `workspace-chrome`), then **Spaces** and **Agents** stacked with equal weight (each at
  least 90px), then the footer (69px, Settings / Add machine).
- **Work column**: tab bar (42px), then the terminal area (8px padding and gap, panes with 10px
  radius, 1px `border`, `accent` border when focused, 30px pane header), then the status bar (28px).
- **Right panel** (368px, 280–900px, hidden until you open Files or Changes): a stack of
  **Files** and **Changes**.

Agents list, per agent terminal (everything else is Herdr's shipped `agents` mod):

- The agent row (30px) shows the program icon (16px), the name, then the model in `dim` 11px text
  (`Sonnet 5.5`, `Opus 5.5`, `GPT-6.2 Astra`, `Gemini 3.8 Flash`, `DeepSeek V4.1 Flash Free`...),
  a fold chevron when it has children, the time since its last state change and its status mark.
  Agents on another machine also show the machine name (10px, `dim`).
- Children are 26px rows indented 39px with tree connectors (`input` color, 1.5px, rounded
  corner). A real `hc` child terminal has a solid connector, its own icon and a `foreground` name;
  clicking it focuses or peeks it.
- A virtual row (sub-agent or one-shot CLI) has a **dashed** last connector, the parent program's
  icon (14px; a one-shot CLI shows the CLI's own icon), an *italic* name in `muted` using the system
  UI font (the UI font has no italic), `· model` in `dim` (CLI rows keep the model for the hover
  box only, so the task text gets the width), and a spinner while running.
- The name of a Claude sub-agent is its Agent-tool `description` (else its type); a Codex
  sub-agent its agent path or nickname; a one-shot CLI `codex exec: <first line of the prompt>`
  (cut at 70 characters).
- The fold chip on a parent row: a chevron; folded, the number of hidden rows in the color of the
  most urgent one.

Files and Changes panels: when the focused terminal is a Claude Code or Codex agent whose project
differs from its opening folder, a 34px strip appears under the panel header with two 24px tabs
(12px text, 6px radius): **Launch** + the opening folder's name, and **Project** + the repo's name
(`selected` background on the active one, `hover` on the other; tooltip: the full path). With one
folder there is no strip and the panel looks exactly like Herdr's own.

## How it behaves

- Agent statuses are Herdr's: working (spinner, `working`), blocked ("Needs you" pill, or `!` in
  compact spots, `blocked`), done (filled dot), idle (ring). A virtual row is either running
  (spinner) or **stale**: an unfinished sub-agent whose transcript has not moved for 60 minutes
  shows a still dot in `blocked` instead of disappearing, so you can notice and stop it.
- A sub-agent row disappears as soon as it finishes (Claude: `finished` in its meta file or a
  final `<task-notification>` status in the parent transcript; Codex: the last
  `task_complete`/`turn_aborted` in its rollout; Antigravity: a plain reply after its last
  `send_message`). `hc` children stay until their terminal closes.
- Clicking a virtual row does nothing. Hovering shows name, type, model, start time and duration,
  status, and for CLI rows the pid, task and effort.
- Clicking an agent's icon folds or unfolds its children; the fold chip does the same on nested
  rows. Sort (priority / grouped by space), pins and every other click are the shipped mod's.
- Local agents are re-read every 4 s. On macOS each round runs one `ps`, and Claude session folders
  are also watched with `watchFolder` so new sub-agents show up at once. On Linux and Windows with
  WSL, `agents-plus` runs its Linux shell script locally every ~4 s (polling only, no folder watch).
  On native Windows, `agents-plus` runs `herdrplus-probe round` locally every ~4 s (the same tagged
  format as the Linux script); without a usable helper (missing, blocked by security software, wrong
  version, or failing), it falls back to watching Claude session folders with `watchFolder` (30 s
  polling fallback) and PowerShell for known pids, and retries the helper after 10 minutes. Each
  other machine gets its own loop: one `ssh` round every 6 s. A round that hangs is abandoned after
  20 s (remote exec timeout 15 s) and noted in the mod's `localStorage` as `stall` / `stall.<machine>`.
- Project detection (both panels share it, every 2.5 s, one detector across all copies): the
  project is the git root of the newest file the agent (or its sub-agents) edited **outside** the
  folder the terminal opened in, else the first `--add-dir` repo on its command line. Edits inside
  the opening folder never change it, and it is sticky: only an edit in another outside repo moves
  it. Default tab is Project; your Launch/Project pick is kept per terminal and both panels always
  show the same folder (`setShared` keys `plus.projects`, `plus.picks`).

## Built from

- `layouts/main-plus.json`: Herdr's `main` layout cloned with `layout.clone`; only three blocks
  change: `agents` → `{ "mod": "agents-plus" }`, `files` → `files-plus`, `changes` →
  `changes-plus`. Everything else (node ids, sizes, `titlebar: none`, traffic lights at
  `[12, 16]`) is `main`'s. Shipped mods used as-is: `workspace-chrome`, `spaces`, `tabs`, `pane`,
  `workspace-status` (and `workspace-chrome`'s `chevron-*`, `pin*`, `spinner.svg`, the app's
  `icons/*.svg`).
- `mods/agents-plus/main.js`, `mods/agents-plus/platform.js`, and `mods/agents-plus/helper.js`:
  `main.js` is a `mod.clone` of `agents`; `platform.js` holds platform detection, `LINUX_SCRIPT`,
  the shared `parseRound` parser, and the native Windows PowerShell fallback scripts; `helper.js`
  (kept byte-identical in all three mods) locates and runs `herdrplus-probe-{x64,arm64}.exe` from
  `mods/*/bin/` after a `version` handshake and disables it for 10 minutes on failure. Added: a
  background poll in `init()` (skipped when `checking()`), virtual items per terminal, `virtRow()`
  for the dashed rows, model text on agent rows. Host API: `terminals`, `agents`, `exec`,
  `hc(["get", addr])`, `home`, `appHome`, `readTextFile`, `watchFolder`, `knownAgents`, `machines`,
  `settings`, `localStorage`.
  Data it reads (read-only):
  - Claude Code: `~/.claude/sessions/<pid>.json` (session id for the terminal's process or its
    shell's child), `~/.claude/projects/<slug>/<session>/subagents/agent-*.meta.json`
    (`description`, `agentType`, `model`, `finished`, `spawnDepth`), the tail of the session and
    sub-agent `.jsonl` transcripts (models, `<task-notification>` statuses). `CLAUDE_CONFIG_DIR` is
    honoured on Linux, WSL, native Windows, and remote machines (macOS local uses `~/.claude`).
  - Codex: `lsof` (macOS), `/proc/<pid>/fd` (Linux, WSL, remote), or `herdrplus-probe`
    (`FileProcessIdsUsingFileInformation` on native Windows) on running `codex` processes to find
    open `rollout-*.jsonl` files, `sqlite3 -readonly ~/.codex/state_5.sqlite` (`python3`'s
    `sqlite3` fallback on Linux/WSL/remote; bundled read-only SQLite in `herdrplus-probe` on native
    Windows) for `threads` and `thread_spawn_edges`, the rollout tails, and `~/.codex/config.toml`
    (default model). `CODEX_HOME` is honoured on Linux, WSL, native Windows (with the helper), and
    remote machines (macOS local uses `~/.codex`). Off on native Windows without the helper.
  - Antigravity: `lsof` (macOS), `/proc/<pid>/fd` (Linux, WSL, remote), or `herdrplus-probe`
    (native Windows) on `agy` processes, `~/.gemini/antigravity-cli/brain/<id>/.system_generated/`
    (`subagents/*.json`, `logs/transcript.jsonl`), `~/.gemini/antigravity-cli/settings.json`. Off on
    native Windows without the helper.
  - One-shot CLIs: `ps` (POSIX) or `herdrplus-probe` (native Windows) under each agent terminal's
    process; launch wrappers (`caffeinate`, `nohup`, `env`, `nice`, `timeout`, `time`, `stdbuf`,
    `setsid`...) and a `node`/`bun`/`deno` interpreter are skipped. A CLI whose shell exited
    (re-parented to pid 1, or whose parent pid was reused on Windows) is placed by `HC_TERMINAL_ID`
    read with `ps -E` (macOS), `/proc/<pid>/environ` (Linux, WSL, remote), or `herdrplus-probe`
    reading same-user process PEBs (native Windows). Off on native Windows without the helper.
  - Linux local, WSL, and other machines (`hc machine ls`, addresses like `<machine>/<terminal>`):
    one `exec("sh", ["-c", LINUX_SCRIPT, ...])` per round (with `{ on: machine }` for remote
    machines), which runs `ps` (procps), GNU `stat`, `tail`, `perl`, `grep`, `sed`, `readlink` on
    `/proc`, and `sqlite3` (or `python3`'s `sqlite3`).
- `mods/files-plus/` and `mods/changes-plus/`: `mod.clone`s of `files` and `changes`. Each
  `main.js` splits `location()` into `baseLocation()` (the shipped one) and a wrapper that swaps
  in the chosen folder, adds `tabBar()` under the header and starts `startDetector(cx, mod)` in
  `init()` (not during `checking()`). `files-plus` points its icon paths at `mods/files-plus/`.
  - `logic.js`: pure rules (`addDirs`, `background`, `candidates`, `advance`, `project`, `chosen`,
    plus cross-platform path helpers and `hostKind`), no host calls.
  - `project.js`: the tab strip and the detector. On macOS, Linux and WSL it runs `sh` (session
    lookup via `ps` and `~/.claude/sessions`, `git rev-parse --show-toplevel`), one `perl -e` using
    `JSON::PP` that reads only the new bytes of each transcript (first read: the last 16 MB of a
    session, 2 MB of a sub-agent) and prints Edit/Write/MultiEdit/NotebookEdit paths and Codex
    `apply_patch` files, and for local Codex `ps`, `lsof` (macOS) or `/proc` (Linux/WSL), and
    `sqlite3` (or `python3` on Linux/WSL). On native Windows, `herdrplus-probe` performs the same
    work via its `session`, `edits`, `roots` (walking `.git` without starting `git.exe`) and
    `codex-threads` subcommands; without the helper, project-follow stays off and the panels show
    the launch folder. Remote Claude terminals are handled over `exec(..., {on})`; remote Codex is
    not.
  - `fsops.js` and `actions.js` (in `files-plus`): per-platform menu items and commands (`sh` on
    POSIX; `powershell` plus `herdrplus-probe` `reveal` and `trash` on native Windows;
    `dbus-send`/`xdg-open` and `gio`/`trash-put` on Linux; `wslpath` + `powershell.exe` on WSL).
  - `logic.js`, `project.js`, and `helper.js` are kept byte-identical across the mod folders that
    use them: a mod cannot import from another mod's folder.
- `helper/` (`herdrplus-probe`, native Windows helper): a Cargo workspace (`crates/core`,
  `crates/probe`, `crates/fakecli`, pinned Rust toolchain in `helper/rust-toolchain.toml`, protocol
  contract in `helper/PROTOCOL.md`). Process snapshot, command-line, creation-time, PEB and
  environment readers in `helper/crates/probe/src/win/process.rs` are adapted from Herdr's
  `src/platform/windows.rs` (Apache-2.0; see `NOTICE.md`). Built, tested and published by
  `.github/workflows/helper.yml`:
  - `core` (Ubuntu, macOS): `cargo fmt --all --check`, `cargo clippy --locked --workspace --all-targets -- -D warnings`, `cargo test --locked -p herdrplus-core`, and the pure Delete and gate verdict tests.
  - `differential` (Ubuntu): builds `herdrplus-probe` with its Linux test host and compares its
    output against `LINUX_SCRIPT` on one fixture home (`node helper/tests/differential.mjs`).
  - `windows` (`windows-latest` x64, `windows-11-arm` arm64): builds release binaries reproducibly
    (`+crt-static`, `/Brepro`, `--remap-path-prefix`), runs `cargo clippy --all-targets -D warnings`
    on the Windows code, `herdrplus-core` tests, `windows`
    integration tests (`fakecli`, including 32-bit WOW64 and x64-under-arm64 emulation), the
    `trash` gate (with Windows' delete confirmation setting off and on), `bench`, an informational
    real Codex CLI check, and `node --test "tests/**/*.test.mjs"`. Produces both Delete-on
    (`--features trash`) and Delete-off builds.
  - `gate`: fails the run when the `trash` gate or `bench` failed on either runner (the verdict is in
    the job summary); `publish` still ships the Delete-off build then.
  - `publish` (`workflow_dispatch` on non-`main` branches): picks the Delete-on build only when the
    `trash` gate passed on both x64 and arm64 runners, writes `SHA256SUMS`, copies binaries and
    `SHA256SUMS` into `mods/{agents-plus,files-plus,changes-plus}/bin/`, attaches GitHub build
    provenance attestations (`actions/attest-build-provenance@v2`), and commits to the branch.
  - `verify` (`.github/scripts/verify-bins.sh`): fails when either executable or `SHA256SUMS` is
    missing from any `mods/*/bin/`, then checks `sha256sum -c SHA256SUMS`, confirms all three copies
    match, and verifies attestations with `gh attestation verify`.
- No network: no `fetch`, no URLs. The only traffic is Herdr's own `exec(..., { on })` to machines
  you added, which runs over your existing ssh connection to them.

## Platforms and limits

- **macOS**: unchanged. Uses BSD `stat -f`, `ps -E`, `lsof`, `pgrep`, `/bin/sh`, and folder watches
  (Codex binaries under `/Applications/` are ignored). Local paths stay `~/.claude` and `~/.codex`.
  File menu offers **Reveal in Finder** (`open -R`) and **Delete…** (Move to Trash via
  `/usr/bin/trash`, else Finder via `osascript`).
- **Linux desktop**: full support. `agents-plus` runs `LINUX_SCRIPT` locally every ~4 s (polling
  only, no folder watch); needs `ps` (procps), GNU `stat` (`stat -c`), `perl`, and `sqlite3` or
  `python3` for Codex sub-agents. Project-follow needs `perl` with `JSON::PP` (and `sqlite3` or
  `python3` for local Codex). `agents-plus` honours `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. File menu
  offers **Show in File Manager** (D-Bus `org.freedesktop.FileManager1.ShowItems` via `dbus-send`,
  else `xdg-open` on the parent folder; hidden if neither is installed) and **Delete…** via
  `gio trash`, else `trash-put` (hidden if neither is installed). Status: the `agents-plus` Linux
  script ran against real data on a Linux server; the `files-plus` Linux scripts have not run on
  Linux yet.
- **Windows with WSL** (selected in Herdr Settings → Machines): treated as Linux inside the distro
  for `agents-plus`, project-follow, file listing, and file operations (including `gio trash` /
  `trash-put` for **Delete…**). **Reveal in Explorer** translates paths with `wslpath -w` and opens
  Explorer via `powershell.exe` (hidden if either is missing). `agents-plus` honours
  `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. Status: untested on real WSL.
- **Native Windows** (no WSL): full parity when the shipped Rust helper `herdrplus-probe` runs
  (`mods/*/bin/herdrplus-probe-{x64,arm64}.exe`, contract in `helper/PROTOCOL.md`).
  - With the helper: Claude Code, Codex and Antigravity sub-agents, one-shot and orphan CLI rows,
    project-follow (`Launch` / `Project` tabs), **Reveal in Explorer** (`SHOpenFolderAndSelectItems`,
    falling back to `explorer.exe /select,`), and **Delete…** (**Move to Recycle Bin**).
    `agents-plus` honours `CLAUDE_CONFIG_DIR` and `CODEX_HOME`.
  - Delete behaviour: the mod asks its own confirmation first ("Move … to the Recycle Bin?"), then
    `herdrplus-probe trash` calls `IFileOperation::DeleteItem`. The item goes to the Recycle Bin;
    when Windows cannot recycle it (too big for the bin, bin off for the volume or by policy, or a
    drive without a bin), Windows' own permanent-delete confirmation asks and the user's answer
    decides; if Windows would delete permanently without asking (bin off and Windows' "Display
    delete confirmation dialog" setting off), the helper refuses (exit 2) and leaves the item in
    place. Delete is enabled in the menu only when the helper's `version` flags include `trash`.
  - Fallback without the helper (missing, blocked by security software, wrong protocol version, or
    failing): the mods fall back to Windows PowerShell (`powershell`) and retry the helper after 10
    minutes. PowerShell keeps the main agent list, Claude Code sub-agents with model and
    `<task-notification>` notes (honours `CLAUDE_CONFIG_DIR`), Files listing, Changes panel (needs
    `git`), Copy path / Copy relative path, Send to agent, New file/folder, Rename, and **Reveal in
    Explorer**; Codex and Antigravity sub-agents, one-shot and orphan CLI rows, project-follow, and
    Delete are off.
  - Binaries: unsigned for now (some security software may block them, triggering the fallback),
    built reproducibly with `SHA256SUMS` and a GitHub build provenance attestation
    (`gh attestation verify`).
  - Status: tested on GitHub's Windows runners (`windows-latest` x64 and `windows-11-arm` arm64),
    including the Recycle Bin cases (normal file/folder, too big for `MaxCapacity`, `NukeOnDelete=1`,
    `NoRecycleFiles=1`, `\\localhost\C$` share, locked file, a locked file on the share answered Yes,
    and Yes-answered throwaway files; a Yes to "move to the Recycle Bin?" never counts as consent) run
    with Windows' delete confirmation setting both off and on; not tried by hand on a Windows 11
    desktop (for example, whether Windows' dialog comes to the front over Herdr).
- **Remote machines**: expected to be Linux (GNU `stat -c`, `/proc`). `agents-plus` honours
  `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. File menu offers file actions only (no Reveal or Delete). A
  macOS remote is untested and will at least miss sub-agents.

## Watch out

- **Programs:** on macOS the mods run `ps`, `pgrep`, `lsof`, `stat`, `tail`, `perl`, `sqlite3`,
  `git`, `sh`/`/bin/sh`, `open` and `hc`; on Linux/WSL they run `sh`, `ps`, `stat`, `tail`, `perl`
  (`JSON::PP`), `sqlite3` or `python3`, `git`, `hc`, plus `dbus-send`/`xdg-open` and
  `gio`/`trash-put` (or `wslpath` and `powershell.exe` on WSL); on native Windows they run
  `herdrplus-probe` (shipped in `mods/*/bin/`), `powershell`, `git` and `hc`. `herdrplus-probe`
  reads the process list, command lines, other same-user processes' environment (`HC_TERMINAL_ID`),
  which processes hold Codex/Antigravity files open, Codex's SQLite DB, and Claude/Codex
  transcripts; it is read-only except `trash` (and `reveal` opens Explorer), makes no network
  requests, and is currently unsigned. On other machines the mods run `sh` with the Linux tools
  listed above.
- **Files outside their folders:** they read `~/.claude` (or `CLAUDE_CONFIG_DIR` in `agents-plus`
  on Linux, WSL, native Windows, and remote machines, and in project-follow on native Windows with
  the helper), `~/.codex` (or `CODEX_HOME` in `agents-plus`
  on Linux, WSL, native Windows with the helper, and remote machines) and `~/.gemini/antigravity-cli`
  (never write). They write nothing outside Herdr's own mod state.
- These read undocumented, internal files of Claude Code, Codex and Antigravity. They were built
  against Claude Code 2.1.x, a Codex with `state_5.sqlite`, and the current Antigravity CLI; a
  format change in any of them silently hides rows (nothing breaks).
- Claude sub-agents that ran with transcript saving off (for example a Claude started from inside
  another Claude session, which inherits `CLAUDE_CODE_CHILD_SESSION`) leave no files: no rows.
- A sub-agent that sends a report and then keeps waiting on background work can be counted as
  finished, because its report arrives as a completed `<task-notification>`.
- Antigravity's own `state` field stays ALIVE; "finished" is inferred from its transcript.
- Codex on another machine, Codex/Antigravity sub-agents on another machine and orphaned CLIs on
  another machine have code paths but were not tried live. Sub-agents of sub-agents are not shown
  for Claude (`spawnDepth` 1 only). An `/add-dir` typed inside a running Claude session is not
  seen (only the `--add-dir` flag).
- Project detection runs for Claude Code and local Codex terminals only; on native Windows it runs
  through `herdrplus-probe` and turns off (panels show the launch folder) when the helper is
  unavailable.
- On native Windows, querying open-file holders per rollout has a per-file cost, so
  `herdrplus-probe` only checks rollouts created or written since the earliest running Codex
  process started (minus 2 s) plus the 16 newest; an old Codex conversation resumed on Windows may
  be missed unless its rollout is among the 16 newest (see `helper/PROTOCOL.md`).
- Mod clones must keep `mods/<name>/` asset paths pointing at their own folder; a rename must
  update the `svg("mods/files-plus/...")` paths and the `openOverlay({ mod: "agents-plus" })`
  sort menu.

## Done when

- `node --test tests/` passes (unit tests with stand-ins for Herdr and external programs). For
  Linux file operations and `project.js` shell helpers, `tests/files-plus/linux-smoke.mjs` is a
  manual smoke script (`node tests/files-plus/linux-smoke.mjs | ssh <host> sh -s`).
- Rust helper tests pass: `cargo test --locked -p herdrplus-core` (in `helper/`), the Linux
  differential test (`node helper/tests/differential.mjs` against a Linux-host build of
  `herdrplus-probe`), and the Windows runner tests in `.github/workflows/helper.yml` (`windows.rs`
  tests 1–6 and 8 with `fakecli`, the `trash.rs` gate with delete confirmation off and on,
  and `bench.rs`, on both `windows-latest` x64 and `windows-11-arm` arm64).
- `herdr-app check` passes for `mods/agents-plus`, `mods/files-plus` and `mods/changes-plus`.
- After `layout.switch {"name":"main-plus"}` the window looks like Herdr's `main`.
- A Claude Code agent (`claude --model sonnet`) told to launch two parallel general-purpose
  sub-agents shows two italic, dashed rows named after their descriptions with `· Sonnet ...`
  under its row within a few seconds, and they disappear when the sub-agents finish.
- `codex exec "say hi"` run from a shell inside an agent's terminal tree shows a
  `codex exec: say hi` row with the Codex icon while it runs.
- An agent opened in folder A that edits a file in git repo B shows the Launch / Project strip in
  Files and Changes; Project lists B, Launch lists A, and both panels switch together.
