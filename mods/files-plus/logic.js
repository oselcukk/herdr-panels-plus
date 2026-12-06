// files-plus / changes-plus: pure rules for the "Project" tab (no host calls; node can import this for tests).
// Kept byte-identical in mods/files-plus/ and mods/changes-plus/: a mod cannot import from another mod's folder.

// `child` lies inside `dir` (or is it). Two Windows paths compare without case and with either separator
// (relPath); POSIX paths compare exactly.
export const inside = (child, dir) => Boolean(child && dir)
  && (winPath(child) && winPath(dir) ? relPath(dir, child) !== null : child === dir || child.startsWith(dir.endsWith("/") ? dir : dir + "/"));

// One spelling per place: POSIX loses trailing slashes; Windows paths get "\\", an upper-case drive letter
// and no trailing separator (C:\x, C:\, \\server\share\x), so they stay Windows paths (winPath).
const norm = (p) => (winPath(p) ? pathKey(p).replace(/\//g, "\\") : p.replace(/\/+$/, "") || "/");
// The same place: Windows paths without case, POSIX paths exactly.
export const samePath = (a, b) => (winPath(a) && winPath(b) ? pathKey(a).toLowerCase() === pathKey(b).toLowerCase() : a === b);
const same = (a, b) => samePath(norm(a), norm(b));

// Every `--add-dir <path>` / `--add-dir=<path>` in an argv, made absolute against `cwd` (~ is `home`).
// On Windows (a Windows cwd or home) the result is spelled C:\x or \\server\share\x.
export function addDirs(argv, cwd, home) {
  const out = [];
  const win = winPath(cwd) || winPath(home);
  const take = (v) => {
    if (!v) return;
    if (win) { const p = winAbs(v, cwd, home); if (p) out.push(p); return; }
    let p = v.startsWith("~/") || v === "~" ? (home ?? "~") + v.slice(1) : v;
    if (!p.startsWith("/")) p = `${cwd ?? ""}/${p}`;
    const parts = [];
    for (const s of p.split("/")) {
      if (!s || s === ".") continue;
      if (s === "..") parts.pop(); else parts.push(s);
    }
    out.push("/" + parts.join("/"));
  };
  const a = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < a.length; i++) {
    const w = String(a[i]);
    if (w === "--add-dir") {
      // Claude takes several directories after one flag: up to the next flag.
      for (let j = i + 1; j < a.length && !String(a[j]).startsWith("-"); j++) { take(String(a[j])); i = j; }
    } else if (w.startsWith("--add-dir=")) take(w.slice(10));
  }
  return out;
}

// The folders that count as the background for a terminal: where it opened. The home folder
// and "/" hold every repo, so they never count (an agent opened there still finds its project).
// On Windows every drive root and UNC share root counts as "/".
export const background = (dirs, home) => [...new Set(dirs.filter(Boolean).map(norm))]
  .filter((d) => (winPath(d) ? !isRootPath(d) : d !== "/") && !same(d, home ?? "/"));

// Edits ({ts, path}) that may decide the project: absolute (POSIX "/…", Windows C:/… or UNC), outside
// every background folder.
export const candidates = (edits, bg) => edits.filter((e) => isAbsPath(e.path) && !bg.some((d) => inside(e.path, d)));

// Sticky choice. `best` is {ts, root} of the newest edit that landed in a git repo outside the background
// (or null); `edits` are new edits with their git roots resolved (`root` null: not in a repo). Returns
// the new best. Edits in the background or outside any repo never change it; neither does an older edit.
export function advance(best, edits, bg) {
  let next = best;
  for (const e of edits) {
    if (!e.root || bg.some((d) => inside(e.path, d)) || bg.some((d) => same(d, e.root))) continue;
    if (!next || (e.ts ?? "") >= (next.ts ?? "")) next = { ts: e.ts ?? "", root: norm(e.root) };
  }
  return next;
}

// The project for a terminal: the newest repo edit outside the background, else its first --add-dir repo
// outside the background, else none. Never the opening folder itself.
export function project(best, addRoots, bg, open) {
  const pick = best?.root ?? addRoots.find((r) => r && !bg.some((d) => inside(r, d) || inside(d, r)));
  return pick && !same(pick, open ?? "") ? norm(pick) : null;
}

// Which folder the panels show for a terminal: its project unless the person picked "open" for this
// very project (a new project drops an old pick).
export function chosen(open, proj, pick) {
  if (!proj || same(proj, open ?? "")) return { cwd: open, tab: "open", two: false };
  const tab = pick && pick.project === proj && pick.tab === "open" ? "open" : "project";
  return { cwd: tab === "open" ? open : proj, tab, two: true };
}

// ---- Where commands run, and paths on every platform ----

// What a local command runs on: "macos", "linux", "wsl" (Windows with a WSL distro picked for This computer:
// exec, files and watches are the distro's, with Linux paths) or "windows" (no sh, no POSIX tools).
export function hostKind(platform, wsl) {
  if (platform === "windows") return wsl ? "wsl" : "windows";
  return platform === "linux" || platform === "macos" ? platform : null;
}

// A Windows path: a drive (C:\, C:/, C:) or UNC (\\server\share). "/mnt/c/..." (WSL) is a Linux path.
export const winPath = (p) => typeof p === "string" && (/^[A-Za-z]:([\\/]|$)/.test(p) || /^\\\\[^\\/]/.test(p));
// A Windows path without its extended-length (\\?\) or device (\\.\) prefix: \\?\D:\x is D:\x and
// \\?\UNC\srv\share\x is \\srv\share\x (the Codex CLI stores its cwd as \\?\D:\... on Windows). Either
// separator, any case of "UNC". Anything else comes back as it is.
export const plainPath = (p) => (typeof p !== "string" ? p
  : p.replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, "\\\\").replace(/^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/, ""));
// The separator a Windows path already uses (Git prints C:/x, the shell C:\x); POSIX: "/".
const sepIn = (p) => (!winPath(p) ? "/" : /\\/.test(p) || !p.includes("/") ? "\\" : "/");
export const isAbsPath = (p) => typeof p === "string" && (p.startsWith("/") || winPath(p));
// A filesystem root: "/", "C:\", "C:", "\\server\share".
export const isRootPath = (p) => (p = plainPath(p), p === "/" || /^[A-Za-z]:[\\/]?$/.test(p ?? "") || /^\\\\[^\\/]+[\\/][^\\/]+[\\/]?$/.test(p ?? ""));
// The same place spelled one way, for comparing: Windows paths lose a \\?\ prefix (plainPath), get "/" and
// an upper-case drive letter.
export function pathKey(p) {
  if (!winPath(p)) return p;
  p = plainPath(p);
  const k = p.replace(/\\/g, "/").replace(/^[a-z]:/, (d) => d.toUpperCase());
  return /^[A-Z]:\/$/.test(k) || k === "//" ? k : k.replace(/\/+$/, "");
}
// `rel` ("/"-separated, as Git and the panels' folder keys use) under `root`, in root's own separator.
export function under(root, rel) {
  if (!rel) return root;
  if (!winPath(root)) return `${root.endsWith("/") ? root : root + "/"}${rel}`;
  const s = sepIn(root);
  return (/[\\/]$/.test(root) ? root : root + s) + rel.replace(/[\\/]/g, s);
}
// `path` relative to `dir`, "/"-separated ("." for dir itself), or null when it is outside. Windows paths
// compare without case (drive letter and every component), the result keeps path's own spelling; POSIX
// paths compare exactly.
export function relPath(dir, path) {
  if (!dir || !path) return null;
  const d = pathKey(dir), p = pathKey(path);
  if (p === d) return ".";
  if (winPath(dir) && winPath(path)) {
    const ds = d.split("/"), ps = p.split("/");
    if (ds.at(-1) === "") ds.pop();
    if (ps.length < ds.length) return null;
    for (let i = 0; i < ds.length; i++) if (ds[i].toLowerCase() !== ps[i].toLowerCase()) return null;
    return ps.length === ds.length ? "." : ps.slice(ds.length).join("/");
  }
  const pre = d.endsWith("/") ? d : d + "/";
  return p.startsWith(pre) ? p.slice(pre.length) : null;
}
export function baseOf(p) {
  const s = String(p ?? "");
  return (winPath(s) ? s.split(/[\\/]/) : s.split("/")).filter(Boolean).pop() ?? s;
}
// The folder holding `p` (a root holds itself).
export function parentOf(p) {
  if (!winPath(p)) return p.slice(0, p.lastIndexOf("/")) || "/";
  if (isRootPath(p)) return p;
  const t = p.replace(/[\\/]+$/, ""), up = t.slice(0, Math.max(t.lastIndexOf("\\"), t.lastIndexOf("/")));
  return /^[A-Za-z]:$/.test(up) ? up + sepIn(p) : up;
}
// A Windows argument path made absolute against `cwd` (~ is `home`), "."/".." resolved, spelled as norm()
// does; null when it cannot be (a relative path without a Windows cwd, or drive-relative C:x).
function winAbs(v, cwd, home) {
  let p = v === "~" || /^~[\\/]/.test(v) ? (home ?? "~") + v.slice(1) : plainPath(v);
  cwd = plainPath(cwd);
  if (/^[\\/](?![\\/])/.test(p) && winPath(cwd) && /^[A-Za-z]:/.test(cwd)) p = cwd.slice(0, 2) + p; // \x: cwd's drive
  else if (!winPath(p)) {
    if (!winPath(cwd) || /^[A-Za-z]:(?![\\/])/.test(p)) return null; // C:x (drive-relative) is not followed
    p = `${cwd}/${p}`;
  }
  const k = p.replace(/\\/g, "/"), unc = k.startsWith("//");
  const parts = k.slice(unc ? 2 : 0).split("/"), head = unc ? parts.splice(0, 2) : parts.splice(0, 1);
  if (head.some((x) => !x)) return null;
  const rest = [];
  for (const s of parts) {
    if (!s || s === ".") continue;
    if (s === "..") rest.pop(); else rest.push(s);
  }
  return norm(`${unc ? "\\\\" + head.join("/") : head[0]}/${rest.join("/")}`);
}
export const joinPath = (dir, name) => (dir.endsWith("/") || (winPath(dir) && dir.endsWith("\\")) ? dir + name : dir + sepIn(dir) + name);

// Codex CLI processes in `ps -o pid=,args=` output (not the macOS app's bundled one).
export function codexPids(psOut) {
  const pids = [];
  for (const l of String(psOut ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)(.*)$/.exec(l);
    if (m && /(^|\/)codex$/.test(m[2]) && !/^\/Applications\//.test(m[2])) pids.push(m[1]);
  }
  return pids;
}
// Thread ids of open rollout files: lsof -Fn lines ("n<path>", macOS) or plain paths (Linux /proc fds).
export function rolloutIds(text, lsof) {
  const re = lsof ? /^n.*\/rollout-[^/]*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/
    : /^\/.*\/rollout-[^/]*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
  const out = new Set();
  for (const l of String(text ?? "").split("\n")) { const m = re.exec(l); if (m) out.add(m[1]); }
  return out;
}
