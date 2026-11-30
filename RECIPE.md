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
- Local agents are re-read every 4 s (one `ps` per round; Claude session folders are also watched
  with `watchFolder`, so new sub-agents show up at once). Each other machine gets its own loop:
  one `ssh` round every 6 s. A round that hangs is abandoned after 20 s (remote exec timeout 15 s)
  and noted in the mod's `localStorage` as `stall` / `stall.<machine>`.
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
- `mods/agents-plus/main.js`: a `mod.clone` of `agents`. Added: a background poll in `init()`
  (skipped when `checking()`), virtual items per terminal, `virtRow()` for the dashed rows, model
  text on agent rows. Host API: `terminals`, `agents`, `exec`, `hc(["get", addr])`, `home`,
  `readTextFile`, `watchFolder`, `knownAgents`, `machines`, `localStorage`.
  Data it reads (read-only):
  - Claude Code: `~/.claude/sessions/<pid>.json` (session id for the terminal's process or its
    shell's child), `~/.claude/projects/<slug>/<session>/subagents/agent-*.meta.json`
    (`description`, `agentType`, `model`, `finished`, `spawnDepth`), the tail of the session and
    sub-agent `.jsonl` transcripts (models, `<task-notification>` statuses).
  - Codex: `lsof` on running `codex` processes to find open `rollout-*.jsonl` files,
    `sqlite3 -readonly ~/.codex/state_5.sqlite` (`threads`, `thread_spawn_edges`), the rollout
    tails, `~/.codex/config.toml` (default model). Terminal ↔ thread: the thread named like the
    terminal title, else the only Codex terminal in that folder.
  - Antigravity: `lsof` on `agy` processes, `~/.gemini/antigravity-cli/brain/<id>/.system_generated/`
    (`subagents/*.json`, `logs/transcript.jsonl`), `~/.gemini/antigravity-cli/settings.json`.
  - One-shot CLIs: `ps -axo pid=,ppid=,etime=,args=` under each agent terminal's process; launch
    wrappers (`caffeinate`, `nohup`, `env`, `nice`, `timeout`, `time`, `stdbuf`, `setsid`...) and
    a `node`/`bun`/`deno` interpreter are skipped. A CLI whose shell exited (re-parented to pid 1)
    is placed by `HC_TERMINAL_ID` read with `ps -E`.
  - Other machines (`hc machine ls`, addresses like `<machine>/<terminal>`): one
    `exec("sh", ["-c", REMOTE_SCRIPT, ...], { on: machine })` per round, which runs `ps`, `stat`,
    `tail`, `perl`, `grep`, `sed`, `readlink` on `/proc`, and `sqlite3` (or `python3`'s sqlite3)
    there.
- `mods/files-plus/` and `mods/changes-plus/`: `mod.clone`s of `files` and `changes`. Each
  `main.js` splits `location()` into `baseLocation()` (the shipped one) and a wrapper that swaps
  in the chosen folder, adds `tabBar()` under the header and starts `startDetector(cx)` in
  `init()` (not during `checking()`). `files-plus` points its icon paths at `mods/files-plus/`.
  - `logic.js`: pure rules (`addDirs`, `background`, `candidates`, `advance`, `project`, `chosen`),
    no host calls.
  - `project.js`: the tab strip and the detector. It runs `sh` (session lookup via `ps` and
    `~/.claude/sessions`, `git rev-parse --show-toplevel`), one `perl -e` that reads only the new
    bytes of each transcript (first read: the last 16 MB of a session, 2 MB of a sub-agent) and
    prints Edit/Write/MultiEdit/NotebookEdit paths and Codex `apply_patch` files, and for Codex
    `ps`, `lsof` and `sqlite3` as above. Remote Claude terminals are handled over `exec(..., {on})`;
    remote Codex is not.
  - Both files are kept byte-identical in the two folders: a mod cannot import from another mod's
    folder.
- No network: no `fetch`, no URLs. The only traffic is Herdr's own `exec(..., { on })` to machines
  you added, which runs over your existing ssh connection to them.

## Watch out

- **Programs:** the mods run `ps`, `pgrep`, `lsof`, `stat`, `tail`, `perl`, `sqlite3`, `git`,
  `sh`/`/bin/sh` and `hc` locally, and `sh` with the tools listed above on other machines.
- **Files outside their folders:** they read `~/.claude`, `~/.codex` and
  `~/.gemini/antigravity-cli` (never write). They write nothing outside Herdr's own mod state.
- The local side is written for **macOS** (`stat -f`, `ps -E`, `lsof`; Codex binaries under
  `/Applications/` are ignored). The remote script is written for **Linux** (GNU `stat -c`,
  `/proc`). A Linux desktop or a macOS remote is untested and will at least miss sub-agents.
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
- Project detection runs for Claude Code and local Codex terminals only.
- Mod clones must keep `mods/<name>/` asset paths pointing at their own folder; a rename must
  update the `svg("mods/files-plus/...")` paths and the `openOverlay({ mod: "agents-plus" })`
  sort menu.

## Done when

- `herdr-app check` passes for `mods/agents-plus`, `mods/files-plus` and `mods/changes-plus`.
- After `layout.switch {"name":"main-plus"}` the window looks like Herdr's `main`.
- A Claude Code agent (`claude --model sonnet`) told to launch two parallel general-purpose
  sub-agents shows two italic, dashed rows named after their descriptions with `· Sonnet ...`
  under its row within a few seconds, and they disappear when the sub-agents finish.
- `codex exec "say hi"` run from a shell inside an agent's terminal tree shows a
  `codex exec: say hi` row with the Codex icon while it runs.
- An agent opened in folder A that edits a file in git repo B shows the Launch / Project strip in
  Files and Changes; Project lists B, Launch lists A, and both panels switch together.
