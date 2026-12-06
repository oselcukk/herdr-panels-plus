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
- `trash` (design §7): **0** recycled (a Recycle Bin item was created), **2** refused because the
  delete would be permanent (the item is left in place), **1** error (not absolute, a volume root,
  missing, locked, Delete off in this build, ...; the item is left in place), **4** deleted without a
  Recycle Bin item (never expected; reported loudly). A message goes to stderr.
- `reveal`: 0 shown (or the `explorer.exe /select,` fallback started), 1 error (missing path).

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
  `\\?\D:\...` (extended-length prefix) and `rollout_path` as `D:\...`; compare through a canonical form.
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
