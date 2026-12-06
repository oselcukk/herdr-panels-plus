// files-plus: what the right-click menu offers and the commands it runs, per platform. Pure (no host
// calls), so node can import it for tests; actions.js runs these through exec.
//
// Every path and name reaches a command as data, never as code: sh gets them as "$1"/"$2" (positional
// arguments), PowerShell as single-quoted literals (psQuote), dbus-send as a percent-encoded file:// URI.
import { winPath, relPath } from "./logic.js";

// ---- sh (macOS, Linux, WSL, other machines) ----
// The shell lines for exists / new file / rename are adapted from linziyanleo/herdr-mods (MIT; see THIRD_PARTY.md).
export const EXISTS_SH = '[ -e "$1" ] || [ -L "$1" ]';
// `set -C` refuses to clobber an existing file.
export const CREATE_FILE_SH = 'set -C; : > "$1"';
// mv -n never replaces an existing item; the check after it catches a refused move.
export const RENAME_SH = 'mv -n "$1" "$2" && { [ ! -e "$1" ] && [ ! -L "$1" ]; } || { echo "Could not rename (an item with that name may exist)" >&2; exit 1; }';
// macOS: the system's trash command (macOS 15+), else Finder; both keep "Put Back".
export const MAC_TRASH_SH = 'if [ -x /usr/bin/trash ]; then /usr/bin/trash "$1"; else osascript -e "on run argv" -e "tell application \\"Finder\\" to delete (POSIX file (item 1 of argv) as alias)" -e "end run" "$1" >/dev/null; fi';
// Linux / WSL: the freedesktop Trash through gio (GLib) or trash-put (trash-cli); never rm. The path is
// absolute (it starts with "/"), so neither reads it as an option or a URI.
export const LINUX_TRASH_SH = 'if command -v gio >/dev/null 2>&1; then gio trash "$1"; elif command -v trash-put >/dev/null 2>&1; then trash-put "$1"; else echo "No trash command (gio or trash-put) is installed" >&2; exit 1; fi';
// Linux fallback reveal: open the folder holding the item, in the background (xdg-open may wait for the app).
export const XDG_OPEN_SH = 'command -v xdg-open >/dev/null 2>&1 || { echo "xdg-open is not installed" >&2; exit 127; }; nohup xdg-open "$1" >/dev/null 2>&1 & exit 0';
// Which of the named programs this machine has, one per line.
export const PROBE_SH = 'for t in "$@"; do command -v "$t" >/dev/null 2>&1 && printf "%s\\n" "$t"; done; exit 0';
export const TOOLS = ["gio", "trash-put", "dbus-send", "xdg-open", "wslpath", "powershell.exe"];

// ---- PowerShell (native Windows; WSL reveal through powershell.exe) ----
// A single-quoted literal. PowerShell takes the curly single quotes as quotes too, so each is doubled like '
// (Herdr's shipped files mod does the same); nothing else is special inside single quotes ($, `, ;, ").
export const psQuote = (s) => `'${String(s).replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
const PS_PRE = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; ";
export const psArgs = (script) => ["-NoProfile", "-Command", PS_PRE + script];
export const WIN = {
  exists: (p) => `$p = ${psQuote(p)}; if (Test-Path -LiteralPath $p) { exit 0 }; if (Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue) { exit 0 }; exit 1`,
  // CreateNew fails when the name is taken: never replaces a file.
  createFile: (p) => `$p = ${psQuote(p)}; [System.IO.File]::Open($p, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write).Dispose()`,
  mkdir: (p) => `$p = ${psQuote(p)}; if (Test-Path -LiteralPath $p) { throw 'An item with that name already exists' }; [void][System.IO.Directory]::CreateDirectory($p)`,
  // Rename-Item fails when the new name is taken.
  rename: (p, name) => `$p = ${psQuote(p)}; Rename-Item -LiteralPath $p -NewName ${psQuote(name)}; if (Test-Path -LiteralPath $p) { throw 'Could not rename (an item with that name may exist)' }`,
  // explorer.exe wants /select,"<path>" as its raw command line; Start-Process passes this string as is.
  reveal: (p) => `$p = ${psQuote(p)}; Start-Process -FilePath explorer.exe -ArgumentList ('/select,' + [char]34 + $p + [char]34)`,
};

// ---- Linux reveal through the file manager's D-Bus interface ----
// Every byte outside [A-Za-z0-9-_.!~*'()/] is percent-encoded, so the URI has no comma for dbus-send's
// array:string: to split at.
export const fileUri = (p) => "file://" + String(p).split("/").map(encodeURIComponent).join("/");
export const showItemsArgs = (p) => ["--session", "--print-reply", "--reply-timeout=5000", "--dest=org.freedesktop.FileManager1",
  "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems", `array:string:${fileUri(p)}`, "string:"];

// ---- The native Windows helper (herdrplus-probe, see helper.js) ----
// The features its `version` output names, either as a fifth field of the V line
// (`V\t<protocol>\t<semver>\t<arch>\t<flag>,<flag>…`) or as a line `<feature> on` / `<feature> off` (space or
// tab). "trash": built with Delete enabled (only once the Recycle Bin tests passed on Windows). Not named, or
// named "off": not enabled.
export function helperFlags(stdout) {
  const lines = String(stdout ?? "").split("\n").map((l) => l.replace(/\r$/, ""));
  const v = lines.find((l) => l.startsWith("V\t"));
  const flags = new Set((v?.split("\t")[4] ?? "").split(",").map((f) => f.trim()).filter(Boolean));
  for (const l of lines) {
    const m = /^([a-z][a-z0-9-]*)[\t ]+(on|off)\s*$/.exec(l);
    if (m) { if (m[2] === "on") flags.add(m[1]); else flags.delete(m[1]); }
  }
  return [...flags];
}
// The helper's `trash` exit codes (helper/PROTOCOL.md). Windows' own behaviour: the item goes to the Recycle
// Bin; when Windows cannot recycle it (too big for the bin, the bin off, a drive without one), Windows asks
// before deleting it for good, and the user decides.
//   0 in the Recycle Bin;  5 deleted for good after Windows asked and the user said Yes;
//   3 Windows asked and the user said No: left in place, not an error;
//   2 refused: it would have been deleted for good without Windows asking; left in place;
//   1 error, left in place;  4 deleted for good WITHOUT Windows asking (never expected).
// `gone`: the item is no longer there (true), still there (false), or unknown (null). `error`: the message
// to show, or null when nothing went wrong.
export function trashOutcome(code, detail) {
  const d = String(detail ?? "").trim(), more = d ? ` (${d})` : "";
  switch (code) {
    case 0: return { gone: true, error: null };
    case 5: return { gone: true, error: null };
    case 3: return { gone: false, error: null };
    case 2: return { gone: false, error: "Not deleted: Windows would have deleted it for good without asking (the Recycle Bin is off and its delete confirmation is off), so it was left in place" };
    case 1: return { gone: false, error: `Not deleted: the Recycle Bin refused it${more}` };
    case 4: return { gone: true, error: `Deleted for good WITHOUT Windows asking. This should never happen; please report it${more}` };
    default: return { gone: null, error: `The Recycle Bin helper ended with code ${code}; nothing else was tried. Check whether the item is still there${more}` };
  }
}
export const trashRefusal = (code, detail) => trashOutcome(code, detail).error;

// ---- What this place offers ----
// `kind`: logic.js hostKind for this computer, or null for another machine; `tools`: PROBE_SH's answer
// (Linux/WSL); `helper`: native Windows, the found helper's version flags (helperFlags), or null without one.
// `ops`: which commands create/rename/check ("posix": sh; "windows": PowerShell).
// `reveal`: the menu label or null; `trash`: { go, bin[, note] } or null (Delete is hidden).
const TRASH = { go: "Move to Trash", bin: "the Trash" };
// `note`: said under the question (Windows: what happens when the item cannot be recycled).
const RECYCLE = { go: "Move to Recycle Bin", bin: "the Recycle Bin", note: "If Windows cannot recycle it, Windows asks before deleting it for good." };
export function place(kind, tools, helper) {
  const has = (t) => Array.isArray(tools) && tools.includes(t);
  const linuxTrash = has("gio") || has("trash-put") ? TRASH : null;
  switch (kind) {
    case "macos": return { kind, ops: "posix", reveal: "Reveal in Finder", trash: TRASH };
    case "linux": return { kind, ops: "posix", reveal: has("dbus-send") || has("xdg-open") ? "Show in File Manager" : null, trash: linuxTrash };
    case "wsl": return { kind, ops: "posix", reveal: has("wslpath") && has("powershell.exe") ? "Reveal in Explorer" : null, trash: linuxTrash };
    // Delete on native Windows only through the helper, and only a helper built with Delete enabled ("trash"
    // in its version flags): its IFileOperation call recycles, and when Windows cannot recycle the item it
    // lets Windows ask before a permanent delete (FOF_WANTNUKEWARNING). Without it there is no Delete: the
    // Recycle Bin call reachable from PowerShell (SHFileOperation through Microsoft.VisualBasic's FileSystem)
    // deletes for good without asking when it adds FOF_NOCONFIRMATION (OnlyErrorDialogs), and the helper's
    // CI tests are what show that Windows asks.
    case "windows": return { kind, ops: "windows", reveal: "Reveal in Explorer",
      trash: Array.isArray(helper) && helper.includes("trash") ? RECYCLE : null };
    default: return { kind: null, ops: "posix", reveal: null, trash: null };
  }
}

// target: {path (absolute), kind: "file" | "dir" | "root", root (the shown folder), on, term}
export function buildMenu(target, pl, same) {
  const root = target.kind === "root";
  return [
    { id: "send", label: "Send to agent", enabled: Boolean(same) },
    { id: "copy-path", label: "Copy path", group: true },
    ...(root ? [] : [{ id: "copy-relative", label: "Copy relative path" }]),
    ...(pl?.reveal ? [{ id: "reveal", label: pl.reveal }] : []),
    { id: "new-file", label: "New file…", group: true },
    { id: "new-folder", label: "New folder…" },
    ...(root ? [] : [{ id: "rename", label: "Rename…" }]),
    ...(root || !pl?.trash ? [] : [{ id: "trash", label: "Delete…", group: true, danger: true }]),
  ].map((it) => ({ enabled: true, ...it }));
}

// A name for New file / New folder / Rename. Windows also refuses its reserved characters and names, and a
// trailing dot or space (Windows would drop it).
export function validateName(name, windows) {
  if (!name.trim() || name === "." || name === ".." || /[/\\\x00-\x1f\x7f]/.test(name)) throw new Error("Enter a name without slashes or control characters");
  if (windows && (/[<>:"|?*]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(name)))
    throw new Error("Windows does not allow this name (< > : \" | ? *, a trailing dot or space, or a device name)");
  return name;
}

// `wslpath -w` output -> the Windows path: only the line terminator goes (a name may end in a space).
export function wslPathOut(stdout) {
  const w = String(stdout ?? "").replace(/\r?\n$/, "");
  if (!w) throw new Error("wslpath gave no Windows path");
  return w;
}

// `path` relative to `dir` in dir's own separators ("." for dir itself), or null when it is outside.
export function relativeNative(dir, path) {
  const r = relPath(dir, path);
  return r && winPath(dir) ? r.replace(/\//g, "\\") : r;
}

// What goes into the input line. Claude Code: "@<path> " (quoted when it has spaces or quotes; Windows paths
// with "/"); other programs: the plain path, quoted only when needed (sh quoting; on Windows PowerShell's,
// Herdr's default shell there). Relative to the terminal's folder when the item is inside it.
export function referenceText(path, cwd, program) {
  if (/[\x00-\x1f\x7f]/.test(path)) throw new Error("Paths with control characters cannot be sent");
  const rel = cwd ? relativeNative(cwd, path) : null;
  let p = rel && rel !== "." ? rel : path;
  const win = winPath(path);
  if (program === "claude") {
    if (win) p = p.replace(/\\/g, "/");
    return `@${/[\s'"\\]/.test(p) ? JSON.stringify(p) : p} `;
  }
  if (win) return `${/[^\w.\\/:-]/.test(p) || p.startsWith("-") ? psQuote(p) : p} `;
  return `${/[^\w@%+=:,./-]/.test(p) ? `'${p.replace(/'/g, "'\\''")}'` : p} `;
}
