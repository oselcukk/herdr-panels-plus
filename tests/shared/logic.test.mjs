// node --test tests/ : pure path and platform rules shared by files-plus and changes-plus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as L from "../../mods/files-plus/logic.js";

const repo = fileURLToPath(new URL("../../", import.meta.url));

test("logic.js and project.js are byte-identical in both mods", () => {
  for (const f of ["logic.js", "project.js"]) {
    assert.ok(readFileSync(`${repo}mods/files-plus/${f}`).equals(readFileSync(`${repo}mods/changes-plus/${f}`)), f);
  }
});

test("hostKind: WSL counts as Linux-like, native Windows apart", () => {
  assert.equal(L.hostKind("macos"), "macos");
  assert.equal(L.hostKind("linux"), "linux");
  assert.equal(L.hostKind("linux", "Ubuntu"), "linux"); // wsl is a Windows-only field
  assert.equal(L.hostKind("windows", "Ubuntu"), "wsl");
  assert.equal(L.hostKind("windows", undefined), "windows");
  assert.equal(L.hostKind("windows", ""), "windows");
  assert.equal(L.hostKind(undefined), null);
});

test("winPath: drives and UNC only; /mnt/c and // are POSIX", () => {
  for (const p of ["C:\\Users\\x", "c:/Users/x", "D:", "C:\\", "\\\\srv\\share\\x"]) assert.ok(L.winPath(p), p);
  for (const p of ["/mnt/c/Users/x", "/", "//srv/share", "relative\\x", "C", "", null]) assert.ok(!L.winPath(p), String(p));
});

test("POSIX paths behave as before (macOS unchanged)", () => {
  assert.equal(L.parentOf("/a/b/c.txt"), "/a/b");
  assert.equal(L.parentOf("/a"), "/");
  assert.equal(L.baseOf("/a/b/c.txt"), "c.txt");
  assert.equal(L.baseOf("/a/b/"), "b");
  assert.equal(L.joinPath("/a/b", "n"), "/a/b/n");
  assert.equal(L.joinPath("/", "n"), "/n");
  assert.equal(L.under("/repo", "src/a.js"), "/repo/src/a.js");
  assert.equal(L.under("/", "etc"), "/etc");
  assert.equal(L.relPath("/repo", "/repo/src/a.js"), "src/a.js");
  assert.equal(L.relPath("/repo", "/repo"), ".");
  assert.equal(L.relPath("/repo", "/repository/x"), null);
  assert.equal(L.relPath("/", "/etc/x"), "etc/x");
  assert.equal(L.pathKey("/a/b/"), "/a/b/"); // identity on POSIX
  assert.ok(L.isAbsPath("/x") && !L.isAbsPath("x"));
  assert.ok(L.isRootPath("/") && !L.isRootPath("/a"));
});

test("WSL /mnt/c paths are plain Linux paths", () => {
  assert.equal(L.parentOf("/mnt/c/Users/me/a b.txt"), "/mnt/c/Users/me");
  assert.equal(L.joinPath("/mnt/c/Users", "me"), "/mnt/c/Users/me");
  assert.equal(L.relPath("/mnt/c/repo", "/mnt/c/repo/x/y"), "x/y");
});

test("Windows drive paths with \\ and /", () => {
  assert.equal(L.parentOf("C:\\Users\\x\\a.txt"), "C:\\Users\\x");
  assert.equal(L.parentOf("C:\\Users"), "C:\\");
  assert.equal(L.parentOf("C:\\"), "C:\\");
  assert.equal(L.parentOf("C:/Users/x"), "C:/Users");
  assert.equal(L.parentOf("C:/Users"), "C:/");
  assert.equal(L.baseOf("C:\\Users\\x\\a.txt"), "a.txt");
  assert.equal(L.baseOf("C:/Users/x/"), "x");
  assert.equal(L.joinPath("C:\\Users\\x", "n"), "C:\\Users\\x\\n");
  assert.equal(L.joinPath("C:\\", "n"), "C:\\n");
  assert.equal(L.joinPath("C:/Users", "n"), "C:/Users/n");
  // A panel's folder keys are "/"-separated; the full path takes the root's separator.
  assert.equal(L.under("C:\\repo", "src/a.js"), "C:\\repo\\src\\a.js");
  assert.equal(L.under("C:/repo", "src/a.js"), "C:/repo/src/a.js");
  assert.equal(L.under("C:\\", "a"), "C:\\a");
  assert.ok(L.isAbsPath("C:\\x") && L.isRootPath("C:\\") && L.isRootPath("C:") && !L.isRootPath("C:\\x"));
});

test("Windows: Git's C:/ root and the shell's C:\\ cwd are the same place", () => {
  assert.equal(L.pathKey("c:\\Repo\\src\\"), "C:/Repo/src");
  assert.equal(L.pathKey(L.under("C:/Repo", "src/a.js")), L.pathKey(L.under("C:\\Repo", "src/a.js")));
  assert.equal(L.relPath("C:\\Repo", "C:/Repo/src/a.js"), "src/a.js");
  assert.equal(L.relPath("c:\\Repo", "C:\\Repo"), ".");
  assert.equal(L.relPath("C:\\Repo", "C:\\Repository\\x"), null);
  assert.equal(L.relPath("C:\\", "C:\\x\\y"), "x/y");
});

test("UNC paths", () => {
  assert.equal(L.parentOf("\\\\srv\\share\\dir\\f.txt"), "\\\\srv\\share\\dir");
  assert.equal(L.parentOf("\\\\srv\\share\\dir"), "\\\\srv\\share");
  assert.equal(L.parentOf("\\\\srv\\share"), "\\\\srv\\share");
  assert.ok(L.isRootPath("\\\\srv\\share") && L.isRootPath("\\\\srv\\share\\"));
  assert.equal(L.joinPath("\\\\srv\\share", "n"), "\\\\srv\\share\\n");
  assert.equal(L.relPath("\\\\srv\\share\\repo", "\\\\srv\\share\\repo\\a\\b"), "a/b");
});

test("codex processes and open rollouts: lsof (macOS) and /proc readlink (Linux)", () => {
  const ps = "  101 /usr/local/bin/codex --yolo\n  102 /Applications/Codex.app/Contents/Resources/codex app\n 103 codex\n 104 /usr/bin/node codex.js\n";
  assert.deepEqual(L.codexPids(ps), ["101", "103"]);
  const id = "0199aaaa-bbbb-cccc-dddd-eeeeffff0000";
  const lsof = `p101\nn/Users/me/.codex/sessions/2026/12/06/rollout-2026-12-06T01-02-03-${id}.jsonl\nn/dev/null\n`;
  assert.deepEqual([...L.rolloutIds(lsof, true)], [id]);
  const proc = `/home/me/.codex/sessions/2026/12/06/rollout-2026-12-06T01-02-03-${id}.jsonl\n/dev/pts/1\nsocket:[123]\n`;
  assert.deepEqual([...L.rolloutIds(proc, false)], [id]);
  assert.equal(L.rolloutIds(proc, true).size, 0); // the formats are not mixed up
});

test("project rules are unchanged on POSIX", () => {
  assert.deepEqual(L.addDirs(["claude", "--add-dir", "../x", "~/y", "--add-dir=/z"], "/w/v", "/home/me"), ["/w/x", "/home/me/y", "/z"]);
  assert.deepEqual(L.background(["/home/me", "/", "/w/v/", "/w/v"], "/home/me"), ["/w/v"]);
  assert.deepEqual(L.chosen("/w", null, null), { cwd: "/w", tab: "open", two: false });
});

test("relPath: Windows paths compare without case and keep the path's spelling; POSIX stays exact", () => {
  assert.equal(L.relPath("C:/Repo", "c:/repo/src/a.js"), "src/a.js");
  assert.equal(L.relPath("C:\\Repo", "c:\\REPO\\Src\\A.js"), "Src/A.js");
  assert.equal(L.relPath("c:\\repo\\", "C:\\Repo"), ".");
  assert.equal(L.relPath("C:\\REPO", "c:\\repository\\x"), null);
  assert.equal(L.relPath("C:\\", "c:\\Users\\X"), "Users/X");
  assert.equal(L.relPath("D:\\Repo", "C:\\Repo\\x"), null);
  assert.equal(L.relPath("\\\\Srv\\Share", "\\\\srv\\SHARE\\Dir\\f"), "Dir/f");
  assert.equal(L.relPath("C:\\Repo", "/c/repo/x"), null);
  assert.equal(L.relPath("/Repo", "/repo/src"), null);
  assert.equal(L.relPath("/repo", "/Repo"), null);
});

// ---- Project rules on Windows paths (native Windows with the helper) ----

test("inside: Windows paths without case and with either separator; POSIX exact", () => {
  assert.ok(L.inside("C:/Repo/src/a.rs", "c:\\repo"));
  assert.ok(L.inside("c:\\REPO", "C:/Repo/"));
  assert.ok(L.inside("C:/x/y", "C:\\"));
  assert.ok(!L.inside("C:/Repository/a", "C:\\Repo"));
  assert.ok(!L.inside("D:/Repo/a", "C:\\Repo"));
  assert.ok(L.inside("\\\\srv\\share\\Repo\\a", "\\\\SRV\\share\\repo"));
  // POSIX unchanged: exact, case matters, "/" is everything.
  assert.ok(L.inside("/a/b", "/a") && L.inside("/a", "/a") && L.inside("/a/b", "/"));
  assert.ok(!L.inside("/A/b", "/a") && !L.inside("/ab", "/a") && !L.inside("", "/a") && !L.inside("/a", null));
});

test("samePath: Windows without case or separator differences; POSIX strict", () => {
  assert.ok(L.samePath("C:/Code/App", "c:\\code\\APP"));
  assert.ok(L.samePath("C:\\x\\", "c:/X"));
  assert.ok(!L.samePath("C:\\x", "D:\\x"));
  assert.ok(L.samePath("/a", "/a") && !L.samePath("/a", "/A") && !L.samePath("/a/", "/a"));
  assert.ok(!L.samePath("C:\\x", "/x"));
});

test("background: Windows drive and share roots and the home folder (any case) never count", () => {
  assert.deepEqual(L.background(["C:\\", "c:/Users/Me", "C:\\Users\\me\\launch\\", "C:/Users/me/launch", "\\\\srv\\share", "D:"], "C:\\Users\\me"),
    ["C:\\Users\\me\\launch"]);
  assert.deepEqual(L.background(["C:\\Work"], "C:\\Users\\me"), ["C:\\Work"]);
});

test("candidates: Windows absolute edits count, relative ones do not; background matched without case", () => {
  const bg = ["C:\\Users\\me\\launch"];
  const e = [
    { ts: "1", path: "D:/Work/Repo/a.rs" }, { ts: "2", path: "c:/users/ME/Launch/notes.md" },
    { ts: "3", path: "rel/x.rs" }, { ts: "4", path: "\\\\srv\\share\\r\\x" }, { ts: "5", path: "C:x" },
  ];
  assert.deepEqual(L.candidates(e, bg).map((x) => x.ts), ["1", "4"]);
  // POSIX: as before, only "/…" paths.
  assert.deepEqual(L.candidates([{ ts: "1", path: "/r/a" }, { ts: "2", path: "r/a" }, { ts: "3", path: "/w/v/x" }], ["/w/v"]).map((x) => x.ts), ["1"]);
});

test("advance / project / chosen on Windows: roots in one spelling, compared without case", () => {
  const bg = ["C:\\Users\\me\\launch"];
  let best = L.advance(null, [{ ts: "1", path: "D:/Work/Repo/a.rs", root: "D:/Work/Repo" }], bg);
  assert.deepEqual(best, { ts: "1", root: "D:\\Work\\Repo" });
  // A repo that is the background itself (other case) does not move it.
  best = L.advance(best, [{ ts: "2", path: "C:/Users/me/Launch2/x", root: "c:/users/me/launch" }], bg);
  assert.deepEqual(best, { ts: "1", root: "D:\\Work\\Repo" });
  assert.equal(L.project(best, [], bg, "C:\\Users\\me\\launch"), "D:\\Work\\Repo");
  // The project is the opening folder (other spelling): none.
  assert.equal(L.project({ ts: "1", root: "C:\\Users\\me\\launch" }, [], [], "c:/users/me/LAUNCH/"), null);
  // --add-dir roots outside the background.
  assert.equal(L.project(null, ["C:/Users/me/launch/sub", "E:/Other"], bg, "C:\\Users\\me\\launch"), "E:\\Other");
  assert.deepEqual(L.chosen("C:\\Repo", "c:/repo", null), { cwd: "C:\\Repo", tab: "open", two: false });
  assert.deepEqual(L.chosen("C:\\Launch", "D:\\Work\\Repo", null), { cwd: "D:\\Work\\Repo", tab: "project", two: true });
});

test("addDirs on Windows: drive, ~, relative with .., drive-rooted, UNC; drive-relative C:x is skipped", () => {
  const home = "C:\\Users\\me", cwd = "C:\\w\\v";
  assert.deepEqual(L.addDirs(["claude", "--add-dir", "..\\x", "~\\y", "D:/z/./q/..", "\\top", "\\\\srv\\share\\r\\..\\s", "C:rel", "--add-dir=~", "--add-dir=c:\\"], cwd, home),
    ["C:\\w\\x", "C:\\Users\\me\\y", "D:\\z", "C:\\top", "\\\\srv\\share\\s", "C:\\Users\\me", "C:\\"]);
  assert.deepEqual(L.addDirs(["claude", "--add-dir", "sub dir/a"], "c:/Work", home), ["C:\\Work\\sub dir\\a"]);
  // POSIX unchanged (no Windows cwd or home).
  assert.deepEqual(L.addDirs(["claude", "--add-dir", "C:\\x"], "/w", "/home/me"), ["/w/C:\\x"]);
});

test("extended-length prefixes: \\\\?\\D:\\x is D:\\x, \\\\?\\UNC\\srv\\share is \\\\srv\\share (Codex's cwd on Windows)", () => {
  assert.equal(L.plainPath("\\\\?\\D:\\a\\proj"), "D:\\a\\proj");
  assert.equal(L.plainPath("\\\\?\\d:\\"), "d:\\");
  assert.equal(L.plainPath("\\\\?\\UNC\\srv\\share\\x"), "\\\\srv\\share\\x");
  assert.equal(L.plainPath("\\\\?\\unc\\srv\\share"), "\\\\srv\\share");
  assert.equal(L.plainPath("\\\\.\\C:\\x"), "C:\\x");
  assert.equal(L.plainPath("//?/D:/a"), "D:/a");
  // Nothing else changes.
  for (const p of ["D:\\a", "\\\\srv\\share", "/home/u/p", "/mnt/c/x", "", null, undefined, "\\\\?\\Volume{1234}\\x"]) assert.equal(L.plainPath(p), p);
  // Every comparison sees through the prefix, either side, any case.
  assert.equal(L.pathKey("\\\\?\\d:\\a\\proj\\"), "D:/a/proj");
  assert.ok(L.samePath("\\\\?\\D:\\a\\Proj", "d:\\A\\proj"));
  assert.ok(L.samePath("\\\\?\\UNC\\srv\\share\\x", "\\\\SRV\\share\\x"));
  assert.ok(!L.samePath("\\\\?\\D:\\a", "D:\\b"));
  assert.ok(L.inside("D:\\a\\proj\\src\\x.js", "\\\\?\\D:\\a\\proj"));
  assert.ok(L.inside("\\\\?\\D:\\a\\proj\\src", "D:\\A\\proj"));
  assert.equal(L.relPath("\\\\?\\D:\\a", "D:\\a\\b\\c"), "b/c");
  assert.equal(L.relPath("\\\\?\\UNC\\srv\\share", "\\\\srv\\share\\b"), "b");
  assert.ok(L.isRootPath("\\\\?\\D:\\") && L.isRootPath("\\\\?\\UNC\\srv\\share") && !L.isRootPath("\\\\?\\D:\\a"));
  // A relative --add-dir against a prefixed cwd resolves to the plain spelling.
  assert.deepEqual(L.addDirs(["claude", "--add-dir", "..\\lib"], "\\\\?\\D:\\a\\proj", "C:\\Users\\me"), ["D:\\a\\lib"]);
  assert.deepEqual(L.addDirs(["claude", "--add-dir=\\\\?\\D:\\x"], "D:\\a", "C:\\Users\\me"), ["D:\\x"]);
  // POSIX comparisons stay exact.
  assert.ok(!L.samePath("/a/b", "/A/b"));
});
