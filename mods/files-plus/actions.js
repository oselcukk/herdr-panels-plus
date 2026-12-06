// files-plus: what the right-click menu does to a file or folder, and typing a file reference into the
// agent's input line.
//
// Parts (here and in fsops.js) are adapted from the files-plus mod in linziyanleo/herdr-mods (MIT License,
// Copyright (c) 2026 方壶 (linziyanleo)): the paste-through-the-clipboard way of typing into a terminal
// (their pasteCaptured), the name check, the exists check, the no-clobber create and rename shell lines.
// See THIRD_PARTY.md for the license text.
import { exec, focused, panes, terminals, window, settings, run } from "herdr";
import { hostKind, baseOf, parentOf, joinPath, isAbsPath, isRootPath } from "./logic.js";
import * as F from "./fsops.js";
import * as H from "./helper.js";

// The panel and its menu/dialog are separate copies of this mod in one VM. After a change the dialog
// tells the panel to reload (and which folder to open, so a new item shows).
export const bus = () => globalThis[Symbol.for("herdr.plus.files.actions.v1")] ??= { dirty: 0, open: null, gone: null };
function changed(open, gone) {
  const b = bus();
  b.dirty = Date.now(); b.open = open ?? null; b.gone = gone ?? null;
}

export const basename = baseOf;
export const dirname = parentOf;
export const join = joinPath;
// `path` relative to `dir` ("." for dir itself, in dir's separators), or null when it is outside.
export const relative = F.relativeNative;

// This computer: "macos", "linux", "wsl" (Windows with WSL: commands run in the distro) or "windows".
const localKind = () => hostKind(window()?.platform, settings()?.wsl);

// Linux / WSL: which trash and file-manager programs exist, asked once in a while (Delete and Show in
// File Manager stay hidden until the answer says they work). Native Windows: the helper (helper.js) and
// its version flags (Delete stays hidden until a helper built with Delete enabled answers).
const tools = () => globalThis[Symbol.for("herdr.plus.files.tools.v1")] ??= { list: null, helper: null, flags: null, at: 0, busy: 0 };
export function probeTools(cx) {
  const kind = localKind(), t = tools(), now = Date.now();
  if ((kind !== "linux" && kind !== "wsl" && kind !== "windows") || (t.busy && now - t.busy < 60000) || (t.list && now - t.at < 600000)) return;
  t.busy = now;
  if (kind === "windows") {
    cx.spawn(async () => {
      try {
        const h = await H.find("files-plus");
        // The version flags (fsops.js helperFlags) say whether this build has Delete enabled.
        t.flags = h ? F.helperFlags((await H.run(h, ["version"], { timeout: 10000 })).stdout) : null;
        t.helper = h;
      } catch { t.helper = null; t.flags = null; }
      t.list = []; t.at = Date.now(); t.busy = 0;
    });
    return;
  }
  cx.spawn(async () => {
    try {
      const r = await exec("sh", ["-c", F.PROBE_SH, "files-plus", ...F.TOOLS], { timeout: 15000 });
      t.list = r.code === 0 ? r.stdout.split("\n").map((x) => x.trim()).filter(Boolean) : [];
    } catch { t.list = []; }
    t.at = Date.now(); t.busy = 0;
  });
}

// What a target's place offers (fsops.js place): another machine gets the sh file actions only.
// Native Windows: the helper as of now (helper.js turns one off after a failure; the menu learns it here).
async function currentHelper() {
  const t = tools();
  if (!t.helper) return null;
  const h = await H.find("files-plus").catch(() => null);
  if (!h) { t.helper = null; t.flags = null; }
  return h;
}
export function placeOf(target) {
  const t = tools();
  return target.on ? F.place(null, []) : F.place(localKind(), t.list ?? [], t.helper ? t.flags ?? [] : null);
}

async function checked(command, args, on, timeout = 60000) {
  const r = await exec(command, args, { on, timeout });
  if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `${command} failed`);
  return r;
}
const sh = (script, args, on) => checked("sh", ["-c", script, "files-plus", ...args], on);
// Native Windows: Windows PowerShell, which every Windows has (Herdr's shipped files mod uses it too).
const ps = (script, timeout) => checked("powershell", F.psArgs(script), null, timeout);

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

// What goes into the input line (fsops.js referenceText).
export function reference(target) {
  const program = terminals().find((t) => t.address === target.term?.terminal)?.program;
  return F.referenceText(target.path, target.term?.cwd ?? null, program?.key ?? null);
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

export const validateName = F.validateName;

async function exists(path, on, ops) {
  const r = ops === "windows" ? await exec("powershell", F.psArgs(F.WIN.exists(path)))
    : await exec("sh", ["-c", F.EXISTS_SH, "files-plus", path], { on });
  if (r.code !== 0 && r.code !== 1) throw new Error(r.stderr || "Cannot check this path");
  return r.code === 0;
}

// Where New file / New folder go: inside a folder, beside a file.
export const destination = (target) => (target.kind === "file" ? dirname(target.path) : target.path);

// Never replaces an existing item: `set -C` / CreateNew refuse to clobber, mkdir fails on an existing name.
export async function createEntry(target, kind, name) {
  const { ops } = placeOf(target);
  validateName(name, ops === "windows");
  const dir = destination(target), path = join(dir, name);
  if (await exists(path, target.on, ops)) throw new Error(`“${name}” already exists here`);
  if (ops === "windows") await ps(kind === "file" ? F.WIN.createFile(path) : F.WIN.mkdir(path));
  else if (kind === "file") await sh(F.CREATE_FILE_SH, [path], target.on);
  else await checked("mkdir", [path], target.on);
  changed(dir);
  return path;
}

// mv -n / Rename-Item never replace an existing item; the check after each catches a refused move.
export async function renameEntry(target, name) {
  const { ops } = placeOf(target);
  validateName(name, ops === "windows");
  if (target.kind === "root") throw new Error("The shown folder cannot be renamed here");
  if (name === basename(target.path)) return target.path;
  const path = join(dirname(target.path), name);
  if (await exists(path, target.on, ops)) throw new Error(`“${name}” already exists here`);
  if (ops === "windows") await ps(F.WIN.rename(target.path, name));
  else await sh(F.RENAME_SH, [target.path, path], target.on);
  changed(null, target.path);
  return path;
}

// macOS's Trash (keeps "Put Back"), the freedesktop Trash on Linux/WSL (gio or trash-put): never deletes for
// good. Native Windows, through the helper's `trash`: the Recycle Bin, as Explorer does; when Windows cannot
// recycle the item it asks before deleting it for good and the user decides there ("No" is not an error;
// fsops.js trashOutcome). Where none works, the menu has no Delete (see fsops.js place()).
// Returns "trashed", "deleted" (for good, after Windows asked) or "kept" (the user said No to Windows).
export async function trashEntry(target) {
  if (target.kind === "root" || !isAbsPath(target.path) || isRootPath(target.path)) throw new Error("The shown folder cannot be deleted here");
  const pl = placeOf(target);
  if (!pl.trash) throw new Error(target.on ? "Delete is only available for files on this computer"
    : pl.ops === "windows" ? "Delete is not available on Windows without the herdrplus-probe helper built with Delete enabled"
    : "No trash is available here (install gio or trash-cli)");
  if (pl.ops === "windows") {
    const h = await currentHelper();
    if (!h) throw new Error("Not deleted: the herdrplus-probe helper is not available right now");
    let r;
    // Never another way to delete: a helper that fails leaves the item alone. The timeout is long because
    // Windows' question waits for the user; ending the helper closes the question and deletes nothing.
    try { r = await H.run(h, ["trash", H.enc(target.path)], { timeout: TRASH_TIMEOUT }); }
    catch (e) { throw new Error(await lostResult(target.path, pl.ops, e?.message ?? e)); }
    const o = F.trashOutcome(r.code, r.stderr?.trim() || r.stdout?.trim());
    if (o.error) {
      if (o.gone !== false) changed(null, target.path);
      throw new Error(o.error);
    }
    if (!o.gone) return "kept";
    if (await exists(target.path, null, pl.ops).catch(() => false)) throw new Error(`It is still there: ${pl.trash.bin} refused it`);
    changed(null, target.path);
    return r.code === 5 ? "deleted" : "trashed";
  }
  await sh(pl.kind === "macos" ? F.MAC_TRASH_SH : F.LINUX_TRASH_SH, [target.path], null);
  if (await exists(target.path, null, pl.ops)) throw new Error(`It is still there: ${pl.trash.bin} refused it`);
  changed(null, target.path);
  return "trashed";
}
// How long Delete waits for the helper, Windows' question included.
const TRASH_TIMEOUT = 15 * 60 * 1000;

// The helper's answer was lost (it did not start, timed out, or its result could not be read): how far the shell
// got is unknown, so look instead of guessing. Gone: deleted or in the Recycle Bin, which one is unknown (the
// listing refreshes). Still there: not deleted. Nothing else is tried either way.
async function lostResult(path, ops, why) {
  const present = await exists(path, null, ops).catch(() => null);
  if (present === true) return `Not deleted: the Recycle Bin helper did not report back (${why}); the item is still there and nothing else was tried`;
  changed(null, path);
  if (present === false) return `Deleted or moved to the Recycle Bin; the result is unknown: the Recycle Bin helper did not report back (${why}). Look in the Recycle Bin`;
  return `Result unknown: the Recycle Bin helper did not report back (${why}) and the item could not be checked; check whether it is still there`;
}

export async function reveal(target) {
  const pl = placeOf(target);
  if (!pl.reveal) throw new Error("Reveal is only available for files on this computer");
  if (pl.kind === "macos") await checked("open", ["-R", target.path], null);
  else if (pl.kind === "windows") {
    // The helper selects the item through the shell API (the path never crosses a command line); without
    // it, or when it fails, Explorer through PowerShell as before.
    const h = await currentHelper();
    const r = h ? await H.run(h, ["reveal", H.enc(target.path)], { timeout: 15000 }).catch(() => null) : null;
    if (r?.code !== 0) await ps(F.WIN.reveal(target.path));
  }
  else if (pl.kind === "wsl") {
    // The distro's path as Windows sees it (\\wsl.localhost\... or C:\...), shown by Explorer.
    const w = F.wslPathOut((await checked("wslpath", ["-w", target.path], null)).stdout);
    await checked("powershell.exe", F.psArgs(F.WIN.reveal(w)), null);
  } else {
    // The file manager selects the item (D-Bus FileManager1); else its folder opens.
    const r = await exec("dbus-send", F.showItemsArgs(target.path), { timeout: 15000 }).catch(() => null);
    if (r?.code !== 0) await sh(F.XDG_OPEN_SH, [dirname(target.path)], null);
  }
}
