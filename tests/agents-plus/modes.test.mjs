// main.js's local poll per mode, loaded against test doubles of Herdr's modules (stubs/): which programs it
// runs, that native Windows never throws and never asks for sh/ps/lsof/pgrep/tail/perl, and that Linux/WSL
// shows Claude sub-agents from one LINUX_SCRIPT round. Nothing here touches the real machine.
import "./stubs/hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as P from "../../mods/agents-plus/platform.js";
// After the hooks above are registered (a static import would resolve "herdr" before they exist).
const H = await import("../../mods/agents-plus/helper.js");

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const SID = "8564702f-0ac0-41cb-81df-fc3e391e5d56";
const TERM = { address: "t1", state: "live", agent: "claude", program: { key: "claude", agent: true }, title: "claude", cwd: "/p" };

// A Herdr double: `win`/`set` say the platform, `exec` answers programs (undefined = "not found"; a string is
// stdout with code 0, an object {code, stdout}), `hc` answers `hc get` (`hcGet`: the answer, or address -> answer).
function herdr({ win, set = {}, exec, hcGet, files = {}, terms = [TERM], app }) {
  const calls = [];
  // main.js's helper.js is one instance for the whole file: each test starts without a helper verdict.
  H.forget("agents-plus");
  globalThis.__herdr = {
    props: () => null, checking: () => true, window: () => (typeof win === "function" ? win() : win), settings: () => set,
    home: () => ((typeof win === "function" ? win() : win)?.platform === "windows" ? "C:\\Users\\u" : "/home/u"),
    terminals: () => terms, machines: () => [], knownAgents: async () => [],
    ...(app ? { appHome: () => app } : {}),
    hc: async (args) => { calls.push(["hc", ...args]); return { code: 0, stdout: JSON.stringify(typeof hcGet === "function" ? hcGet(args[1]) : hcGet), stderr: "" }; },
    readTextFile: async (p) => { calls.push(["read", p]); return files[p.replace(/\\/g, "/")] ?? null; },
    watchFolder: () => { calls.push(["watch"]); const p = new Promise(() => {}); p.cancel = () => {}; return p; },
    exec: async (cmd, args = [], opt) => {
      calls.push([cmd, ...args]);
      const r = exec(cmd, args, opt);
      if (r === undefined) throw new Error(`cannot start ${cmd}: program not found`);
      return typeof r === "object" ? { code: 0, stderr: "", ...r } : { code: 0, stdout: r, stderr: "" };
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

// ---- native Windows with herdrplus-probe (helper.js): exec answers with recorded helper output ----
const APP = "C:\\Users\\u\\.config\\herdr-app";
const PROBE = `${APP}\\mods\\agents-plus\\bin\\herdrplus-probe-x64.exe`;
const V1 = "V\t1\t0.1.0\tx64\n";
const PARENT = "aaaaaaaa-0000-4000-8000-000000000001", CHILD = "aaaaaaaa-0000-4000-8000-000000000002";
const CONV = "bbbbbbbb-0000-4000-8000-000000000001", SUBCONV = "bbbbbbbb-0000-4000-8000-000000000002";
const WTERMS = [
  { ...TERM, cwd: "C:\\p" },
  { address: "t2", state: "live", agent: "codex", program: { key: "codex", agent: true }, title: "Fix login | codex", cwd: "C:\\p" },
  { address: "t3", state: "live", agent: "antigravity", program: { key: "antigravity", agent: true }, title: "agy", cwd: "C:\\p" },
];
const WPIDS = { t1: 100, t2: 600, t3: 700 };
// A Windows round as herdrplus-probe prints it (P word 0 normalised per design §1; cmd's command string raw).
function winRound(args) {
  const nowS = Math.floor(Date.now() / 1000);
  const out = [
    "V\t1\t0.1.0\tx64",
    "P 100 4 01:00 C:/Program_Files/PowerShell/7/pwsh -NoLogo",
    "P 200 100 00:30 C:/Users/u/.local/bin/claude",
    'P 300 200 00:10 C:/WINDOWS/system32/cmd /d /s /c ""C:\\Users\\u\\AppData\\Roaming\\npm\\codex.cmd" exec -m gpt-6.2 "review the diff""',
    "P 301 300 00:10 C:/Program_Files/nodejs/node C:/Users/u/AppData/Roaming/npm/node_modules/@openai/codex/bin/codex exec -m gpt-6.2 review the diff",
    "P 500 0 00:20 C:/Users/u/.local/bin/claude -p summarise\\012the log",
    "P 600 4 02:00 C:/Program_Files/PowerShell/7/pwsh -NoLogo",
    "P 601 600 01:50 C:/Users/u/AppData/Roaming/npm/node_modules/@openai/codex/vendor/x86_64-pc-windows-msvc/codex/codex",
    "P 700 4 03:00 C:/Program_Files/PowerShell/7/pwsh -NoLogo",
    "P 701 700 02:50 C:/Users/u/AppData/Local/Programs/agy/agy",
    `C\t200\t{"pid":200,"sessionId":"${SID}","cwd":"C:\\\\p"}`,
    'K\tcodex\tmodel = "gpt-6.2-astra"',
    "K\tagy\t",
    "!\tsection\ta failed section is reported and left out",
  ];
  // Sub-agents every round; notes and model from the start (later rounds: nothing new, the same model key).
  if (args.some((a) => a.startsWith(`C:C--p:${SID}:`))) out.push(`A\t${SID}\tagent-a1\t1796513000 1796513100\t{"agentType":"Explore","description":"Scan the repo"}`, `Z\t${SID}`);
  if (args.includes(`C:C--p:${SID}:0`)) out.push(`O\t${SID}\t77`, `M\t${SID}\tclaude-opus-5-5\t77-1796513100`);
  else if (args.some((a) => a.startsWith(`C:C--p:${SID}:`))) out.push(`O\t${SID}\t0`);
  if (args.includes("E:500")) out.push("E\t500\tt1");
  if (args.includes("X:601")) {
    const rows = [
      { id: PARENT, name: "Fix login", cwd: "C:/p", created: 1, path: `C:\\Users\\u\\.codex\\sessions\\rollout-${PARENT}.jsonl`, nick: null, apath: null, model: "gpt-6.2", effort: null, parent: null },
      { id: CHILD, name: null, cwd: "C:/p", created: 2, path: `C:\\Users\\u\\.codex\\sessions\\rollout-${CHILD}.jsonl`, nick: "Pascal", apath: "/root/reviewer", model: "gpt-6.2", effort: "high", parent: PARENT },
    ];
    out.push(`F\t${PARENT}`, `Q\t${JSON.stringify(rows)}`, `W\t${rows[1].path}\t${nowS}\t"type":"task_started"`);
  }
  if (args.includes("G:701")) {
    out.push(`D\t701\t${CONV}`, `G\t${CONV}\t${nowS - 100} ${nowS}`,
      `S\t${CONV}\t{"conversationId":"${SUBCONV}","subagentDescriptor":{"role":"Researcher","typeName":"research"}}`,
      `G\t${SUBCONV}\t${nowS - 50} ${nowS}`, `U\t${SUBCONV}\t${nowS}`, `T\t${SUBCONV}\t{"type":"USER_INPUT","content":"content=find the docs"}`);
  }
  return out.join("\n") + "\n";
}
// exec for a Windows machine with the helper; `round` decides the round's answer (default: winRound).
function winHelper(state = {}) {
  return (cmd, args) => {
    if (cmd !== PROBE) return state.ps ? state.ps(cmd, args) : undefined;
    if (state.gone) return undefined;
    if (args[0] === "version") return state.version ?? V1;
    if (args[0] === "round") return state.round ? state.round(args.slice(1)) : winRound(args.slice(1));
    return undefined;
  };
}
const rowsOf = (v, a) => v.virtual(a, Date.now()).map((r) => [r.src, r.name]);

test("native Windows with the helper: one round gives Claude, Codex and Antigravity sub-agents, one-shot and orphan CLI rows", async () => {
  const calls = herdr({ win: { platform: "windows" }, app: APP, terms: WTERMS, hcGet: (a) => ({ pid: WPIDS[a], created_ms: 0, cwd: "C:\\p" }), exec: winHelper() });
  const { v, poll } = await view();
  for (let i = 0; i < 3; i++) await poll();
  const used = new Set(calls.map((c) => c[0]));
  assert.deepEqual([...used].sort(), [PROBE, "hc"].sort(), "only the helper and hc");
  assert.equal(calls.filter((c) => c[0] === PROBE && c[1] === "version").length, 1, "one handshake");
  const last = calls.filter((c) => c[0] === PROBE && c[1] === "round").at(-1);
  for (const a of [`C:C--p:${SID}:77:77-1796513100`, "X:601", "G:700", "G:701"]) assert.ok(last.includes(a), `${a} in ${last.join(" ")}`);
  assert.ok(!last.includes("E:500"), "the orphan's terminal id is read once");
  const inf = v.info.get("t1");
  assert.equal(inf.claudePid, 200);
  assert.equal(inf.model, "claude-opus-5-5");
  assert.equal(inf.notesOff, 77);
  assert.deepEqual(rowsOf(v, "t1"), [["claude", "Scan the repo"], ["cli", "codex exec: review the diff"], ["cli", "claude -p: summarise"]]);
  const cli = v.virtual("t1", Date.now()).find((r) => r.src === "cli" && r.cli === "codex");
  assert.equal(cli.pid, 300, "cmd's codex.cmd and its node child are one run");
  assert.equal(cli.model, "gpt-6.2");
  assert.deepEqual(rowsOf(v, "t2"), [["codex", "reviewer"]]);
  assert.equal(v.info.get("t2").model, "gpt-6.2-astra");
  assert.deepEqual(rowsOf(v, "t3"), [["agy", "Researcher"]]);
  assert.equal(v.watches.size, 0, "no folder watch on the round path");
});

test("native Windows with the helper: a Codex thread whose cwd is stored as \\\\?\\C:\\p is matched to its terminal by folder", async () => {
  for (const [cwd, match] of [["\\\\?\\C:\\p", true], ["\\\\?\\c:\\P\\", true], ["\\\\?\\C:\\elsewhere", false]]) {
    // Only the Codex terminal, titled so the name match cannot apply: the folder decides.
    const terms = [{ ...WTERMS[1], title: "codex" }];
    const round = (args) => winRound(args).replace('"name":"Fix login","cwd":"C:/p"', `"name":null,"cwd":${JSON.stringify(cwd)}`);
    herdr({ win: { platform: "windows" }, app: APP, terms, hcGet: (a) => ({ pid: WPIDS[a], created_ms: 0, cwd: "C:\\p" }), exec: winHelper({ round }) });
    const { v, poll } = await view();
    for (let i = 0; i < 2; i++) await poll();
    assert.deepEqual(rowsOf(v, "t2"), match ? [["codex", "reviewer"]] : [], cwd);
  }
});

test("native Windows, helper missing, blocked or another protocol: today's PowerShell path, looked for again after 10 minutes", async () => {
  for (const state of [{ gone: true }, { version: "V\t2\t9.0.0\tx64\n" }, { version: { code: 1, stdout: "" } }]) {
    const ps = (cmd, args) => {
      if (cmd !== "powershell") return undefined;
      const s = args[3] ?? "";
      if (s.includes(P.WIN_SESSIONS)) return "100\t200\r\n";
      if (s.includes(P.WIN_SUBS)) return 'agent-a1\t1796513000 1796513100\t{"agentType":"Explore","description":"Scan the repo"}\n';
      if (s.includes(P.WIN_NOTES)) return "OFF\t10\n";
      return "";
    };
    const calls = herdr({
      win: { platform: "windows" }, app: APP, hcGet: { pid: 100, created_ms: 0, cwd: "C:\\p" },
      files: { "C:/Users/u/.claude/sessions/200.json": JSON.stringify({ sessionId: SID, cwd: "C:\\p" }) },
      exec: winHelper({ ...state, ps }),
    });
    const { v, poll } = await view();
    await poll();
    await poll();
    const probes = calls.filter((c) => String(c[0]).includes("herdrplus-probe"));
    assert.ok(probes.every((c) => c[1] === "version"), "never a round");
    // Own bin/ then files-plus, changes-plus; x64 then arm64: six handshakes, once.
    assert.equal(probes.length, 6, JSON.stringify(state));
    const used = new Set(calls.map((c) => c[0]));
    for (const t of WIN_TOOLS) assert.ok(!used.has(t), `ran ${t}`);
    assert.ok(used.has("powershell"));
    assert.deepEqual(rowsOf(v, "t1"), [["claude", "Scan the repo"]]);
    // 10 minutes later the helper is asked again.
    const real = Date.now;
    Date.now = () => real() + 601000;
    try { await poll(); } finally { Date.now = real; }
    assert.equal(calls.filter((c) => String(c[0]).includes("herdrplus-probe")).length, 12);
  }
});

test("native Windows: a failing helper round turns it off (PowerShell next poll, clean state); 10 minutes later it is back", async () => {
  const state = {};
  state.ps = (cmd, args) => {
    if (cmd !== "powershell") return undefined;
    const s = args[3] ?? "";
    if (s.includes(P.WIN_ALIVE)) return "100\r\n200\r\nOK\r\n";
    if (s.includes(P.WIN_SESSIONS)) return "100\t200\r\n";
    if (s.includes(P.WIN_SUBS)) return 'agent-a1\t1796513000 1796513100\t{"agentType":"Explore","description":"From PowerShell"}\n';
    if (s.includes(P.WIN_NOTES)) return "OFF\t10\n";
    return "";
  };
  const calls = herdr({
    win: { platform: "windows" }, app: APP, terms: [WTERMS[0]], hcGet: { pid: 100, created_ms: 0, cwd: "C:\\p" },
    files: { "C:/Users/u/.claude/sessions/200.json": JSON.stringify({ sessionId: SID, cwd: "C:\\p" }) },
    exec: winHelper(state),
  });
  const { v, poll } = await view();
  await poll();
  await poll();
  assert.deepEqual(rowsOf(v, "t1").slice(0, 1), [["claude", "Scan the repo"]]);
  // The round exits 1: no rows rather than old ones, and the helper is off.
  state.round = () => ({ code: 1, stdout: "" });
  await poll();
  assert.deepEqual(rowsOf(v, "t1"), []);
  const before = calls.length;
  await poll();
  await poll();
  const since = calls.slice(before);
  assert.ok(since.some((c) => c[0] === "powershell"), "PowerShell path");
  assert.ok(!since.some((c) => c[0] === PROBE), "the helper is not asked inside 10 minutes");
  assert.deepEqual(rowsOf(v, "t1"), [["claude", "From PowerShell"]]);
  assert.ok(v.alive, "PowerShell's liveness answer is in use");
  // 10 minutes later: found again, the round path starts clean (no PowerShell liveness left over).
  delete state.round;
  const real = Date.now;
  Date.now = () => real() + 601000;
  try { await poll(); await poll(); } finally { Date.now = real; }
  assert.equal(v.alive, null);
  assert.deepEqual(rowsOf(v, "t1").slice(0, 1), [["claude", "Scan the repo"]]);
  assert.ok(calls.at(-1)[0] === PROBE && calls.at(-1)[1] === "round");
});

test("native Windows: a round with a wrong V line is not read and turns the helper off", async () => {
  const state = { round: () => "V\t2\t9.0.0\tx64\nP 100 4 01:00 C:/x/pwsh\n" };
  const calls = herdr({ win: { platform: "windows" }, app: APP, terms: [WTERMS[0]], hcGet: { pid: 100, created_ms: 0, cwd: "C:\\p" }, exec: winHelper(state) });
  const { v, poll } = await view();
  await poll();
  assert.equal(v.procs.size, 0, "nothing read from the wrong protocol");
  await poll();
  assert.equal(calls.filter((c) => c[0] === PROBE && c[1] === "round").length, 1);
});
