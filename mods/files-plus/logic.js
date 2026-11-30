// files-plus / changes-plus: pure rules for the "Project" tab (no host calls; node can import this for tests).
// Kept byte-identical in mods/files-plus/ and mods/changes-plus/: a mod cannot import from another mod's folder.

// `child` lies inside `dir` (or is it).
export const inside = (child, dir) => Boolean(child && dir) && (child === dir || child.startsWith(dir.endsWith("/") ? dir : dir + "/"));

const norm = (p) => p.replace(/\/+$/, "") || "/";

// Every `--add-dir <path>` / `--add-dir=<path>` in an argv, made absolute against `cwd` (~ is `home`).
export function addDirs(argv, cwd, home) {
  const out = [];
  const take = (v) => {
    if (!v) return;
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
export const background = (dirs, home) => [...new Set(dirs.filter(Boolean).map(norm))].filter((d) => d !== "/" && d !== norm(home ?? "/"));

// Edits ({ts, path}) that may decide the project: outside every background folder.
export const candidates = (edits, bg) => edits.filter((e) => e.path?.startsWith("/") && !bg.some((d) => inside(e.path, d)));

// Sticky choice. `best` is {ts, root} of the newest edit that landed in a git repo outside the background
// (or null); `edits` are new edits with their git roots resolved (`root` null: not in a repo). Returns
// the new best. Edits in the background or outside any repo never change it; neither does an older edit.
export function advance(best, edits, bg) {
  let next = best;
  for (const e of edits) {
    if (!e.root || bg.some((d) => inside(e.path, d)) || bg.includes(norm(e.root))) continue;
    if (!next || (e.ts ?? "") >= (next.ts ?? "")) next = { ts: e.ts ?? "", root: norm(e.root) };
  }
  return next;
}

// The project for a terminal: the newest repo edit outside the background, else its first --add-dir repo
// outside the background, else none. Never the opening folder itself.
export function project(best, addRoots, bg, open) {
  const pick = best?.root ?? addRoots.find((r) => r && !bg.some((d) => inside(r, d) || inside(d, r)));
  return pick && norm(pick) !== norm(open ?? "") ? norm(pick) : null;
}

// Which folder the panels show for a terminal: its project unless the person picked "open" for this
// very project (a new project drops an old pick).
export function chosen(open, proj, pick) {
  if (!proj || norm(proj) === norm(open ?? "")) return { cwd: open, tab: "open", two: false };
  const tab = pick && pick.project === proj && pick.tab === "open" ? "open" : "project";
  return { cwd: tab === "open" ? open : proj, tab, two: true };
}
