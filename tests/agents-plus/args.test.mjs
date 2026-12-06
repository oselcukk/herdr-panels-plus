// platform.js's reading of process arguments (oneShot, skipWrappers, progName) for ps, LINUX_SCRIPT and
// herdrplus-probe P lines: POSIX forms as before, and native Windows launch forms (cmd /d /s /c,
// powershell/pwsh -Command, .exe/.cmd suffixes, backslashed paths). Also localPath: which way a mode polls.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as P from "../../mods/agents-plus/platform.js";

const one = (args) => { const o = P.oneShot(args); return o && [o.cli, o.model, o.effort, o.task]; };

test("POSIX forms read as before", () => {
  assert.deepEqual(one("codex exec fix the bug"), ["codex", null, null, "fix the bug"]);
  assert.deepEqual(one("caffeinate -i codex exec -m gpt-6.2 do it"), ["codex", "gpt-6.2", null, "do it"]);
  assert.deepEqual(one("/opt/homebrew/bin/codex exec -c model_reasoning_effort=\"high\" hi"), ["codex", null, "high", "hi"]);
  assert.deepEqual(one("timeout 600 opencode run --model x/y ship"), ["opencode", "x/y", null, "ship"]);
  assert.deepEqual(one("env -u FOO A=1 claude -p --model sonnet hello\\012world"), ["claude", "sonnet", null, "hello"]);
  assert.deepEqual(one("/usr/local/bin/node /usr/local/lib/node_modules/@openai/codex/bin/codex exec x"), ["codex", null, null, "x"]);
  // npm's codex.js under node stays unread on POSIX (its native child is the row), as before.
  assert.equal(one("node /usr/local/lib/node_modules/@openai/codex/bin/codex.js exec x"), null);
  assert.equal(one("/bin/sh -c codex exec x"), null);
  assert.equal(one("-bash"), null);
  assert.equal(one("codex"), null);
  assert.equal(one("Codex exec x"), null, "POSIX names keep their case");
});

test("progName: POSIX split at / only; Windows words lose quotes, suffix and case", () => {
  assert.equal(P.progName("/usr/bin/codex"), "codex");
  assert.equal(P.progName("Codex"), "Codex");
  assert.equal(P.progName("codex.js"), "codex.js");
  assert.equal(P.progName("C:\\Program Files\\nodejs\\Codex.CMD"), "codex");
  assert.equal(P.progName("\"C:/x/codex.exe\""), "codex");
  assert.equal(P.progName("'C:\\Tools\\agy.EXE'"), "agy");
  assert.equal(P.progName("C:/Users/u/AppData/Roaming/npm/Claude"), "claude");
  assert.equal(P.progName("claude.bat"), "claude");
  assert.equal(P.progName(""), "");
  assert.equal(P.progName(undefined), "");
});

test("herdrplus-probe P args (word 0 normalised: / separators, _ for spaces, no .exe)", () => {
  assert.deepEqual(one("C:/Users/u/AppData/Roaming/npm/node_modules/@openai/codex/vendor/x86_64-pc-windows-msvc/codex/codex exec -m gpt-6.2 fix it"),
    ["codex", "gpt-6.2", null, "fix it"]);
  assert.deepEqual(one("C:/Program_Files/nodejs/node C:/Users/u/AppData/Roaming/npm/node_modules/@openai/codex/bin/codex exec do x"), ["codex", null, null, "do x"]);
  assert.deepEqual(one("C:/Users/u/.local/bin/claude -p first\\012second"), ["claude", null, null, "first"]);
  assert.deepEqual(one("C:/Tools/agy --prompt look"), ["agy", null, null, "look"]);
  assert.equal(one("C:/Program_Files/PowerShell/7/pwsh -NoLogo"), null, "an interactive shell");
  assert.equal(one("C:/WINDOWS/system32/cmd"), null);
  assert.equal(one("C:/WINDOWS/system32/conhost 0x4"), null);
});

test("cmd /d /s /c: the command after /c, quoted paths with spaces, call", () => {
  assert.deepEqual(one('C:/WINDOWS/system32/cmd /d /s /c ""C:\\Users\\u\\AppData\\Roaming\\npm\\codex.cmd" exec -m "gpt-6.2" "fix the tests""'),
    ["codex", "gpt-6.2", null, "fix the tests"]);
  assert.deepEqual(one('cmd /d /s /c ""C:\\Program Files\\nodejs\\claude.cmd" -p "hello there""'), ["claude", null, null, "hello there"]);
  assert.deepEqual(one('cmd /c call agy -p "x y"'), ["agy", null, null, "x y"]);
  assert.deepEqual(one("CMD /Q /E:ON /C opencode.exe run go"), ["opencode", null, null, "go"]);
  assert.equal(one("cmd /k"), null);
  assert.equal(one("cmd /d /s"), null);
  assert.equal(one("cmd /c dir"), null);
});

test("powershell / pwsh: parameters (prefixes too) up to -Command, call operator, -File/-EncodedCommand unread", () => {
  assert.deepEqual(one('C:/WINDOWS/System32/WindowsPowerShell/v1.0/powershell -NoProfile -ExecutionPolicy Bypass -Command codex exec "write docs"'),
    ["codex", null, null, "write docs"]);
  assert.deepEqual(one("pwsh -NoLogo -c & 'C:\\Tools\\opencode.exe' run 'ship it'"), ["opencode", null, null, "ship it"]);
  assert.deepEqual(one("pwsh -nop -Command \"&'C:\\Program Files\\Codex\\codex.exe' exec hi\""), ["codex", null, null, "hi"]);
  assert.deepEqual(one("powershell -NoP -NonI -Exec Bypass -WindowStyle Hidden -Com claude -p --model opus go"), ["claude", "opus", null, "go"]);
  assert.deepEqual(one("pwsh -wd C:\\p codex exec x"), ["codex", null, null, "x"], "a plain word starts the command");
  assert.equal(one("pwsh -File C:\\x\\run.ps1 codex exec x"), null);
  assert.equal(one("powershell -EncodedCommand ZQBjAGgAbwA="), null);
  assert.equal(one("powershell -ec ZQBjAGgAbwA="), null);
});

test("skipWrappers: Herdr's argv (one element holding cmd's whole command) is re-split in place", () => {
  const argv = ["C:\\WINDOWS\\system32\\cmd.exe", "/d", "/s", "/c", "\"C:\\Program Files\\x\\codex.cmd\" exec task"];
  const i = P.skipWrappers(argv);
  assert.equal(P.progName(argv[i]), "codex");
  assert.deepEqual(argv.slice(i + 1), ["exec", "task"]);
  const ps = ["pwsh.exe", "-NoProfile", "-Command", "& 'C:\\Tools\\agy.exe' -p 'hi'"];
  const j = P.skipWrappers(ps);
  assert.equal(P.progName(ps[j]), "agy");
  // POSIX: unchanged.
  const sh = ["caffeinate", "-i", "node", "/x/codex", "exec"];
  assert.equal(P.skipWrappers(sh), 3);
});

test("localPath / FEATURES: the helper turns native Windows into a round with every feature", () => {
  assert.deepEqual(P.localPath("macos", null), { path: "macos", features: P.FEATURES.macos });
  assert.deepEqual(P.localPath("macos", { path: "x" }), { path: "macos", features: P.FEATURES.macos }, "the helper counts only on Windows");
  assert.deepEqual(P.localPath("linux", null), { path: "round", features: P.FEATURES.linux });
  assert.deepEqual(P.localPath("windows", null), { path: "powershell", features: P.FEATURES.windows });
  assert.deepEqual(P.localPath("windows", { path: "C:/x/herdrplus-probe-x64.exe", arch: "x64" }), { path: "round", features: P.FEATURES["windows-helper"] });
  assert.equal(P.localPath(null, null), null);
  assert.ok(Object.values(P.FEATURES["windows-helper"]).every(Boolean));
  assert.deepEqual(P.FEATURES.windows, { claudeSubs: true, codexSubs: false, agySubs: false, cliRows: false, cliOrphans: false });
});
