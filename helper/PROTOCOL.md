# herdrplus-probe protocol (version 1)

The native Windows helper of herdr-panels-plus. Design: `jobs/cross-platform/design-rust-helper.md`
(§1 subcommands and lines, §7 exit codes, §9 lookup and handshake). This file records how the
helper reads the points the design leaves open; where it differs from `LINUX_SCRIPT`, it says so.

## Output

UTF-8, `\n` line ends, built in memory and written once (a killed helper leaves no half output).
Fields are separated by one TAB.

`version` prints one line, and `round` and `codex-threads` start with the same line:

```
V	1	<semver>	<arch>	<flags>
```

- `<arch>`: the machine's **native** architecture (`IsWow64Process2`): `x64`, `arm64` (`x86`,
  `unknown` otherwise). The x64 build running under emulation on an arm64 machine says `arm64`, so the
  caller switches to `herdrplus-probe-arm64.exe`.
- `<flags>`: comma-separated; empty when none (the TAB before it is always printed). `trash` is
  present only when the build has Delete enabled, i.e. the Delete gate (every §11 trash test on both
  Windows runners) passed for this build.

`!	<section>	<message>`: a section failed; its own lines are left out (no rows rather than a
guess). Sections: `procs`, `codex-open`, `codex-db`, `agy-open`, `args`. `parseRound` ignores both
`V` and `!`.

## Exit codes

- `round`, `session`, `edits`, `roots`, `codex-threads`, `procs`, `version`: always 0. A failure is a
  `!` line (a non-zero exit would switch the helper off for 10 minutes in the mods).
- `trash` (see "Delete" below): **0** recycled (a Recycle Bin item was created); **3** Windows asked
  before a permanent delete and the answer was No (or Cancel): left in place, not an error; **5**
  deleted for good after Windows asked and the user said Yes; **2** refused: the delete would not have
  recycled and Windows had not asked (the belt), left in place; **1** error (not absolute, a volume root,
  missing, locked, Delete off in this build, ...; left in place); **4** deleted for good although no
  Windows question was seen (never expected; reported loudly). A message goes to stderr, with the
  shell's transfer flags, the sink's counts and every window the shell showed (class, title, texts).
- `reveal`: 0 shown (or the `explorer.exe /select,` fallback started), 1 error (missing path).

## Delete (`trash`)

The rule (user's decision, 2026-12-06): Windows' own behaviour. The item goes to the Recycle Bin; when
Windows cannot recycle it (too big for the bin, the bin off for the volume or by policy, a volume
without a bin), Windows' own permanent-delete question asks the user and the answer decides. Never
allowed: a permanent delete that Windows did not ask about. The mod asks its own "Move … to the Recycle
Bin?" first, as on macOS.

`IFileOperation::DeleteItem` with these operation flags:

| Flag | Why |
|---|---|
| `FOF_ALLOWUNDO`, `FOFX_RECYCLEONDELETE` | recycle when the volume can |
| `FOFX_ADDUNDORECORD` | Explorer's Undo knows about it |
| `FOF_WANTNUKEWARNING` | "Send a warning if a file or folder is being destroyed during a delete operation rather than recycled" ([SetOperationFlags](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifileoperation-setoperationflags)) |
| `FOF_SILENT` | no progress window, so any new window of the helper is a shell question (the watcher below) |
| `FOF_NOERRORUI` | errors (a locked file) come back as an exit code; the mod shows them |
| `FOFX_EARLYFAILURE` | stop at the first error |

**Not** `FOF_NOCONFIRMATION`: Microsoft says `FOF_WANTNUKEWARNING` only "partially overrides" it, and
on the CI runners (run 47597403300, both architectures) it did: with both flags Windows asked for the
too-big case but deleted for good without a question with `NukeOnDelete=1`, `NoRecycleFiles=1` and on
`\\localhost\C$`.

What Windows asks without it, measured on both runners (run 47598572669, belt off, the bin's "Display
delete confirmation dialog" setting off = Windows' default, and on):

| Case | Setting off | Setting on |
|---|---|---|
| normal file, folder | nothing; recycled | "Are you sure you want to move this file/folder to the Recycle Bin?" |
| too big for the bin (`MaxCapacity`) | "This file is too big to recycle. Do you want to permanently delete it?" | "move to the Recycle Bin?", then the too-big question |
| `\\localhost\C$` (no bin) | "Are you sure you want to permanently delete this file?" | the same |
| `NukeOnDelete=1`, `NoRecycleFiles=1` | **nothing: deleted for good** | "Are you sure you want to permanently delete this file?" |
| locked file | no question; error `0x80270027` | "move to the Recycle Bin?"; No keeps it |

So with the bin off and the setting off, Windows itself would delete for good without asking. That is
the one thing the rule forbids, so the belt (below) refuses it: exit 2, the item stays, and the mod says
Windows would have deleted it for good without asking. With the setting on, Windows asks its own
questions in every case (the mod's question comes first, as Explorer's Delete key plus that setting).

A progress sink and a watcher:

- `PreDeleteItem` notes the transfer flags. The belt: a delete without `TSF_DELETE_RECYCLE_IF_POSSIBLE`
  (it will not recycle) is vetoed with `E_ABORT` unless the watcher has already seen a shell question
  (exit 2). On the runners Windows asked every question about such a delete before `PreDeleteItem`;
  the too-big question comes after it, but there the flags still say "recycle".
- `PostDeleteItem`: a Recycle Bin item when `psiNewlyCreated` is set, a permanent delete when it is null.
- A watcher thread lists the helper's own visible top-level windows every 10 ms while the operation
  runs (`EnumWindows`, `GetClassNameW`, `InternalGetWindowText`: none sends a window message, so it cannot
  block on the thread that shows the question). A window seen = Windows asked.
- The outcome: item gone with a bin item → 0; gone without one and a question seen → 5; gone and no
  question → 4; still there and a question seen → 3; still there after a veto → 2; else 1.

The gate (`crates/probe/tests/trash.rs`, both Windows runners): a stand-in for the user
(`ci/answer-dialog.ps1`, UI Automation and the classic dialog controls) watches the helper's windows,
records their text and presses No (Yes on throwaway files), once with the bin's confirmation setting
off and once on (`ci/confirm-delete.ps1`, SHGetSetSettings). Each case must end recycled and in the bin,
or with a Windows question answered No and the item in place; the locked file may also end with an
error and the item in place; with the setting off, `NukeOnDelete`/`NoRecycleFiles` must end refused by
the belt (exit 2) with the item in place, as Windows does not ask there. The Yes cases must show the
question and only then lose the item. A permanent delete without a question fails the gate. Release
builds print `trash` in the `version` flags only when the gate passed on both runners.

## Arguments

Free-form path arguments (`session`, `edits`, `roots`, `trash`, `reveal`) may be sent as
`u:<enc>`: the UTF-8 bytes, `[A-Za-z0-9.-]` literal, every other byte `_HH` (encoders write upper
case hex; the helper decodes either case). An argument without the `u:` prefix is taken as it is
(numbers, `-`). Vectors: `helper/testdata/argenc.json`. A string with a lone UTF-16 surrogate is
encoded by JS as U+FFFD (`EF BF BD`), which decodes normally.

`round` arguments are `LINUX_SCRIPT`'s: `C:<slug>:<sid>:<off>[:<key>]`, `X:<pid>[:<start>]`,
`G:<pid>[:<start>]`, `E:<pid>[:<start>]`, `T:<conv>:<mtime>`. `:<start>` (epoch seconds) is
optional; when given and the process's creation time differs by more than 3 s, the pid is dropped
(no `E` line; not used for `X`/`G`). A pid that is not running gets an empty `E` value, as the
script prints for a missing `/proc/<pid>/environ`.

## Lines (as `LINUX_SCRIPT`, with these Windows readings)

- `P <pid> <ppid> <etime> <args>` (trailing blanks trimmed, as `ps`): every process (Windows has no per-user `ps -u`; other users'
  processes keep their exe name). `etime` `[[dd-]hh:]mm:ss` from the creation time; `00:00` when the
  process could not be opened. `ppid` is printed `0` when the parent pid names a process created
  after the child (pid reuse; Windows never re-parents) or the process itself.
  `args`: argv (`CommandLineToArgvW` of the command line read with
  `PROCESS_QUERY_LIMITED_INFORMATION`) joined by one space; the exe name when there is none. Word 0,
  and word 1 when word 0's base name is `node`/`bun`/`deno` (any case), get `\`→`/`, whitespace→`_`,
  one trailing `.exe .cmd .bat .com .js .mjs .cjs` removed (any case); **case is otherwise kept**
  (`C:\x\codex.exe` → `C:/x/codex`). In every word `\n`→`\012`, `\t`→`\011`, other control
  characters → `?`.
- `C	<pid>	<json>`: `<claude>/sessions/<pid>.json` of a pid in the process table, `\n` and `\r`
  removed (the script removes `\n`; JSON does not need `\r`).
- `K	codex	<line>`: the first line of `<codex>/config.toml` matching `^\s*model\s*=`, as is (a
  trailing `\r` removed). `K	agy	<settings.json on one line>`.
- `A Z R N O M`: per `C:` argument, as the script. Notes and the model scan work on bytes like perl
  (`.{0,900}` is 900 bytes). `M` also when the scan found nothing; no `M` when `<key>` equals the
  transcript's `<size>-<mtime>`. Birth (`%W`) is the NTFS creation time.
- `E	<pid>	<value>`: `HC_TERMINAL_ID` from the process's environment block (native PEB; for a
  WOW64 process whose native block cannot be read, its 32-bit PEB). Name compared without case.
  Empty when unset or unreadable (protected or elevated processes).
- `F	<uuid>`: rollouts `<codex>/sessions/**/rollout-*<uuid>.jsonl` held open by an `X:` pid, found
  with `FileProcessIdsUsingFileInformation` on our own handle (no foreign handle is touched).
  Deviation (cost, measured on the runners): only rollouts created or written since the earliest
  `X:` process started (less 2 s), plus the 16 newest, are asked about (each query costs 1.1–2 ms
  on the x64 runner, 3.5–4.5 ms on arm64; all 2,000 rollouts of the benchmark took 1.5–2.2 s on x64,
  3–9 s on arm64). Windows may keep a held file's modification time at its old value until the
  holder closes it, so an old rollout that a process re-opened (Codex resume) is found only while it
  is among the 16 newest; on Linux `/proc` would show it.
- `Q	<json>`: the script's recursive query on `<codex>/state_5.sqlite`, read-only through the
  bundled SQLite (WAL read), columns `id name cwd created path nick apath model effort parent`.
  A missing or unreadable DB is `!	codex-db` and no `Q`.
  Values are as the DB holds them: the real Codex CLI on the Windows runner stored `cwd` as
  `\\?\D:\...` (extended-length prefix) and `rollout_path` as `D:\...`; compare through a canonical form
  (the mods: `logic.js` `plainPath`/`pathKey`, `agents-plus/platform.js` `cwdKey`, which drop `\\?\` and
  turn `\\?\UNC\s\x` into `\\s\x`).
- `W	<path>	<mtime>	<event>`: per row, `path` exactly as the DB holds it (not JSON-escaped).
- `D G S U T`: Antigravity, as the script; candidates are `<agy>/conversations/<id>.db` files and
  `<agy>/brain/<id>` folders (a folder is opened with `FILE_FLAG_BACKUP_SEMANTICS`).

Folders: `<claude>` is `CLAUDE_CONFIG_DIR`, `<codex>` is `CODEX_HOME` (empty means unset, a leading
`~` is the home folder, trailing separators go), else `%USERPROFILE%\.claude` / `\.codex`;
`<agy>` is `%USERPROFILE%\.gemini\antigravity-cli`.

## Project-follow subcommands

- `session <pid>...` → `<pid>	<session json>`: the first of the pids, then of their descendants
  (breadth first), with a session file in `<claude>/sessions` (honours `CLAUDE_CONFIG_DIR`, which
  `SESSION_SCRIPT` did not). Pids are plain numbers; empty or `0` are skipped.
- `edits <subdir|-> [<file> <offset> <cwd>]...` → `F	<file>`, `E	<ts>	<path>`, `OFF	<n>`:
  `EXTRACT_PL`. `<file>` in `F` is printed exactly as received; sub-agent files found in `<subdir>`
  are joined with the folder's own separator (as `logic.js` `joinPath`). `<offset>` is a plain number
  (`-1`: never read; 16 MiB first read, 2 MiB per sub-agent). Absolute means `^[A-Za-z]:[\\/]`, a
  leading `\\` (UNC) or `/`. `E` paths are canonical (below). Deviation: tool-call arguments are
  JSON-decoded instead of perl's `s/\\n/\n/g`, so Windows backslashes in `*** Update File:` headers
  survive.
- `roots <dir>...` → `<dir>	<root>`: `<dir>` as received; walks up to the first `.git` that is a
  folder with `HEAD` or a file starting with `gitdir:`; `~` is the home folder; a missing folder is
  walked up to one that exists; inside a `.git` folder: no root. No `git.exe` is started.
- `codex-threads` → `F	<uuid>` per rollout held by any `codex` process (base name `codex`, or
  `codex-*windows*`), then `Q	<json>` (`Q	[]` when none).

Canonical paths (`E`, `roots`, `Q.cwd` comparisons in `logic.js`): Windows paths get `/` separators
and an upper-case drive letter, a `\\?\` prefix goes (`\\?\UNC\s\x` → `//s/x`), UNC is `//srv/share/…`;
POSIX paths are unchanged.

## Debugging subcommands (not part of the contract)

- `procs [--cwd]`: `<pid>	<ppid as P prints it>	<start epoch>	<exe>	<argv json>[	<cwd>]`.
- `env <pid> [<name>]` (Windows): `<native|wow64>	<value>`; which PEB the environment came from.
