// files-plus: what the right-click menu does to a file or folder, and typing a file reference into the
// agent's input line.
//
// Parts are adapted from the files-plus mod in linziyanleo/herdr-mods (MIT License,
// Copyright (c) 2026 方壶 (linziyanleo)): the paste-through-the-clipboard way of typing into a terminal
// (their pasteCaptured), the name check, the exists check, the no-clobber create and rename shell lines.
// See THIRD_PARTY.md for the license text.
import { exec, focused, panes, terminals, window, run } from "herdr";
import { inside } from "./logic.js";

// The panel and its menu/dialog are separate copies of this mod in one VM. After a change the dialog
// tells the panel to reload (and which folder to open, so a new item shows).
export const bus = () => globalThis[Symbol.for("herdr.plus.files.actions.v1")] ??= { dirty: 0, open: null, gone: null };
function changed(open, gone) {
  const b = bus();
  b.dirty = Date.now(); b.open = open ?? null; b.gone = gone ?? null;
}

export const basename = (p) => String(p ?? "").split("/").filter(Boolean).pop() ?? String(p ?? "");
export const dirname = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
export const join = (dir, name) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);
// `path` relative to `dir` ("." for dir itself), or null when it is outside.
export function relative(dir, path) {
  if (!inside(path, dir)) return null;
  return path === dir ? "." : path.slice((dir.endsWith("/") ? dir : dir + "/").length);
}

// This Mac (not another machine): Reveal in Finder and Delete (to the Trash) are offered only here.
export const thisMac = (on) => !on && window()?.platform === "macos";

async function checked(command, args, on) {
  const r = await exec(command, args, { on, timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `${command} failed`);
  return r;
}
const sh = (script, args, on) => checked("sh", ["-c", script, "files-plus", ...args], on);

// The terminal the panel follows (the focused one), captured when the menu opens.
export function captureTerminal() {
  const f = focused();
  if (!f) return null;
  const pane = f.pane ? panes().find((p) => p.pane === f.pane) : null;
  const terminal = f.shown || f.terminal || pane?.terminal || null;
  return terminal ? { terminal, pane: f.pane ?? null, cwd: pane?.cwd || f.cwd || null } : null;
}
const machineOf = (addr) => (String(addr).includes("/") ? String(addr).split("/")[0] : null);
export const sameMachine = (target) => Boolean(target.term) && machineOf(target.term.terminal) === (target.on ?? null);

// What goes into the input line. Claude Code: "@<path> " (quoted when it has spaces or quotes); other
// programs: the plain path (shell-quoted only when needed). Relative to the terminal's folder when the
// item is inside it, so the agent resolves it from its cwd; otherwise absolute.
export function reference(target) {
  if (/[\x00-\x1f\x7f]/.test(target.path)) throw new Error("Paths with control characters cannot be sent");
  const rel = target.term?.cwd ? relative(target.term.cwd, target.path) : null;
  const path = rel && rel !== "." ? rel : target.path;
  const program = terminals().find((t) => t.address === target.term?.terminal)?.program;
  if (program?.key === "claude") return `@${/[\s'"\\]/.test(path) ? JSON.stringify(path) : path} `;
  return `${/[^\w@%+=:,./-]/.test(path) ? `'${path.replace(/'/g, "'\\''")}'` : path} `;
}

// Types the reference without pressing Enter. herdr-core's `send` always submits and `keys` presses
// named keys only, so this focuses the terminal and runs terminal.paste with the text on the clipboard
// (a bracketed paste, no Enter), then puts the clipboard's previous text back.
export async function sendToAgent(target, cx) {
  const term = target.term;
  if (!term) throw new Error("No terminal: focus the agent's terminal first");
  if (!sameMachine(target)) throw new Error("The file and the terminal are on different machines");
  if (!terminals().some((t) => t.address === term.terminal && t.state === "live")) throw new Error("That terminal is no longer running");
  const text = reference(target);
  // run() queues a command: yield before reading focus.
  run("pane.focus", { terminal: term.terminal });
  await cx.sleep(0);
  const f = focused();
  if ((f?.shown || f?.terminal) !== term.terminal) throw new Error("Could not focus that terminal");
  const previous = cx.read_from_clipboard();
  cx.write_to_clipboard(text);
  try {
    run("terminal.paste");
    // Let the paste read the clipboard before its old text comes back.
    await cx.sleep(150);
  } finally {
    if (previous !== undefined && cx.read_from_clipboard() === text) cx.write_to_clipboard(previous);
  }
}

export function validateName(name) {
  if (!name.trim() || name === "." || name === ".." || /[/\\\x00-\x1f\x7f]/.test(name)) throw new Error("Enter a name without slashes or control characters");
  return name;
}

async function exists(path, on) {
  const r = await exec("sh", ["-c", '[ -e "$1" ] || [ -L "$1" ]', "files-plus", path], { on });
  if (r.code !== 0 && r.code !== 1) throw new Error(r.stderr || "Cannot check this path");
  return r.code === 0;
}

// Where New file / New folder go: inside a folder, beside a file.
export const destination = (target) => (target.kind === "file" ? dirname(target.path) : target.path);

// Never replaces an existing item: `set -C` refuses to clobber, mkdir fails on an existing name.
export async function createEntry(target, kind, name) {
  validateName(name);
  const dir = destination(target), path = join(dir, name);
  if (await exists(path, target.on)) throw new Error(`“${name}” already exists here`);
  if (kind === "file") await sh('set -C; : > "$1"', [path], target.on);
  else await checked("mkdir", [path], target.on);
  changed(dir);
  return path;
}

// mv -n never replaces an existing item; the check after it catches a refused move.
export async function renameEntry(target, name) {
  validateName(name);
  if (target.kind === "root") throw new Error("The shown folder cannot be renamed here");
  if (name === basename(target.path)) return target.path;
  const path = join(dirname(target.path), name);
  if (await exists(path, target.on)) throw new Error(`“${name}” already exists here`);
  await sh('mv -n "$1" "$2" && { [ ! -e "$1" ] && [ ! -L "$1" ]; } || { echo "Could not rename (an item with that name may exist)" >&2; exit 1; }', [target.path, path], target.on);
  changed(null, target.path);
  return path;
}

// Never deletes for good: the system's trash command (macOS 15+), else Finder; both keep "Put Back".
const MAC_TRASH = 'if [ -x /usr/bin/trash ]; then /usr/bin/trash "$1"; else osascript -e "on run argv" -e "tell application \\"Finder\\" to delete (POSIX file (item 1 of argv) as alias)" -e "end run" "$1" >/dev/null; fi';
export async function trashEntry(target) {
  if (target.kind === "root" || !target.path.startsWith("/") || target.path === "/") throw new Error("The shown folder cannot be deleted here");
  if (!thisMac(target.on)) throw new Error("Delete is only available for files on this Mac");
  await sh(MAC_TRASH, [target.path], null);
  if (await exists(target.path, null)) throw new Error("It is still there: the Trash refused it");
  changed(null, target.path);
}

export async function reveal(target) {
  if (!thisMac(target.on)) throw new Error("Reveal is only available for files on this Mac");
  await checked("open", ["-R", target.path], null);
}
