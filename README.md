# herdr-panels-plus

A layout for the [Herdr](https://herdr.dev) desktop app: Herdr's own `main` window plus

- **agents-plus**: the Agents list also shows Claude Code, Codex and Antigravity sub-agents and
  one-shot CLI runs (`codex exec`, `claude -p`, `agy -p`, `opencode run`) as rows under the agent
  that started them, and each agent's model;
- **files-plus right-click menu**: send a file to the focused agent (typed into its prompt, no Enter; `@path` for Claude Code), copy path, reveal in Finder, new file/folder, rename, and delete to the Trash (always asks).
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

## Privacy and permissions

The mods run local programs (`ps`, `lsof`, `perl`, `sqlite3`, `git`, `sh`, `hc`) and read, never
write, `~/.claude`, `~/.codex` and `~/.gemini/antigravity-cli` to find sub-agents and edited files.
For agents on machines you added to Herdr they run one `sh` script there over Herdr's existing ssh
connection. Everything is read and shown locally; nothing is sent anywhere, and the mods make no
network requests of their own.

Requirements: macOS for the local side; other machines are expected to be Linux.

## License

Derived from Herdr's shipped mods and layout (Apache-2.0). See [NOTICE.md](NOTICE.md) and
[`LICENSES/`](LICENSES/).
