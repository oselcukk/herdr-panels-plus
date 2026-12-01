# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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
