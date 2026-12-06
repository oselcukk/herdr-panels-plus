// main.js's local poll per mode, loaded against test doubles of Herdr's modules (stubs/): which programs it
// runs, that native Windows never throws and never asks for sh/ps/lsof/pgrep/tail/perl, and that Linux/WSL
// shows Claude sub-agents from one LINUX_SCRIPT round. Nothing here touches the real machine.
import "./stubs/hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as P from "../../mods/agents-plus/platform.js";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const SID = "8564702f-0ac0-41cb-81df-fc3e391e5d56";
const TERM = { address: "t1", state: "live", agent: "claude", program: { key: "claude", agent: true }, title: "claude", cwd: "/p" };

// A Herdr double: `win`/`set` say the platform, `exec` answers programs (throw = "not found"), `hc` answers `hc get`.
function herdr({ win, set = {}, exec, hcGet, files = {} }) {
  const calls = [];
  globalThis.__herdr = {
    props: () => null, checking: () => true, window: () => (typeof win === "function" ? win() : win), settings: () => set,
    home: () => ((typeof win === "function" ? win() : win)?.platform === "windows" ? "C:\\Users\\u" : "/home/u"),
    terminals: () => [TERM], machines: () => [], knownAgents: async () => [],
    hc: async (args) => { calls.push(["hc", ...args]); return { code: 0, stdout: JSON.stringify(hcGet), stderr: "" }; },
    readTextFile: async (p) => { calls.push(["read", p]); return files[p.replace(/\\/g, "/")] ?? null; },
    watchFolder: () => { calls.push(["watch"]); const p = new Promise(() => {}); p.cancel = () => {}; return p; },
    exec: async (cmd, args = [], opt) => {
      calls.push([cmd, ...args]);
      const r = exec(cmd, args, opt);
      if (r === undefined) throw new Error(`cannot start ${cmd}: program not found`);
      return { code: 0, stdout: r, stderr: "" };
    },
  };
  return calls;
}

async function view() {
  const { default: Agents } = await import("../../mods/agents-plus/main.js");
  const v = new Agents();
  const cx = { notify() {}, spawn() {}, timer: { every() {}, after() {} }, sleep: async () => {} };
  v.init({}, cx);
  return { v, cx, poll: async () => { v.gen = (v.gen ?? 0) + 1; await v.poll(cx, v.gen); } };
}

const WIN_TOOLS = new Set(["sh", "/bin/sh", "ps", "lsof", "pgrep", "tail", "perl", "sqlite3", "stat"]);

test("native Windows: Claude sub-agents through PowerShell only, no throw", async () => {
  const dir = "C:/Users/u/.claude";
  const ps = (args) => args[3] ?? "";
  const calls = herdr({
    win: { platform: "windows" },
    hcGet: { pid: 100, created_ms: 0, cwd: "C:\\p" },
    files: { [`${dir}/sessions/200.json`]: JSON.stringify({ sessionId: SID, cwd: "C:\\p" }) },
    exec: (cmd, args) => {
      if (cmd !== "powershell") return undefined;
      const s = ps(args);
      if (s.includes(P.WIN_ENV)) return "";
      if (s.includes(P.WIN_SESSIONS)) return "100\t200\r\n";
      if (s.includes(P.WIN_TAIL)) return '{"type":"assistant","message":{"model":"claude-opus-5-5"}}\n';
      if (s.includes(P.WIN_SUBS)) return 'agent-a1\t1796513000 1796513100\t{"agentType":"Explore","description":"Scan the repo"}\n';
      if (s.includes(P.WIN_NOTES)) return "OFF\t10\n";
      return "";
    },
  });
  const { v, poll } = await view();
  await poll();
  await poll();
  const used = new Set(calls.map((c) => c[0]));
  for (const t of WIN_TOOLS) assert.ok(!used.has(t), `ran ${t} on native Windows`);
  assert.ok(used.has("powershell"));
  const inf = v.info.get("t1");
  assert.equal(inf.claudePid, 200);
  assert.equal(inf.slug, "C--p");
  assert.equal(inf.model, "claude-opus-5-5");
  const rows = v.virtual("t1", Date.now());
  assert.deepEqual(rows.map((r) => [r.src, r.name]), [["claude", "Scan the repo"]]);
  // The scripts got Windows paths built from home() and the session's cwd.
  const subsCall = calls.find((c) => c[0] === "powershell" && c[4]?.includes(P.WIN_SUBS));
  assert.ok(subsCall[4].endsWith(`'C:\\Users\\u/.claude/projects/C--p/${SID}/subagents'`));
});

test("native Windows: no pid from Herdr, or no PowerShell: no rows, no throw", async () => {
  for (const [hcGet, exec] of [[{ cwd: "C:\\p" }, () => ""], [{ pid: 100 }, () => undefined]]) {
    const calls = herdr({ win: { platform: "windows" }, hcGet, exec });
    const { v, poll } = await view();
    await poll();
    await poll();
    assert.deepEqual(v.virtual("t1", Date.now()), []);
    assert.ok(![...new Set(calls.map((c) => c[0]))].some((t) => WIN_TOOLS.has(t)));
  }
});

test("native Windows: CLAUDE_CONFIG_DIR is honoured", async () => {
  const calls = herdr({
    win: { platform: "windows" }, hcGet: { pid: 100 },
    exec: (cmd, args) => (cmd === "powershell" && args[3].includes(P.WIN_ENV) ? "D:\\claude-cfg" : cmd === "powershell" ? "" : undefined),
  });
  const { v, poll } = await view();
  await poll();
  assert.equal(v.claudeDir, "D:\\claude-cfg");
  assert.ok(calls.some((c) => c[0] === "read" && c[1].startsWith("D:\\claude-cfg/sessions/100.json")));
});

// Two rounds as on the VPS: the first finds the session file, the second reads that session.
function linuxRound(args) {
  const base = [
    "P   100     1   01:00 -bash",
    "P   200   100   00:30 claude",
    `C\t200\t{"pid":200,"sessionId":"${SID}","cwd":"/home/u/p"}`,
    'K\tcodex\tmodel = "gpt-6.2-astra"',
    "K\tagy\t",
  ];
  if (args.includes(`C:-home-u-p:${SID}:0`)) {
    base.push(`A\t${SID}\tagent-a1\t1796513000 1796513100\t{"agentType":"Explore","description":"Scan the repo"}`,
      `Z\t${SID}`, `N\t${SID}\tother\tcompleted\t2026-12-01T10:00:00Z`, `O\t${SID}\t4242`, `M\t${SID}\tclaude-fable-5-2`);
  }
  return base.join("\n") + "\n";
}

for (const [name, win, set] of [["Linux", { platform: "linux" }, {}], ["Windows with WSL", { platform: "windows" }, { wsl: "Ubuntu" }]]) {
  test(`${name}: one LINUX_SCRIPT round, run locally, gives the sub-agents`, async () => {
    const calls = herdr({
      win, set, hcGet: { pid: 100, created_ms: 0, cwd: "/home/u/p" },
      exec: (cmd, args, opt) => {
        if (cmd !== "sh" || args[1] !== P.LINUX_SCRIPT) return undefined;
        assert.equal(opt?.on, undefined, "runs here, not on a machine");
        return linuxRound(args.slice(3));
      },
    });
    const { v, poll } = await view();
    await poll();
    await poll();
    const used = calls.map((c) => c[0]);
    assert.deepEqual([...new Set(used)].sort(), ["hc", "sh"]);
    const inf = v.info.get("t1");
    assert.equal(inf.sid, SID);
    assert.equal(inf.model, "claude-fable-5-2");
    assert.equal(inf.notesOff, 4242);
    assert.equal(v.cfg.codex, "gpt-6.2-astra");
    assert.deepEqual(v.virtual("t1", Date.now()).map((r) => [r.src, r.name]), [["claude", "Scan the repo"]]);
    // The next round goes on from the bytes already read.
    await poll();
    assert.ok(calls.at(-1).includes(`C:-home-u-p:${SID}:4242`));
  });
}

test("macOS: the original programs, no PowerShell, no LINUX_SCRIPT", async () => {
  {
    const calls = herdr({ win: { platform: "macos" }, hcGet: { pid: 100, cwd: "/p" }, exec: () => "" });
    const { poll } = await view();
    await poll();
    const used = calls.map((c) => c[0]);
    assert.equal(used[0], "read", "config.toml first, as before");
    assert.ok(calls.some((c) => c[0] === "ps" && c[1] === "-axo"));
    assert.ok(calls.some((c) => c[0] === "pgrep"));
    assert.ok(!used.includes("powershell"));
    assert.ok(!calls.some((c) => c[0] === "sh" && c[2] === P.LINUX_SCRIPT));
  }
});

test("no window yet: no platform's poll runs; Linux then starts clean (no macOS tools, no folder watch)", { timeout: 10000 }, async () => {
  let win = null;
  const calls = herdr({
    win: () => win, hcGet: { pid: 100, created_ms: 0, cwd: "/home/u/p" },
    files: { "/home/u/.claude/sessions/100.json": JSON.stringify({ sessionId: SID, cwd: "/p" }) },
    exec: (cmd, args) => (cmd === "sh" && args[1] === P.LINUX_SCRIPT ? linuxRound(args.slice(3)) : ""),
  });
  const { v, poll } = await view();
  await poll();
  await poll();
  assert.deepEqual(calls, [], "nothing runs before the platform is known");
  assert.equal(v.watches.size, 0);
  win = { platform: "linux" };
  await poll();
  await poll();
  const used = new Set(calls.map((c) => c[0]));
  assert.deepEqual([...used].sort(), ["hc", "sh"]);
  assert.equal(v.watches.size, 0);
  assert.equal(v.info.get("t1").sid, SID);
});

test("Linux: a new Claude session in the same process drops the old session's model", async () => {
  const SID2 = "11111111-0ac0-41cb-81df-fc3e391e5d56";
  let sid = SID;
  const calls = herdr({
    win: { platform: "linux" }, hcGet: { pid: 100, created_ms: 0, cwd: "/home/u/p" },
    exec: (cmd, args) => {
      if (cmd !== "sh" || args[1] !== P.LINUX_SCRIPT) return undefined;
      const a = args.slice(3), out = ["P   100     1   01:00 -bash", "P   200   100   00:30 claude"];
      if (sid) out.push(`C\t200\t{"pid":200,"sessionId":"${sid}","cwd":"/home/u/p"}`);
      if (a.some((x) => x.startsWith(`C:-home-u-p:${SID}:`))) out.push(`Z\t${SID}`, `O\t${SID}\t10`, `M\t${SID}\tclaude-fable-5-2\t10-1`);
      // The new session has no assistant turn yet: an empty scan.
      if (a.some((x) => x.startsWith(`C:-home-u-p:${SID2}:`))) out.push(`Z\t${SID2}`, `O\t${SID2}\t5`, `M\t${SID2}\t\t5-2`);
      return out.join("\n") + "\n";
    },
  });
  const { v, poll } = await view();
  await poll();
  await poll();
  const inf = v.info.get("t1");
  assert.equal(inf.model, "claude-fable-5-2");
  // The next round passes the scanned key back, so an unchanged transcript is not scanned again.
  await poll();
  assert.ok(calls.at(-1).includes(`C:-home-u-p:${SID}:10:10-1`), calls.at(-1).join(" "));
  assert.equal(inf.model, "claude-fable-5-2", "kept while unchanged");
  sid = SID2;
  await poll();
  await poll();
  assert.equal(inf.sid, SID2);
  assert.equal(inf.model, null);
  await poll();
  assert.ok(calls.at(-1).includes(`C:-home-u-p:${SID2}:5:5-2`), calls.at(-1).join(" "));
  assert.equal(inf.model, null);
  sid = null;
  await poll();
  await poll();
  assert.equal(inf.sid, null);
  assert.equal(inf.model, null);
});

test("native Windows: hc get once per terminal; a gone Claude process hides its sub-agents", async () => {
  const dir = "C:/Users/u/.claude";
  let alive = "100\r\n200\r\nOK\r\n";
  const calls = herdr({
    win: { platform: "windows" },
    hcGet: { pid: 100, created_ms: 0, cwd: "C:\\p" },
    files: { [`${dir}/sessions/200.json`]: JSON.stringify({ sessionId: SID, cwd: "C:\\p" }) },
    exec: (cmd, args) => {
      if (cmd !== "powershell") return undefined;
      const s = args[3] ?? "";
      if (P.WIN_ALIVE && s.includes(P.WIN_ALIVE)) return alive;
      if (s.includes(P.WIN_SESSIONS)) return "100\t200\r\n";
      if (s.includes(P.WIN_TAIL)) return '{"type":"assistant","message":{"model":"claude-opus-5-5"}}\n';
      if (s.includes(P.WIN_SUBS)) return 'agent-a1\t1796513000 1796513100\t{"agentType":"Explore","description":"Scan the repo"}\n';
      if (s.includes(P.WIN_NOTES)) return "OFF\t10\n";
      return "";
    },
  });
  const { v, poll } = await view();
  const hcGets = () => calls.filter((c) => c[0] === "hc" && c[1] === "get").length;
  await poll();
  const first = hcGets();
  for (let i = 0; i < 4; i++) await poll();
  assert.equal(hcGets(), first, "no hc get while the terminal's pid runs");
  assert.deepEqual(v.virtual("t1", Date.now()).map((r) => r.name), ["Scan the repo"]);
  // Claude (200) exits, the shell (100) stays: no sub-agents left, still no hc get.
  alive = "100\r\nOK\r\n";
  await poll();
  assert.deepEqual(v.virtual("t1", Date.now()), []);
  assert.equal(hcGets(), first);
  // The terminal's own process is gone: asked again, once.
  alive = "OK\r\n";
  await poll();
  assert.equal(hcGets(), first + 1);
  // No complete answer (PowerShell failed): nothing is taken for gone, nothing re-asked.
  alive = "";
  await poll();
  await poll();
  assert.equal(hcGets(), first + 1);
});
