// Differential test (design §11): LINUX_SCRIPT and the helper's core (Linux /proc test host) on one
// fixture home must give equal parseRound results. Linux only (real /proc, GNU stat, perl, python3).
// Run: node helper/tests/differential.mjs <path to herdrplus-probe built for Linux>
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const P = await import(join(here, "..", "..", "mods", "agents-plus", "platform.js"));
const probe = process.argv[2];
assert.ok(probe && existsSync(probe), "usage: node differential.mjs <herdrplus-probe>");

const H = mkdtempSync(join(tmpdir(), "hp-diff-"));
const w = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = [];
// A python3 process holding `files` (and folders) open, with HC_TERMINAL_ID.
async function holder(files, dirs, term) {
  const ready = join(H, `ready-${kids.length}`);
  const code = "import os,sys,time; fs=[open(f,'a') for f in sys.argv[2].split(':') if f]; ds=[os.open(d,os.O_RDONLY) for d in sys.argv[3].split(':') if d]; open(sys.argv[1],'w').write('x'); time.sleep(300)";
  const c = spawn("python3", ["-c", code, ready, files.join(":"), dirs.join(":")], { env: { ...process.env, HC_TERMINAL_ID: term }, stdio: "ignore" });
  kids.push(c);
  for (let i = 0; i < 200 && !existsSync(ready); i++) await sleep(25);
  assert.ok(existsSync(ready), "holder did not start");
  return c.pid;
}

try {
  // Claude
  const SID = "12345678-aaaa-bbbb-cccc-1234567890ab", slug = "-home-me-proj";
  const sleeper = spawn("sleep", ["300"], { stdio: "ignore" }); kids.push(sleeper);
  w(join(H, ".claude/sessions", `${sleeper.pid}.json`), `{"sessionId":"${SID}",\n"cwd":"/home/me/proj"}`);
  w(join(H, ".claude/sessions/1.json"), "{}");
  const pd = join(H, ".claude/projects", slug);
  w(join(pd, SID, "subagents/agent-a1.meta.json"), '{"agentType":"Explore",\n"description":"d"}');
  w(join(pd, SID, "subagents/agent-a1.jsonl"), "{}\n");
  w(join(pd, SID, "subagents/agent-b2.meta.json"), '{"agentType":"Plan"}');
  const l1 = '{"type":"assistant","timestamp":"2026-12-06T00:00:00Z","message":{"model":"claude-opus-5-5"}}\n';
  const l2 = '{"type":"user","timestamp":"2026-12-06T00:00:01Z","c":"<task-id>t_1</task-id> x <status>completed</status><task-id>t-2</task-id><status>killed</status>"}\n';
  w(join(pd, `${SID}.jsonl`), l1 + l2 + '{"type":"assistant","model":"<synthetic>"}\n{"partial');
  // Codex
  const X = join(H, ".codex"), PARENT = "11111111-2222-3333-4444-555555555555", CHILD = "66666666-7777-8888-9999-000000000000";
  w(join(X, "config.toml"), 'model_reasoning_effort = "high"\n model = "gpt-x"\n');
  const rp = join(X, `sessions/2026/12/06/rollout-2026-12-06T01-02-03-${PARENT}.jsonl`), rc = join(X, `sessions/2026/12/06/rollout-2026-12-06T01-02-04-${CHILD}.jsonl`);
  w(rp, '{"payload":{"type":"task_started"}}\n'); w(rc, '{"payload":{"type":"task_complete"}}\n');
  execFileSync("python3", ["-c", `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.executescript("create table threads(id text primary key, name text, cwd text, created_at_ms integer, rollout_path text, agent_nickname text, agent_path text, model text, reasoning_effort text); create table thread_spawn_edges(parent_thread_id text, child_thread_id text);")
c.execute("insert into threads values (?,?,?,?,?,?,?,?,?)", (sys.argv[2],"main","/home/me/proj",1765000000000,sys.argv[4],None,None,"gpt-x","high"))
c.execute("insert into threads values (?,?,?,?,?,?,?,?,?)", (sys.argv[3],None,"/home/me/proj",1765000001000,sys.argv[5],"Ada","/root/ada","gpt-y",None))
c.execute("insert into thread_spawn_edges values (?,?)", (sys.argv[2],sys.argv[3]))
c.commit()`, join(X, "state_5.sqlite"), PARENT, CHILD, rp, rc]);
  const cx = await holder([rp], [], "t42");
  // Antigravity
  const A = join(H, ".gemini/antigravity-cli"), C1 = "aaaaaaaa-1111-2222-3333-444444444444", C2 = "bbbbbbbb-1111-2222-3333-444444444444", SUB = "cccccccc-1111-2222-3333-444444444444";
  w(join(A, "settings.json"), '{\n"model": "gemini-x"}');
  w(join(A, "conversations", `${C1}.db`), "db");
  for (const c of [C1, C2, SUB]) w(join(A, "brain", c, ".system_generated/logs/transcript.jsonl"), `{"c":"${c}"}\n{"type":"x"}\n`);
  w(join(A, "brain", C1, ".system_generated/subagents", `${SUB}.json`), `{"conversationId":"${SUB}",\n"name":"helper"}`);
  const ag = await holder([join(A, "conversations", `${C1}.db`)], [join(A, "brain", C2)], "t5");

  const args = [`C:${slug}:${SID}:0`, `C:${slug}:${SID}:${l1.length}:nope`, `X:${cx}`, `G:${ag}`, `E:${cx}`, `E:${ag}`, `T:none:1`];
  const env = { PATH: process.env.PATH, HOME: H };
  const sh = execFileSync("sh", ["-c", P.LINUX_SCRIPT, "agents-plus", ...args], { env, encoding: "utf8" });
  const hp = execFileSync(probe, ["round", ...args], { env, encoding: "utf8" });
  assert.ok(hp.startsWith("V\t1\t"), hp.slice(0, 80));
  assert.ok(!/^!\t/m.test(hp), `a section failed:\n${hp.split("\n").filter((l) => l.startsWith("!")).join("\n")}`);
  const now = Date.now();
  const norm = (out) => {
    const r = P.parseRound(out, now);
    const mine = new Set([sleeper.pid, cx, ag]);
    const sorted = (x) => JSON.stringify(x, (k, v) => (v instanceof Map ? [...v].sort((a, b) => String(a[0]).localeCompare(String(b[0]))) : v instanceof Set ? [...v].sort() : v));
    const procs = [...r.procs].filter(([pid]) => mine.has(pid)).map(([pid, p]) => ({ pid, ppid: p.ppid, args: p.args, start: p.start })).sort((a, b) => a.pid - b.pid);
    delete r.procs; delete r.kids;
    return { procs, rest: JSON.parse(sorted(r)) };
  };
  const a = norm(sh), b = norm(hp);
  assert.equal(b.procs.length, a.procs.length, "P lines of the fixture processes");
  a.procs.forEach((x, i) => {
    const y = b.procs[i];
    assert.deepEqual([y.pid, y.ppid, y.args], [x.pid, x.ppid, x.args], "P line pid/ppid/args");
    assert.ok(Math.abs(y.start - x.start) <= 2000, `P start ${y.start} vs ${x.start}`);
  });
  assert.deepEqual(b.rest, a.rest);
  // Sanity: the fixture exercised every section.
  const r = P.parseRound(hp, now);
  assert.ok(r.sessions.has(sleeper.pid) && new Set(r.subs.get(SID)?.map((x) => x.id)).size === 2 && r.models.get(SID) === "claude-opus-5-5");
  assert.ok(r.open.has(PARENT) && r.rows.length === 2 && r.st.size === 2 && r.env.get(cx) === "t42");
  assert.ok(r.dpids.get(ag)?.has(C1) && r.dpids.get(ag)?.has(C2) && r.recs.length === 1 && r.tails.has(SUB));
  console.log(`differential: equal parseRound results (${hp.split("\n").length} lines)`);
} finally {
  for (const k of kids) k.kill();
  rmSync(H, { recursive: true, force: true });
}
