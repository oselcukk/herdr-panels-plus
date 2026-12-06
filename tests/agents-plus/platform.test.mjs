// Unit tests for mods/agents-plus/platform.js: mode selection, paths, the shared parsers and the scripts' text.
// Run: node --test tests/agents-plus
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as P from "../../mods/agents-plus/platform.js";

const has = (cmd, args) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const PWSH = has("pwsh", ["-NoProfile", "-Command", "exit 0"]) ? "pwsh" : null;

test("hostMode: macOS, Linux, WSL counts as Linux, native Windows, unknown", () => {
  assert.equal(P.hostMode({ platform: "macos" }, {}), "macos");
  assert.equal(P.hostMode({ platform: "linux" }, {}), "linux");
  assert.equal(P.hostMode({ platform: "linux" }, { wsl: "Ubuntu" }), "linux");
  assert.equal(P.hostMode({ platform: "windows" }, { wsl: "Ubuntu-24.04" }), "linux");
  assert.equal(P.hostMode({ platform: "windows" }, {}), "windows");
  assert.equal(P.hostMode({ platform: "windows" }, { wsl: "" }), "windows");
  assert.equal(P.hostMode({ platform: "windows" }, null), "windows");
  assert.equal(P.hostMode(null, null), null);
  assert.equal(P.hostMode(undefined, { wsl: "Ubuntu" }), null);
});

test("FEATURES: native Windows keeps Claude sub-agents, drops what needs lsof/ps", () => {
  assert.deepEqual(P.FEATURES.windows, { claudeSubs: true, codexSubs: false, agySubs: false, cliRows: false, cliOrphans: false });
  for (const m of ["macos", "linux"]) assert.ok(Object.values(P.FEATURES[m]).every(Boolean), m);
});

test("slugOf: Claude Code's project folder name on every platform", () => {
  assert.equal(P.slugOf("/Users/a/my proj"), "-Users-a-my-proj");
  assert.equal(P.slugOf("/home/u/x.y_z"), "-home-u-x-y-z");
  assert.equal(P.slugOf("C:\\Users\\a\\proj"), "C--Users-a-proj");
  assert.equal(P.slugOf("C:/Users/a/proj"), "C--Users-a-proj");
  assert.equal(P.slugOf(null), "");
});

test("configDir: CLAUDE_CONFIG_DIR / CODEX_HOME as Herdr reads them", () => {
  assert.equal(P.configDir("", "C:\\Users\\a", ".claude"), "C:\\Users\\a/.claude");
  assert.equal(P.configDir(null, "/home/u", ".claude"), "/home/u/.claude");
  assert.equal(P.configDir("  ", "/home/u", ".codex"), "/home/u/.codex");
  assert.equal(P.configDir("~", "/home/u", ".claude"), "/home/u");
  assert.equal(P.configDir("~/cfg/claude", "/home/u", ".claude"), "/home/u/cfg/claude");
  assert.equal(P.configDir("~\\cfg", "C:\\Users\\a", ".claude"), "C:\\Users\\a/cfg");
  assert.equal(P.configDir("D:\\claude\\", "C:\\Users\\a", ".claude"), "D:\\claude");
  assert.equal(P.configDir("/opt/claude/", "/home/u", ".claude"), "/opt/claude");
  assert.equal(P.configDir("/", "/home/u", ".claude"), "/");
});

test("watchHits: POSIX paths as before; Windows backslashes only with win", () => {
  const root = "/Users/a/.claude/projects/-p";
  assert.deepEqual(P.watchHits([root], root, "s1"), { all: true, subs: true, notes: true });
  assert.deepEqual(P.watchHits([`${root}/`], root, "s1"), { all: true, subs: true, notes: true });
  assert.deepEqual(P.watchHits([`${root}/s1/subagents/agent-a.jsonl`], root, "s1"), { all: false, subs: true, notes: false });
  assert.deepEqual(P.watchHits([`${root}/s1.jsonl`], root, "s1"), { all: false, subs: false, notes: true });
  assert.deepEqual(P.watchHits([`${root}/s2.jsonl`], root, "s1"), { all: false, subs: false, notes: false });
  assert.deepEqual(P.watchHits([], root, "s1"), { all: false, subs: false, notes: false });
  const wroot = "C:\\Users\\a/.claude/projects/C--p";
  const wpaths = ["C:\\Users\\a\\.claude\\projects\\C--p\\s1\\subagents\\agent-a.meta.json", "C:\\Users\\a\\.claude\\projects\\C--p\\s1.jsonl"];
  assert.deepEqual(P.watchHits(wpaths, wroot, "s1", true), { all: false, subs: true, notes: true });
  assert.deepEqual(P.watchHits(["C:\\Users\\a\\.claude\\projects\\C--p"], wroot, "s1", true), { all: true, subs: true, notes: true });
  // Without win nothing is rewritten (macOS unchanged).
  assert.deepEqual(P.watchHits(wpaths, wroot, "s1", false), { all: false, subs: false, notes: false });
});

test("parseSubs: tab lines, LF or CRLF, bad JSON skipped, oldest first", () => {
  const out = 'agent-b\t200 300\t{"agentType":"x","description":"two"}\r\n'
    + 'agent-a\t100 150\t{"agentType":"y","model":"opus"}\r\n'
    + 'agent-c\t\t{"agentType":"z"}\n'
    + 'agent-bad\t1 2\t{nope\n\n';
  const l = P.parseSubs(out);
  assert.deepEqual(l.map((x) => x.id), ["agent-c", "agent-a", "agent-b"]);
  assert.deepEqual(l[1], { agentType: "y", model: "opus", id: "agent-a", start: 100000, end: 150000 });
  assert.equal(l[0].start, null);
  assert.equal(l[0].end, null);
  assert.deepEqual(P.parseSubs(""), []);
  assert.deepEqual(P.parseSubs(null), []);
});

test("applyNotes: RESET, newest status per task, OFF adds bytes read", () => {
  const inf = { notesOff: 10, notes: new Map([["old", { status: "running", at: 1 }]]) };
  P.applyNotes(inf, "RESET\r\nt1\tcompleted\t2026-12-01T10:00:00Z\r\nt1\trunning\t2026-12-01T09:00:00Z\r\nt2\tkilled\t\r\nOFF\t192\r\n");
  assert.equal(inf.notesOff, 192);
  assert.deepEqual([...inf.notes], [["t1", { status: "completed", at: Date.parse("2026-12-01T10:00:00Z") }], ["t2", { status: "killed", at: 0 }]]);
  assert.equal(inf.notesSig, `t1completed${Date.parse("2026-12-01T10:00:00Z")},t2killed0`);
  P.applyNotes(inf, "OFF\t8\n");
  assert.equal(inf.notesOff, 200);
});

test("lastAssistantModel: last real assistant turn, <synthetic> and broken lines skipped", () => {
  const t = [
    '{"type":"assistant","message":{"model":"claude-sonnet-5"}}',
    '{"type":"assistant","message":{"model":"claude-opus-5-5"}}',
    '{"type":"user","message":"assistant"}',
    '{"type":"assistant","message":{"model":"<synthetic>"}}',
    '{"type":"assist',
  ].join("\n");
  assert.equal(P.lastAssistantModel(t), "claude-opus-5-5");
  assert.equal(P.lastAssistantModel(""), null);
  assert.equal(P.lastAssistantModel('ant","message":{"model":"x"}}\n'), null);
});

test("etimeMs: ps elapsed time forms", () => {
  assert.equal(P.etimeMs("05:07"), (5 * 60 + 7) * 1000);
  assert.equal(P.etimeMs("01:05:07"), (3600 + 5 * 60 + 7) * 1000);
  assert.equal(P.etimeMs("2-01:05:07"), ((2 * 24 + 1) * 3600 + 5 * 60 + 7) * 1000);
  assert.equal(P.etimeMs("junk"), 0);
});

// A LINUX_SCRIPT round shaped like the VPS one (tags, tabs, field order), with made-up values.
const SID = "8564702f-0ac0-41cb-81df-fc3e391e5d56";
const ROUND = [
  "P   100     1   01:00 -bash",
  "P   200   100   00:30 claude --model opus",
  "P   300   200   00:10 codex exec -m gpt-6.2 do it",
  `C\t200\t{"pid":200,"sessionId":"${SID}","cwd":"/home/u/p","startedAt":1}`,
  `C\t999\t{"pid":999}`,
  'K\tcodex\tmodel = "gpt-6.2-astra"',
  'K\tagy\t{"model":"gemini-3.8-flash"}',
  `A\t${SID}\tagent-b\t1796513196 1796513973\t{"agentType":"pheidias-worker",\t"description":"two"}`,
  `A\t${SID}\tagent-a\t1796513000 1796513100\t{"agentType":"Explore","description":"one"}`,
  `Z\t${SID}`,
  "Z\tother-sid",
  `R\t${SID}`,
  `N\t${SID}\tb\tcompleted\t2026-12-01T10:00:00Z`,
  `N\t${SID}\tc\t\t2026-12-01T10:00:00Z`,
  `O\t${SID}\t846380`,
  `M\t${SID}\tclaude-opus-5-5`,
  `M\tother-sid\t`,
  "E\t300\tt7",
  "E\t301\t",
  "F\t11111111-2222-3333-4444-555555555555",
  "F\tnot-a-uuid",
  'Q\t[{"id":"11111111-2222-3333-4444-555555555555","name":"x","parent":null}]',
  "W\t/home/u/.codex/sessions/r.jsonl\t1796513000\t\"type\":\"task_complete\"",
  "D\t400\taaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  "G\taaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\t1796513000 1796513050",
  'S\taaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\t{"conversationId":"ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee","subagentDescriptor":{"role":"r"}}',
  "U\tffffffff-bbbb-cccc-dddd-eeeeeeeeeeee\t1796513060",
  "T\tffffffff-bbbb-cccc-dddd-eeeeeeeeeeee\t{\"type\":\"USER_INPUT\",\"content\":\"a\tb\"}",
  "T\tsomeone-else\tignored",
  "",
].join("\n");

test("parseRound: every tag of a LINUX_SCRIPT round", () => {
  const g = P.parseRound(ROUND, 1_000_000_000);
  assert.equal(g.procs.size, 3);
  assert.deepEqual(g.procs.get(300), { pid: 300, ppid: 200, start: 1_000_000_000 - 10000, args: "codex exec -m gpt-6.2 do it" });
  assert.deepEqual(g.kids.get(100), [200]);
  assert.deepEqual([...g.sessions.keys()], [200]);
  assert.deepEqual(g.cfg, { codex: "gpt-6.2-astra", agy: "gemini-3.8-flash" });
  assert.deepEqual(g.subs.get(SID).map((s) => s.id), ["agent-a", "agent-b"]);
  // A tab between JSON tokens survives the split on tabs.
  assert.equal(g.subs.get(SID)[1].description, "two");
  assert.equal(g.subs.get(SID)[1].start, 1796513196000);
  assert.deepEqual(g.subs.get("other-sid"), []);
  assert.deepEqual(g.notes.get(SID), [{ t: "R" }, { t: "N", id: "b", status: "completed", ts: "2026-12-01T10:00:00Z" }, { t: "O", n: 846380 }]);
  assert.equal(g.models.get(SID), "claude-opus-5-5");
  assert.equal(g.models.has("other-sid"), false);
  assert.deepEqual([...g.env], [[300, "t7"], [301, ""]]);
  assert.deepEqual([...g.open], ["11111111-2222-3333-4444-555555555555"]);
  assert.equal(g.rows.length, 1);
  assert.deepEqual(g.st.get("/home/u/.codex/sessions/r.jsonl"), { end: 1796513000000, running: false });
  assert.deepEqual([...g.dpids.get(400)], ["aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"]);
  assert.deepEqual(g.times.get("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), { start: 1796513000000, end: 1796513050000 });
  assert.equal(g.recs[0].parent, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.deepEqual(g.tails.get("ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee").lines, ['{"type":"USER_INPUT","content":"a\tb"}']);
});

test("parseRound: empty or junk output gives empty state", () => {
  const g = P.parseRound("");
  assert.equal(g.procs.size + g.sessions.size + g.subs.size + g.notes.size, 0);
  assert.deepEqual(g.cfg, {});
  const j = P.parseRound("C\t1\t{bad\nQ\t[bad\nA\ts\tid\t1 2\t{bad\n");
  assert.equal(j.sessions.size, 0);
  assert.deepEqual(j.rows, []);
  assert.equal(j.subs.size, 0);
});

test("applyNoteEvents: in printed order, as the old inline parser did", () => {
  const inf = { notesOff: 500, notes: new Map([["x", { status: "running", at: 5 }]]) };
  P.applyNoteEvents(inf, P.parseRound(ROUND).notes.get(SID));
  assert.equal(inf.notesOff, 846380);
  assert.deepEqual([...inf.notes.keys()], ["b"]);
  const inf2 = { notes: new Map() };
  P.applyNoteEvents(inf2, [{ t: "O", n: 7 }, { t: "N", id: "a", status: "running", ts: "" }]);
  assert.equal(inf2.notesOff, 7);
  assert.equal(P.notesSig(inf2), "arunning0");
});

test("psQuote / psArgv: single-quoted literals, curly quotes doubled", () => {
  assert.equal(P.psQuote("C:\\a b\\it's"), "'C:\\a b\\it''s'");
  assert.equal(P.psQuote("‘x’"), "'‘‘x’’'");
  const a = P.psArgv("param($a) 1", ["x y", "z"]);
  assert.deepEqual(a.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.ok(a[3].startsWith("[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($a) 1 } 'x y' 'z'"));
});

test("Windows scripts: no double quote, no newline, no case-folded variable clash", () => {
  for (const [name, s] of Object.entries({ WIN_SUBS: P.WIN_SUBS, WIN_NOTES: P.WIN_NOTES, WIN_TAIL: P.WIN_TAIL, WIN_SESSIONS: P.WIN_SESSIONS, WIN_ENV: P.WIN_ENV, WIN_ALIVE: P.WIN_ALIVE })) {
    assert.ok(!s.includes('"'), `${name} has a double quote`);
    assert.ok(!/[\r\n]/.test(s), `${name} has a newline`);
    assert.ok(!s.includes("${"), `${name} has an unexpanded template`);
    // PowerShell variables ignore case: two spellings of one name are one variable.
    const names = new Map();
    for (const [, v] of s.matchAll(/\$([A-Za-z_]\w*)/g)) {
      const k = v.toLowerCase();
      if (["true", "false", "null"].includes(k)) continue;
      if (names.has(k)) assert.equal(names.get(k), v, `${name}: $${names.get(k)} and $${v} are one variable`);
      else names.set(k, v);
    }
  }
});

test("parseAlive: complete answers only", () => {
  assert.deepEqual([...P.parseAlive("100\r\n200\r\nOK\r\n")], [100, 200]);
  assert.deepEqual([...P.parseAlive("OK\n")], []);
  assert.equal(P.parseAlive("100\n"), null);
  assert.equal(P.parseAlive(""), null);
  assert.equal(P.parseAlive(null), null);
});

test("WIN_ALIVE under pwsh: running pids listed, gone ones skipped, always OK", { skip: !PWSH && "pwsh not installed" }, () => {
  const ps = (args) => execFileSync(PWSH, P.psArgv(P.WIN_ALIVE, args), { encoding: "utf8" });
  const dead = 999999;
  assert.deepEqual([...P.parseAlive(ps([`${process.pid} ${dead}`]))], [process.pid]);
  assert.deepEqual([...P.parseAlive(ps([String(dead)]))], []);
  assert.deepEqual([...P.parseAlive(ps([""]))], []);
});

test("parseSessionPids", () => {
  assert.deepEqual(P.parseSessionPids("100\t200\r\n100\t300\n\njunk\n"), [200, 300]);
  assert.deepEqual(P.parseSessionPids(null), []);
});

test("LINUX_SCRIPT: valid sh; CLAUDE_CONFIG_DIR/CODEX_HOME as Herdr reads them", () => {
  execFileSync("sh", ["-n", "-c", P.LINUX_SCRIPT]);
  const head = P.LINUX_SCRIPT.split("\n").slice(0, 2).join("\n") + '\nprintf "%s|%s" "$C" "$X"';
  const run = (env) => execFileSync("sh", ["-c", head], { env: { PATH: process.env.PATH, HOME: "/h", ...env }, encoding: "utf8" });
  assert.equal(run({}), "/h/.claude|/h/.codex");
  assert.equal(run({ CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" }), "/h/.claude|/h/.codex");
  assert.equal(run({ CLAUDE_CONFIG_DIR: "/opt/c", CODEX_HOME: "~/cx" }), "/opt/c|/h/cx");
  assert.equal(run({ CLAUDE_CONFIG_DIR: "~" }), "/h|/h/.codex");
});

// The Windows scripts run for real under PowerShell 7 when it is installed (pwsh; Windows ships 5.1 as
// `powershell`, which these tests cannot reach). Win32_Process is replaced by a fixed table.
test("Windows scripts under pwsh: subs, notes, tail, sessions", { skip: !PWSH && "pwsh not installed" }, () => {
  const ps = (body, args) => execFileSync(PWSH, P.psArgv(body, args), { encoding: "utf8" });
  const root = mkdtempSync(join(tmpdir(), "agents-plus-"));
  try {
    const cl = join(root, "it's ‘claude’ dir");
    const sub = join(cl, "projects", "-p", "sid1", "subagents");
    mkdirSync(sub, { recursive: true });
    mkdirSync(join(cl, "sessions"));
    writeFileSync(join(sub, "agent-a1.meta.json"), '{"agentType":"general-purpose",\r\n"description":"Look ü"}\n');
    writeFileSync(join(sub, "agent-a1.jsonl"), "{}\n");
    writeFileSync(join(sub, "agent-b2.meta.json"), '{"agentType":"x"}');
    const tr = join(cl, "projects", "-p", "sid1.jsonl");
    const l1 = '{"type":"user","timestamp":"2026-12-01T10:00:00Z","message":"<task-notification><task-id>a1</task-id> ü <status>completed</status>"}\n';
    const l2 = '{"type":"assistant","message":{"model":"claude-opus-5-5"}}\n';
    writeFileSync(tr, l1 + l2 + '{"type":"user","timestamp":"2026-12-01T11:00:00Z","message":"<task-id>b2</task-id><status>killed</status>"}');

    const subs = P.parseSubs(ps(P.WIN_SUBS, [sub]));
    assert.deepEqual(subs.map((s) => [s.id, s.agentType]).sort(), [["agent-a1", "general-purpose"], ["agent-b2", "x"]]);
    assert.equal(subs.find((s) => s.id === "agent-a1").description, "Look ü");
    assert.ok(subs.find((s) => s.id === "agent-a1").end > 0);
    assert.equal(subs.find((s) => s.id === "agent-b2").end, null);

    const inf = { notesOff: 0, notes: new Map() };
    P.applyNotes(inf, ps(P.WIN_NOTES, [tr, "0"]));
    assert.equal(inf.notesOff, Buffer.byteLength(l1 + l2));
    assert.deepEqual([...inf.notes.keys()], ["a1"]);
    assert.equal(ps(P.WIN_NOTES, [tr, String(inf.notesOff)]), "OFF\t0\n");
    assert.ok(ps(P.WIN_NOTES, [tr, "99999999"]).startsWith("RESET\n"));

    assert.equal(P.lastAssistantModel(ps(P.WIN_TAIL, [tr, "262144"])), "claude-opus-5-5");
    assert.equal(ps(P.WIN_TAIL, [tr, "16"]), "status>killed</status>\"}".slice(-16));

    for (const s of [P.WIN_SUBS, P.WIN_NOTES, P.WIN_TAIL]) assert.equal(ps(s, [join(root, "missing"), "0"]), "");
    assert.equal(ps(P.WIN_ENV, ["AGENTS_PLUS_SURELY_UNSET"]), "");

    // Win32_Process stand-in: 100 -> 150 -> 200 (has a session), 100 -> 300, 0 -> 0 (System Idle's own parent).
    writeFileSync(join(cl, "sessions", "200.json"), "{}");
    const table = "@(@{ProcessId=0;ParentProcessId=0},@{ProcessId=100;ParentProcessId=1},@{ProcessId=150;ParentProcessId=100},@{ProcessId=200;ParentProcessId=150},@{ProcessId=300;ParentProcessId=100},@{ProcessId=400;ParentProcessId=7})";
    const fake = P.WIN_SESSIONS.replace("(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId)", table);
    assert.notEqual(fake, P.WIN_SESSIONS);
    assert.deepEqual(P.parseSessionPids(ps(fake, [cl, "100"])), [200]);
    assert.deepEqual(P.parseSessionPids(ps(fake, [cl, "200 0"])), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cwdKey / sameCwd: Windows cwds without \\\\?\\ prefix, case or separator differences; POSIX exact", () => {
  assert.ok(P.sameCwd("\\\\?\\D:\\a\\proj", "d:\\A\\Proj\\"));
  assert.ok(P.sameCwd("\\\\?\\D:\\a\\proj", "D:/a/proj"));
  assert.ok(P.sameCwd("\\\\?\\UNC\\srv\\share\\x", "\\\\SRV\\share\\x"));
  assert.ok(P.sameCwd("\\\\?\\C:\\", "c:"));
  assert.ok(P.sameCwd("C:/p", "C:\\p"));
  assert.ok(!P.sameCwd("\\\\?\\D:\\a", "D:\\b"));
  assert.ok(!P.sameCwd("\\\\?\\D:\\a", "/D:/a"));
  assert.ok(P.sameCwd("/home/u/p", "/home/u/p"));
  assert.ok(!P.sameCwd("/home/u/p", "/home/u/P"));
  assert.ok(!P.sameCwd("/home/u/p", "/home/u/p/"), "POSIX stays exact, as before");
  assert.ok(!P.sameCwd(null, null) && !P.sameCwd("", "") && !P.sameCwd(undefined, "/x"));
  assert.equal(P.cwdKey("\\\\?\\D:\\A\\b\\"), "d:/a/b");
  assert.equal(P.cwdKey("/A/b/"), "/A/b/");
});
