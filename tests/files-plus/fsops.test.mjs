// node --test tests/ : files-plus menu per platform, names, references and the commands' quoting.
// The sh scripts run for real here (macOS sh) in a temp folder; the PowerShell ones run in pwsh when it is
// installed (create / rename / exists) and are parsed by PowerShell's own parser (trash / reveal).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as F from "../../mods/files-plus/fsops.js";

// Names that would run code if a path were ever pasted into a command line.
const NASTY = ["a'b", "semi;colon", "$(touch PWNED)", "back`touch PWNED`tick", "sp ace", "dq\"x", "‘curly’ ‚q‛", "$HOME", "*?[x]", "-dash", "pct%20,comma", "ünï €"];

const ids = (items) => items.map((i) => i.id);
const labels = (items) => Object.fromEntries(items.map((i) => [i.id, i.label]));
const file = { path: "/r/a.txt", kind: "file", root: "/r" };
const root = { path: "/r", kind: "root", root: "/r" };

test("macOS menu is exactly the old one", () => {
  const items = F.buildMenu(file, F.place("macos", []), true);
  assert.deepEqual(items, [
    { enabled: true, id: "send", label: "Send to agent" },
    { enabled: true, id: "copy-path", label: "Copy path", group: true },
    { enabled: true, id: "copy-relative", label: "Copy relative path" },
    { enabled: true, id: "reveal", label: "Reveal in Finder" },
    { enabled: true, id: "new-file", label: "New file…", group: true },
    { enabled: true, id: "new-folder", label: "New folder…" },
    { enabled: true, id: "rename", label: "Rename…" },
    { enabled: true, id: "trash", label: "Delete…", group: true, danger: true },
  ]);
  assert.deepEqual(ids(F.buildMenu(root, F.place("macos", []), false)), ["send", "copy-path", "reveal", "new-file", "new-folder"]);
  assert.equal(F.buildMenu(root, F.place("macos", []), false)[0].enabled, false);
  assert.deepEqual(F.place("macos").trash, { go: "Move to Trash", bin: "the Trash" });
});

test("Linux menu: Show in File Manager and Delete only with the tools", () => {
  const all = F.buildMenu(file, F.place("linux", ["gio", "dbus-send"]), true);
  assert.equal(labels(all).reveal, "Show in File Manager");
  assert.ok(ids(all).includes("trash"));
  assert.ok(ids(F.buildMenu(file, F.place("linux", ["trash-put", "xdg-open"]), true)).includes("trash"));
  const none = F.buildMenu(file, F.place("linux", []), true);
  assert.ok(!ids(none).includes("trash") && !ids(none).includes("reveal"));
  assert.ok(ids(F.buildMenu(file, F.place("linux", null), true)).includes("rename")); // probe not answered yet
  assert.equal(F.place("linux", ["gio"]).ops, "posix");
});

test("WSL menu: Linux trash, Explorer reveal through wslpath + powershell.exe", () => {
  const pl = F.place("wsl", ["gio", "wslpath", "powershell.exe"]);
  assert.equal(pl.ops, "posix");
  assert.equal(labels(F.buildMenu(file, pl, true)).reveal, "Reveal in Explorer");
  assert.deepEqual(pl.trash, { go: "Move to Trash", bin: "the Trash" });
  assert.equal(F.place("wsl", ["gio", "wslpath"]).reveal, null);
  assert.equal(F.place("wsl", ["wslpath", "powershell.exe"]).trash, null);
});

test("native Windows menu: Explorer, PowerShell ops, no Delete (the Recycle Bin cannot refuse a permanent delete)", () => {
  const pl = F.place("windows", []);
  assert.equal(pl.ops, "windows");
  const items = F.buildMenu({ path: "C:\\r\\a.txt", kind: "file", root: "C:\\r" }, pl, true);
  assert.deepEqual(ids(items), ["send", "copy-path", "copy-relative", "reveal", "new-file", "new-folder", "rename"]);
  assert.equal(labels(items).reveal, "Reveal in Explorer");
  assert.equal(pl.trash, null);
  // No PowerShell delete command is left to call.
  assert.equal(F.WIN.trash, undefined);
  assert.ok(!Object.values(F.WIN).some((f) => /VisualBasic|Remove-Item|Delete(File|Directory)/.test(f("C:\\x", "y"))));
});

test("native Windows with the helper: Delete only when its version flags name \"trash\"", () => {
  const f = { path: "C:\\r\\a.txt", kind: "file", root: "C:\\r" };
  const on = F.place("windows", [], ["trash"]);
  assert.deepEqual(on.trash, { go: "Move to Recycle Bin", bin: "the Recycle Bin", note: "If Windows cannot recycle it, Windows asks before deleting it for good." });
  assert.equal(on.ops, "windows");
  assert.deepEqual(ids(F.buildMenu(f, on, true)), ["send", "copy-path", "copy-relative", "reveal", "new-file", "new-folder", "rename", "trash"]);
  for (const flags of [[], ["reveal"], ["Trash"], null, undefined]) assert.equal(F.place("windows", [], flags).trash, null, String(flags));
  // The flags never reach another platform's menu.
  assert.deepEqual(F.place("macos", [], ["trash"]), F.place("macos", []));
  assert.deepEqual(F.place("linux", [], ["trash"]), F.place("linux", []));
  assert.deepEqual(F.place(null, [], ["trash"]), F.place(null, []));
});

test("helper version flags and trash exit codes", () => {
  assert.deepEqual(F.helperFlags("V\t1\t0.3.0\tx64\ttrash,reveal\r\nmore"), ["trash", "reveal"]);
  assert.deepEqual(F.helperFlags("V\t1\t0.3.0\tx64\n"), []);
  assert.deepEqual(F.helperFlags("nothing"), []);
  assert.deepEqual(F.helperFlags(undefined), []);
  // The "<feature> on|off" line form (helper/crates/probe/Cargo.toml: `version` prints "trash off").
  assert.deepEqual(F.helperFlags("V\t1\t0.3.0\tx64\ntrash on\n"), ["trash"]);
  assert.deepEqual(F.helperFlags("V\t1\t0.3.0\tx64\r\ntrash\ton\r\n"), ["trash"]);
  assert.deepEqual(F.helperFlags("V\t1\t0.3.0\tx64\ntrash off\n"), []);
  assert.deepEqual(F.helperFlags("V\t1\t0.3.0\tx64\ttrash\ntrash off\n"), []);
  assert.deepEqual(F.helperFlags("V\t1\t0.3.0\tx64\ntrash maybe\n"), []);
  assert.match(F.trashRefusal(2, ""), /^Not deleted: Windows would have deleted it for good without asking/);
  assert.match(F.trashRefusal(1, "locked"), /^Not deleted: the Recycle Bin refused it \(locked\)$/);
  assert.match(F.trashRefusal(4, ""), /^Deleted for good WITHOUT Windows asking/);
  assert.match(F.trashRefusal(9, ""), /code 9; nothing else was tried/);
  // Windows' own question: No (3) keeps the item and is not an error; Yes (5) deleted it for good.
  assert.deepEqual(F.trashOutcome(0, ""), { gone: true, error: null });
  assert.deepEqual(F.trashOutcome(3, "kept"), { gone: false, error: null });
  assert.deepEqual(F.trashOutcome(5, "deleted"), { gone: true, error: null });
  assert.equal(F.trashRefusal(3, ""), null);
  assert.equal(F.trashOutcome(4, "").gone, true);
  assert.equal(F.trashOutcome(2, "").gone, false);
  assert.equal(F.trashOutcome(9, "").gone, null);
});

test("wslpath output: only the line terminator goes; empty output is an error", () => {
  assert.equal(F.wslPathOut("\\\\wsl.localhost\\U\\home\\a \n"), "\\\\wsl.localhost\\U\\home\\a ");
  assert.equal(F.wslPathOut("C:\\x\\b  \r\n"), "C:\\x\\b  ");
  assert.equal(F.wslPathOut(" lead"), " lead");
  assert.throws(() => F.wslPathOut("\n"), /no Windows path/);
  assert.throws(() => F.wslPathOut(""), /no Windows path/);
});

test("another machine: file actions only, no reveal or delete", () => {
  const pl = F.place(null, ["gio", "dbus-send"]);
  assert.deepEqual(ids(F.buildMenu(file, pl, true)), ["send", "copy-path", "copy-relative", "new-file", "new-folder", "rename"]);
});

test("names", () => {
  for (const bad of ["", " ", ".", "..", "a/b", "a\\b", "a\u0000b", "a\nb"]) assert.throws(() => F.validateName(bad, false), bad);
  for (const ok of NASTY.filter((n) => !n.includes("/"))) assert.equal(F.validateName(ok, false), ok);
  for (const bad of ["a:b", "a*b", "a?b", "a<b", "a|b", "a\"b", "dot.", "space ", "CON", "nul.txt", "COM1", "lpt9.log"]) assert.throws(() => F.validateName(bad, true), bad);
  for (const ok of ["a'b", "semi;colon", "$(x)", "back`tick", "sp ace", "console.txt", "con1"]) assert.equal(F.validateName(ok, true), ok);
});

test("relative paths keep the folder's separators", () => {
  assert.equal(F.relativeNative("/r", "/r/src/a.js"), "src/a.js");
  assert.equal(F.relativeNative("C:\\r", "C:\\r\\src\\a.js"), "src\\a.js");
  assert.equal(F.relativeNative("C:\\r", "C:\\r"), ".");
  assert.equal(F.relativeNative("C:\\r", "D:\\r\\x"), null);
});

// What sh makes of a pasted reference: the words it would pass to a program.
const shWords = (text) => spawnSync("sh", ["-c", 'eval "set -- $1"; for a; do printf "%s\\0" "$a"; done', "t", text], { encoding: "utf8" }).stdout.split("\0").slice(0, -1);

test("references are sh-safe on POSIX (one word, the exact path, nothing runs)", () => {
  const dir = mkdtempSync(join(tmpdir(), "fp-ref-"));
  try {
    for (const n of NASTY) {
      const path = `/tmp/x/${n}`, text = F.referenceText(path, null, null);
      assert.ok(text.endsWith(" "));
      const words = spawnSync("sh", ["-c", 'cd "$2" && eval "set -- $1"; for a; do printf "%s\\0" "$a"; done', "t", text, dir], { encoding: "utf8" }).stdout.split("\0").slice(0, -1);
      assert.deepEqual(words, [path], n);
    }
    assert.deepEqual(readdirSync(dir), []); // no PWNED
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(F.referenceText("/r/src/a.js", "/r", null), "src/a.js ");
  assert.equal(F.referenceText("/r", "/r", null), "/r ");
  assert.deepEqual(shWords(F.referenceText("/r/a b/c'd", "/r", null)), ["a b/c'd"]);
  assert.throws(() => F.referenceText("/r/a\nb", null, null));
});

test("references for Claude Code", () => {
  assert.equal(F.referenceText("/r/src/a.js", "/r", "claude"), "@src/a.js ");
  assert.equal(F.referenceText("/r/a b.js", "/r", "claude"), '@"a b.js" ');
  assert.equal(F.referenceText("C:\\r\\src\\a.js", "C:\\r", "claude"), "@src/a.js ");
  assert.equal(F.referenceText("C:\\r\\a b.js", null, "claude"), '@"C:/r/a b.js" ');
});

test("references on native Windows use PowerShell quoting", () => {
  assert.equal(F.referenceText("C:\\r\\src\\a.js", "C:\\r", null), "src\\a.js ");
  assert.equal(F.referenceText("C:\\r\\a.js", null, null), "C:\\r\\a.js ");
  assert.equal(F.referenceText("C:\\r\\it's $x.js", null, null), "'C:\\r\\it''s $x.js' ");
  assert.equal(F.referenceText("C:\\r\\@types", "C:\\r", null), "'@types' ");
  assert.equal(F.referenceText("C:\\r\\-x", "C:\\r", null), "'-x' ");
});

test("file:// URIs for dbus-send have no comma or space left", () => {
  const uri = F.fileUri("/home/me/a,b c/ü%.txt");
  assert.equal(uri, "file:///home/me/a%2Cb%20c/%C3%BC%25.txt");
  for (const n of NASTY) assert.match(F.fileUri(`/t/${n}`), /^file:\/\/[A-Za-z0-9\-_.!~*'()/%]+$/, n);
  const args = F.showItemsArgs("/t/x,y");
  assert.equal(args[args.length - 2], "array:string:file:///t/x%2Cy");
});

// ---- the sh scripts, run for real ----
// Linux and macOS only: they run in /bin/sh with POSIX tools (fake trash programs are sh scripts made
// executable with chmod). Windows has no /bin/sh; there the PowerShell commands below are what runs.
const sh = (script, args, opts = {}) => spawnSync("/bin/sh", ["-c", script, "files-plus", ...args], { encoding: "utf8", ...opts });
const NO_SH = process.platform === "win32" && "POSIX sh scripts in /bin/sh; Windows has no /bin/sh (its PowerShell commands are tested below)";

test("sh: create / exists / rename with hostile names never clobber or run code", { skip: NO_SH }, () => {
  const dir = mkdtempSync(join(tmpdir(), "fp-sh-"));
  try {
    for (const n of NASTY) {
      const p = join(dir, n);
      assert.equal(sh(F.EXISTS_SH, [p], { cwd: dir }).status, 1, n);
      assert.equal(sh(F.CREATE_FILE_SH, [p], { cwd: dir }).status, 0, n);
      assert.equal(sh(F.EXISTS_SH, [p], { cwd: dir }).status, 0, n);
      writeFileSync(p, "keep");
      assert.notEqual(sh(F.CREATE_FILE_SH, [p], { cwd: dir }).status, 0, `no clobber ${n}`);
      const q = join(dir, `${n}.renamed`);
      assert.equal(sh(F.RENAME_SH, [p, q], { cwd: dir }).status, 0, n);
      assert.ok(!existsSync(p) && existsSync(q), n);
    }
    // Rename onto an existing name is refused and both stay.
    writeFileSync(join(dir, "x1"), "1"); writeFileSync(join(dir, "x2"), "2");
    const r = sh(F.RENAME_SH, [join(dir, "x1"), join(dir, "x2")], { cwd: dir });
    assert.notEqual(r.status, 0);
    assert.ok(existsSync(join(dir, "x1")) && existsSync(join(dir, "x2")));
    assert.ok(!readdirSync(dir).includes("PWNED"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("sh: probe lists only programs that exist", { skip: NO_SH }, () => {
  const r = sh(F.PROBE_SH, ["sh", "no-such-program-xyz"]);
  assert.equal(r.status, 0);
  assert.deepEqual(r.stdout.trim().split("\n"), ["sh"]);
});

test("Linux trash: gio first, else trash-put, else refuses; the path arrives intact; never rm", { skip: NO_SH }, () => {
  const dir = mkdtempSync(join(tmpdir(), "fp-trash-"));
  try {
    const bin = join(dir, "bin"); mkdirSync(bin);
    const log = join(dir, "log");
    // Fake trash programs that record their argv (NUL-separated) and do nothing else.
    const fake = (name) => { const f = join(bin, name); writeFileSync(f, `#!/bin/sh\nfor a; do printf '%s\\0' "$a"; done >> '${log}'\nprintf '\\n' >> '${log}'\n`); chmodSync(f, 0o755); };
    const run = (path, PATH) => sh(F.LINUX_TRASH_SH, [path], { env: { PATH }, cwd: dir });
    const target = join(dir, "$(touch PWNED) a'b;c");
    writeFileSync(target, "x");
    // No trash program: refuses, the file stays.
    const none = run(target, "/nonexistent");
    assert.equal(none.status, 1);
    assert.match(none.stderr, /No trash command/);
    assert.ok(existsSync(target));
    fake("trash-put");
    assert.equal(run(target, bin).status, 0);
    fake("gio");
    assert.equal(run(target, bin).status, 0);
    const calls = spawnSync("cat", [log], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map((l) => l.split("\0").slice(0, -1));
    assert.deepEqual(calls, [[target], ["trash", target]]); // trash-put <path>, then gio trash <path>
    assert.ok(existsSync(target)); // the fakes do not delete, and nothing else did
    assert.ok(!readdirSync(dir).includes("PWNED"));
    assert.ok(!/\brm\b/.test(F.LINUX_TRASH_SH) && !/\brm\b/.test(F.MAC_TRASH_SH));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- PowerShell ----
const pwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "1"], { encoding: "utf8" }).status === 0;

test("psQuote round-trips every hostile string through PowerShell's parser", { skip: !pwsh && "pwsh not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "fp-ps-"));
  try {
    const strings = [...NASTY, "C:\\Users\\me\\a'b", "''", "'", "’", "‘’", "`n", "$(Get-Date)", "@(1)"];
    // Each literal, parsed by PowerShell, is one single-quoted string constant equal to the input.
    const src = join(dir, "check.ps1");
    writeFileSync(src, "$errs = $null; $out = foreach ($s in (Get-Content -Raw -LiteralPath $args[0] | ConvertFrom-Json)) { $t = $null; $ast = [System.Management.Automation.Language.Parser]::ParseInput($s, [ref]$t, [ref]$errs); $c = $ast.EndBlock.Statements[0].PipelineElements[0].Expression; [pscustomobject]@{ errors = $errs.Count; type = $c.GetType().Name; quote = [string]$c.StringConstantType; value = $c.Value; statements = $ast.EndBlock.Statements.Count } }; ConvertTo-Json -InputObject @($out) -Compress");
    const input = join(dir, "in.json");
    writeFileSync(input, JSON.stringify(strings.map(F.psQuote)));
    const r = spawnSync("pwsh", ["-NoProfile", "-File", src, input], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    strings.forEach((s, i) => assert.deepEqual(got[i], { errors: 0, type: "StringConstantExpressionAst", quote: "SingleQuoted", value: s, statements: 1 }, s));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Windows scripts parse cleanly and embed the path as one literal", { skip: !pwsh && "pwsh not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "fp-psp-"));
  try {
    const p = "C:\\Users\\me\\it's ‘x’ $(evil) `b` ;rm.txt", n = "new ’name’ $(x)";
    const scripts = [F.WIN.exists(p), F.WIN.createFile(p), F.WIN.mkdir(p), F.WIN.rename(p, n), F.WIN.reveal(p)].map((s) => F.psArgs(s)[2]);
    const src = join(dir, "parse.ps1");
    writeFileSync(src, "$out = foreach ($s in (Get-Content -Raw -LiteralPath $args[0] | ConvertFrom-Json)) { $t = $null; $e = $null; $ast = [System.Management.Automation.Language.Parser]::ParseInput($s, [ref]$t, [ref]$e); [pscustomobject]@{ errors = $e.Count; sub = @($ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.SubExpressionAst] -or $x -is [System.Management.Automation.Language.ExpandableStringExpressionAst] }, $true)).Count; literals = @($ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $x.StringConstantType -eq 'SingleQuoted' }, $true) | ForEach-Object Value) } }; ConvertTo-Json -InputObject @($out) -Depth 4 -Compress");
    const input = join(dir, "in.json");
    writeFileSync(input, JSON.stringify(scripts));
    const r = spawnSync("pwsh", ["-NoProfile", "-File", src, input], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    for (const [i, got] of JSON.parse(r.stdout).entries()) {
      assert.equal(got.errors, 0, `script ${i}`);
      assert.equal(got.sub, 0, `script ${i}: no $(...) or "..." anywhere`);
      assert.ok(got.literals.includes(p), `script ${i} carries the path`);
    }
    assert.ok(JSON.parse(r.stdout)[3].literals.includes(n));
    for (const s of scripts) assert.ok(!s.includes('"'), "no double quote in a -Command script");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Windows create / exists / rename run in pwsh with hostile names", { skip: !pwsh && "pwsh not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "fp-psr-"));
  const ps = (script) => spawnSync("pwsh", F.psArgs(script), { encoding: "utf8", cwd: dir });
  try {
    // pwsh takes ~1 s to start: the hostile names that matter most to PowerShell. Windows refuses * and ? in
    // a name, so there "[x]" stands for the wildcard case (-Path would read it as a pattern).
    const names = ["a'b", "$(touch PWNED)", "back`touch PWNED`tick", "‘curly’ ‚q‛", process.platform === "win32" ? "[x]" : "*?[x]", "sp ace;x"];
    for (const n of names) {
      const p = join(dir, n);
      assert.equal(ps(F.WIN.exists(p)).status, 1, n);
      assert.equal(ps(F.WIN.createFile(p)).status, 0, n);
      assert.equal(ps(F.WIN.exists(p)).status, 0, n);
      writeFileSync(p, "keep");
      assert.notEqual(ps(F.WIN.createFile(p)).status, 0, `no clobber ${n}`);
      assert.equal(readFileSync(p, "utf8"), "keep");
      assert.equal(ps(F.WIN.rename(p, `${n}.r`)).status, 0, n);
      assert.ok(!existsSync(p) && existsSync(`${p}.r`), n);
      const d = join(dir, `d ${n}`);
      assert.equal(ps(F.WIN.mkdir(d)).status, 0, n);
      assert.notEqual(ps(F.WIN.mkdir(d)).status, 0, `mkdir twice ${n}`);
    }
    writeFileSync(join(dir, "x1"), "1"); writeFileSync(join(dir, "x2"), "2");
    assert.notEqual(ps(F.WIN.rename(join(dir, "x1"), "x2")).status, 0);
    assert.ok(existsSync(join(dir, "x1")));
    assert.ok(!readdirSync(dir).includes("PWNED"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
