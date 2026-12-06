# Notices

`mods/agents-plus`, `mods/files-plus` and `mods/changes-plus` are modified copies of the
`agents`, `files` and `changes` mods that ship with Herdr 0.1.18
(https://github.com/herdrdev/herdr), made with Herdr's own `mod.clone`. `layouts/main-plus.json`
is a copy of Herdr's shipped `main` layout made with `layout.clone`; the only change is that its
`agents`, `files` and `changes` blocks point to the three mods above.

Herdr is licensed under the Apache License, Version 2.0; a copy is in
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt). Each modified `main.js` starts with a line
saying it was changed. Files that are new in this project: `mods/files-plus/logic.js`,
`mods/files-plus/project.js` and their byte-identical copies in `mods/changes-plus/`.

Icons copied unchanged from the shipped `files` mod: `chevron-down.svg`, `chevron-right.svg`,
`file.svg` and `folder.svg` are Lucide icons (ISC, [`LICENSES/Lucide-ISC.txt`](LICENSES/Lucide-ISC.txt));
the two chevrons derive from Feather (MIT, [`LICENSES/Feather-MIT.txt`](LICENSES/Feather-MIT.txt)).
`changes.svg` comes from the shipped `changes` mod.

The native Windows helper `herdrplus-probe` (`helper/`, built into `mods/*/bin/herdrplus-probe-*.exe`)
contains code adapted from Herdr's `src/platform/windows.rs` at commit `e8d7d97` (Apache-2.0): the
process snapshot, the command-line, creation-time, PEB and environment readers. The adapted file is
[`helper/crates/probe/src/win/process.rs`](helper/crates/probe/src/win/process.rs); its header says
what was taken and how it was modified. The helper's binaries also include SQLite (public domain, via
the `rusqlite`/`libsqlite3-sys` crates, MIT) and the Rust crates `windows`/`windows-sys` (MIT or
Apache-2.0) and `serde_json` (MIT or Apache-2.0).

"Herdr" is the name of the upstream project; this repository is not affiliated with or endorsed by it.

The right-click menu in `files-plus` (`actions.js`, `menu.js`) adapts parts of linziyanleo's Files Plus mod
(MIT, Copyright (c) 2026 方壶 (linziyanleo)); the license text is in [`mods/files-plus/THIRD_PARTY.md`](mods/files-plus/THIRD_PARTY.md).
