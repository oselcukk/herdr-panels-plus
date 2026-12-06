// project.js (the shared "Project" tab detector) against a Herdr test double and a stand-in helper: one detector
// tick per call, on Windows-shaped data (drive letters, backslashes, the helper's C:/ spelling, mixed case)
// and, for comparison, on macOS (sh / perl, no helper). Nothing runs on this machine.
import "./stubs/hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { standIn, isHelper, SAFE_ARG } from "./standin.mjs";

const P = await import("../../mods/files-plus/project.js");
const STOP = new Error("stop");
let modN = 0;

// One Herdr: `terms` (terminals()), `get` (hc get per address), the focused address, and exec.
function herdr({ platform = "windows", wsl, homeDir = "C:\\Users\\me", terms, get, focus, exec }) {
  const sharedMap = new Map();
  globalThis.__herdr = {
    window: () => ({ platform }), settings: () => (wsl ? { wsl } : {}),
    home: () => homeDir, appHome: () => "C:\\Users\\me\\.config\\herdr-app",
    terminals: () => terms, focused: () => ({ terminal: focus, pane: null }), panes: () => [],
    hc: async (args) => ({ code: 0, stdout: JSON.stringify(get[args[1]] ?? {}), stderr: "" }),
    shared: (k) => sharedMap.get(k), setShared: (k, v) => { sharedMap.set(k, v); return null; },
    exec,
  };
  return sharedMap;
}
// A fresh detector state (and a mod name helper.js has not seen: its cache is per mod).
function reset() {
  delete globalThis[Symbol.for("herdr.plus.project.v1")];
  return `test-mod-${++modN}`;
}
// One pass of startDetector's loop: the tick, then its sleep ends the loop.
async function tick(mod) {
  const s = globalThis[Symbol.for("herdr.plus.project.v1")];
  if (s) s.at = 0;
  let done;
  P.startDetector({ spawn: (fn) => { done = fn({ sleep: async () => { throw STOP; } }); } }, mod);
  await done.catch((e) => { if (e !== STOP) throw e; });
}

const sid = "11111111-2222-3333-4444-555555555555";
const LAUNCH = "C:\\Users\\me\\launch";
const DIR = `C:\\Users\\me\\.claude\\projects\\C--Users-me-launch`;

test("native Windows, Claude: session -> edits -> roots through the helper; the project is the edited repo", async () => {
  const mod = reset();
  const seen = { edits: [], roots: [] };
  const s = standIn({
    sub: {
      session: (a) => (a.includes("101") ? `V\t1\t0.1.0\tx64\n101\t${JSON.stringify({ sessionId: sid, cwd: LAUNCH })}\n` : ""),
      edits: (a) => {
        seen.edits.push(a);
        // The helper names the file its own way (C:/…, lower-case drive): it is still the same file.
        return [`F\tc:/Users/me/.claude/projects/C--Users-me-launch/${sid}.jsonl`,
          "E\t2026-12-06T01:00:00Z\tc:/users/ME/Launch/notes.md", // inside the opening folder (other case): background
          "E\t2026-12-06T01:01:00Z\tD:/Work/Repo/src/a.rs",
          "E\t2026-12-06T01:02:00Z\trelative/x.rs", // not absolute: ignored
          "OFF\t1234", ""].join("\n");
      },
      roots: (a) => { seen.roots.push(a); return a.map((d) => `${d.replace(/\\/g, "/")}\t${/work/i.test(d) ? "D:/Work/Repo" : ""}`).join("\n") + "\n"; },
    },
  });
  const shared = herdr({
    terms: [{ address: "w1", state: "live", program: { key: "claude" }, cwd: LAUNCH }],
    get: { w1: { pid: 100, cwd: LAUNCH, foreground: { pid: 101, cwd: LAUNCH, argv: ["claude.exe", "--add-dir", "..\\extra"] } } },
    focus: "w1", exec: s.exec,
  });
  await tick(mod);
  assert.deepEqual(shared.get("plus.projects"), { w1: { open: LAUNCH, project: "D:\\Work\\Repo" } });
  // No POSIX tool was started; every helper argument is encoded.
  assert.ok(s.calls.every((c) => isHelper(c.cmd)), JSON.stringify(s.calls.map((c) => c.cmd)));
  for (const c of s.helperCalls()) for (const a of c.args) assert.match(a, SAFE_ARG, `${c.args[0]}: ${a}`);
  // session gets the foreground pid, then the shell's.
  assert.deepEqual(s.helperCalls().find((c) => c.args[0] === "session").args, ["session", "101", "100"]);
  // edits: the sub-agent folder, then <file> <offset> <cwd>, in Windows spelling.
  assert.deepEqual(seen.edits[0], [`${DIR}\\${sid}\\subagents`, `${DIR}\\${sid}.jsonl`, "-1", ""]);
  // --add-dir ..\extra resolved against the cwd; the edit's folder; both asked of `roots`.
  assert.deepEqual(seen.roots.flat().sort(), ["C:\\Users\\me\\extra", "D:/Work/Repo/src"].sort());

  // Next tick: the same file continues from the offset (one entry: the helper's spelling did not add one).
  await tick(mod);
  assert.deepEqual(seen.edits.at(-1), [`${DIR}\\${sid}\\subagents`, `${DIR}\\${sid}.jsonl`, "1234", ""]);
  assert.deepEqual(shared.get("plus.projects").w1.project, "D:\\Work\\Repo");
});

test("native Windows, Claude: CLAUDE_CONFIG_DIR elsewhere: the transcript is read from the folder the helper named", async () => {
  const mod = reset();
  const seen = [];
  const custom = "D:/ClaudeData";
  const want = `D:/ClaudeData/projects/C--Users-me-launch/${sid}.jsonl`;
  const s = standIn({
    sub: {
      // The helper found the session under CLAUDE_CONFIG_DIR and says where (D line).
      session: () => `101\t${JSON.stringify({ sessionId: sid, cwd: LAUNCH })}\nD\t${custom}\n`,
      // Only the transcript in that folder exists.
      edits: (a) => {
        seen.push(a);
        const f = a[1];
        return f && f.replace(/\\/g, "/").toLowerCase() === want.toLowerCase()
          ? `F\t${f}\nE\t2026-12-06T01:01:00Z\tD:/Work/Repo/src/a.rs\nOFF\t10\n` : (f ? `F\t${f}\nOFF\t0\n` : "");
      },
      roots: (a) => a.map((d) => `${d.replace(/\\/g, "/")}\t${/work/i.test(d) ? "D:/Work/Repo" : ""}`).join("\n") + "\n",
    },
  });
  const shared = herdr({
    terms: [{ address: "w1", state: "live", program: { key: "claude" }, cwd: LAUNCH }],
    get: { w1: { pid: 100, cwd: LAUNCH, foreground: { pid: 101, cwd: LAUNCH, argv: ["claude.exe"] } } },
    focus: "w1", exec: s.exec,
  });
  await tick(mod);
  assert.equal(seen[0][1].replace(/\\/g, "/"), want, JSON.stringify(seen[0]));
  assert.equal(seen[0][0].replace(/\\/g, "/"), `D:/ClaudeData/projects/C--Users-me-launch/${sid}/subagents`);
  assert.deepEqual(shared.get("plus.projects"), { w1: { open: LAUNCH, project: "D:\\Work\\Repo" } });
});

test("native Windows, Claude: an --add-dir repo is the project until an edit lands elsewhere", async () => {
  const mod = reset();
  const s = standIn({
    sub: {
      session: () => `101\t${JSON.stringify({ sessionId: sid, cwd: LAUNCH })}\n`,
      edits: () => `F\t${DIR}\\${sid}.jsonl\nOFF\t0\n`,
      roots: (a) => a.map((d) => `${d}\t${d.toLowerCase() === "c:\\users\\me\\extra\\pkg" ? "C:/Users/me/extra" : ""}`).join("\n"),
    },
  });
  const shared = herdr({
    terms: [{ address: "w1", state: "live", program: { key: "claude" }, cwd: LAUNCH }],
    get: { w1: { pid: 100, cwd: LAUNCH, foreground: { pid: 101, cwd: LAUNCH, argv: ["claude", "--add-dir=~\\extra\\pkg"] } } },
    focus: "w1", exec: s.exec,
  });
  await tick(mod);
  assert.deepEqual(shared.get("plus.projects").w1, { open: LAUNCH, project: "C:\\Users\\me\\extra" });
});

test("native Windows, Codex: codex-threads gives the rollouts; the thread's cwd matches without case", async () => {
  const mod = reset();
  const id1 = "0199aaaa-bbbb-cccc-dddd-eeeeffff0001", id2 = "0199aaaa-bbbb-cccc-dddd-eeeeffff0002";
  const roll = (id) => `C:\\Users\\me\\.codex\\sessions\\2026\\12\\06\\rollout-2026-12-06T01-02-03-${id}.jsonl`;
  const rows = [
    { id: id1, name: null, cwd: "C:/Code/App", created: 5000, path: roll(id1), parent: null },
    { id: id2, name: "child", cwd: "C:/Code/App", created: 6000, path: roll(id2), parent: id1 },
  ];
  let editsArgs = null;
  const s = standIn({
    sub: {
      "codex-threads": () => `V\t1\t0.1.0\tx64\nF\t${id1}\nQ\t${JSON.stringify(rows)}\n`,
      edits: (a) => { editsArgs = a; return `F\t${a[1]}\nE\t2026-12-06T02:00:00Z\tC:/Lib/Other/x.py\nOFF\t10\n`; },
      roots: (a) => a.map((d) => `${d}\t${/lib/i.test(d) ? "C:/Lib/Other" : ""}`).join("\n"),
    },
  });
  const shared = herdr({
    terms: [{ address: "w2", state: "live", program: { key: "codex" }, cwd: "c:\\code\\APP", title: "" }],
    get: { w2: { pid: 200, cwd: "c:\\code\\APP", created_ms: 1000, argv: ["codex.exe"] } },
    focus: "w2", exec: s.exec,
  });
  await tick(mod);
  assert.deepEqual(shared.get("plus.projects"), { w2: { open: "c:\\code\\APP", project: "C:\\Lib\\Other" } });
  // Both rollouts (the root thread and its spawned child), each with its thread's cwd for relative patches.
  assert.equal(editsArgs[0], "-");
  assert.deepEqual(editsArgs.slice(1).filter((_, i) => i % 3 === 0).sort(), [roll(id1), roll(id2)].sort());
  assert.deepEqual(editsArgs.slice(1).filter((_, i) => i % 3 === 2), ["C:/Code/App", "C:/Code/App"]);
  assert.ok(s.calls.every((c) => isHelper(c.cmd)));
});

test("native Windows, Codex: a thread cwd stored as \\\\?\\D:\\... (as the real Codex CLI does) matches the terminal", async () => {
  for (const [cwd, match] of [["\\\\?\\C:\\Code\\App", true], ["\\\\?\\c:\\code\\app\\", true], ["\\\\?\\C:\\Code\\Other", false]]) {
    const mod = reset();
    const id1 = "0199aaaa-bbbb-cccc-dddd-eeeeffff0011";
    const roll = `D:\\codex\\sessions\\2026\\12\\06\\rollout-2026-12-06T01-02-03-${id1}.jsonl`;
    const rows = [{ id: id1, name: null, cwd, created: 5000, path: roll, parent: null }];
    let editsArgs = null;
    const s = standIn({
      sub: {
        "codex-threads": () => `V\t1\t0.1.0\tx64\nF\t${id1}\nQ\t${JSON.stringify(rows)}\n`,
        edits: (a) => { editsArgs = a; return `F\t${a[1]}\nE\t2026-12-06T02:00:00Z\tC:/Lib/Other/x.py\nOFF\t10\n`; },
        roots: (a) => a.map((d) => `${d}\t${/lib/i.test(d) ? "C:/Lib/Other" : ""}`).join("\n"),
      },
    });
    const shared = herdr({
      terms: [{ address: "w2", state: "live", program: { key: "codex" }, cwd: "C:\\Code\\App", title: "" }],
      get: { w2: { pid: 200, cwd: "C:\\Code\\App", created_ms: 1000, argv: ["codex.exe"] } },
      focus: "w2", exec: s.exec,
    });
    await tick(mod);
    if (match) {
      assert.deepEqual(shared.get("plus.projects"), { w2: { open: "C:\\Code\\App", project: "C:\\Lib\\Other" } }, cwd);
      // The thread's cwd goes to `edits` in its plain spelling (relative patches resolve against it).
      assert.equal(editsArgs[3].startsWith("\\\\?\\"), false, editsArgs[3]);
      assert.equal(editsArgs[3].toLowerCase().replace(/\\+$/, ""), "c:\\code\\app");
    } else {
      assert.equal(editsArgs, null, "another folder's thread is not this terminal's");
    }
  }
});

test("native Windows without a helper (missing, wrong protocol, failing): project-follow stays off, nothing else runs", async () => {
  for (const opts of [{ missing: ["x64", "arm64"] }, { version: "V\t2\t1.0.0\tx64" }, { version: { x64: null, arm64: null } }]) {
    const mod = reset();
    const s = standIn(opts);
    const shared = herdr({
      terms: [{ address: "w1", state: "live", program: { key: "claude" }, cwd: LAUNCH }],
      get: { w1: { pid: 100, cwd: LAUNCH } }, focus: "w1", exec: s.exec,
    });
    await tick(mod);
    assert.equal(shared.get("plus.projects")?.w1, undefined, JSON.stringify(opts));
    assert.ok(s.calls.every((c) => isHelper(c.cmd) && c.args[0] === "version"), "only handshakes");
  }
});

test("a helper subcommand that fails: no project published, no POSIX tool tried", async () => {
  const mod = reset();
  const s = standIn({ sub: { session: () => ({ code: 3, stderr: "boom" }) } });
  const shared = herdr({
    terms: [{ address: "w1", state: "live", program: { key: "claude" }, cwd: LAUNCH }],
    get: { w1: { pid: 100, cwd: LAUNCH } }, focus: "w1", exec: s.exec,
  });
  await tick(mod);
  assert.deepEqual(shared.get("plus.projects"), { w1: { open: LAUNCH, project: null } });
  assert.ok(s.calls.every((c) => isHelper(c.cmd)));
});

test("macOS: the sh / perl path as before; no helper is looked for", async () => {
  const mod = reset();
  const s = standIn({
    other: (cmd, args) => {
      if (cmd === "sh" && args[1].includes(".claude/sessions")) return `4242\t${JSON.stringify({ sessionId: sid, cwd: "/Users/me/launch" })}\n`;
      if (cmd === "perl") return `F\t${args[3]}\nE\t2026-12-06T01:00:00Z\t/Users/me/work/repo/src/a.js\nOFF\t99\n`;
      if (cmd === "sh" && args[1].includes("rev-parse")) return args.slice(3).map((d) => `${d}\t${d.startsWith("/Users/me/work/repo") ? "/Users/me/work/repo" : ""}`).join("\n") + "\n";
      return "";
    },
  });
  const shared = herdr({
    platform: "macos", homeDir: "/Users/me",
    terms: [{ address: "m1", state: "live", program: { key: "claude" }, cwd: "/Users/me/launch" }],
    get: { m1: { pid: 4241, cwd: "/Users/me/launch", foreground: { pid: 4242, cwd: "/Users/me/launch", argv: ["claude"] } } },
    focus: "m1", exec: s.exec,
  });
  await tick(mod);
  assert.deepEqual(shared.get("plus.projects"), { m1: { open: "/Users/me/launch", project: "/Users/me/work/repo" } });
  assert.deepEqual(s.calls.map((c) => c.cmd), ["sh", "perl", "sh"]);
  const perl = s.calls[1].args;
  assert.deepEqual(perl.slice(2), [`/Users/me/.claude/projects/-Users-me-launch/${sid}/subagents`, `/Users/me/.claude/projects/-Users-me-launch/${sid}.jsonl`, "-1", ""]);
  assert.deepEqual(s.calls[2].args.slice(3), ["/Users/me/work/repo/src"]);
});

test("WSL: the Linux path (sh in the distro), no helper", async () => {
  const mod = reset();
  const s = standIn({ other: (cmd, args) => (cmd === "sh" && args[1] === 'printf %s "$HOME"' ? "/home/me" : "") });
  herdr({
    platform: "windows", wsl: "Ubuntu", homeDir: "C:\\Users\\me",
    terms: [{ address: "l1", state: "live", program: { key: "claude" }, cwd: "/home/me/launch" }],
    get: { l1: { pid: 10, cwd: "/home/me/launch" } }, focus: "l1", exec: s.exec,
  });
  await tick(mod);
  assert.ok(s.calls.length > 0 && s.calls.every((c) => !isHelper(c.cmd)));
});
