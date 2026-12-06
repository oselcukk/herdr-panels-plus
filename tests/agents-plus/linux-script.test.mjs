// LINUX_SCRIPT run for real (macOS /bin/sh) against a made-up home: GNU stat, ps and tail are stand-ins on
// PATH, /proc is a folder of the test's own, sqlite3 is left off PATH so the python3 fallback answers.
// Run: node --test tests/agents-plus
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, rmSync, symlinkSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as P from "../../mods/agents-plus/platform.js";

// LINUX_SCRIPT is POSIX sh against a fake /proc, with symlinked tools: Linux and macOS only.
const POSIX = process.platform !== "win32";
const NOT_HERE = "LINUX_SCRIPT runs in /bin/sh with symlinked POSIX tools and a fake /proc; there is none on Windows";
const which = (t) => (POSIX ? spawnSync("/bin/sh", ["-c", `command -v ${t}`], { encoding: "utf8" }).stdout?.trim() ?? "" : "");
const PY = which("python3");
const NEED = ["id", "sed", "grep", "tr", "cut", "sort", "basename", "readlink", "perl", "cat", "uniq", "head"];

// A sandbox: HOME, a fake /proc, and a bin folder holding only the tools the script may use.
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "agents-plus-ls-"));
  const home = join(root, "home"), proc = join(root, "proc"), bin = join(root, "bin"), log = join(root, "tail.log");
  for (const d of [home, proc, bin]) mkdirSync(d);
  for (const t of NEED) { const p = which(t); if (p) symlinkSync(p, join(bin, t)); }
  if (PY) symlinkSync(PY, join(bin, "python3"));
  const shim = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  shim("ps", "exit 0");
  // GNU stat -c on top of BSD stat -f (%W birth, %Y mtime, %s size).
  shim("stat", '[ "$1" = -c ] || exit 1; fmt=$(printf %s "$2" | sed \'s/%W/%B/g; s/%Y/%m/g; s/%s/%z/g\'); shift 2; exec /usr/bin/stat -f "$fmt" "$@"');
  shim("tail", `printf '%s\\n' "$*" >> '${log}'; exec /usr/bin/tail "$@"`);
  const script = P.LINUX_SCRIPT.replaceAll("/proc/", `${proc}/`);
  assert.notEqual(script, P.LINUX_SCRIPT);
  const run = (args) => {
    writeFileSync(log, "");
    const out = execFileSync("/bin/sh", ["-c", script, "agents-plus", ...args], { env: { PATH: bin, HOME: home }, encoding: "utf8" });
    return { out, tails: readFileSync(log, "utf8").split("\n").filter(Boolean) };
  };
  return { root, home, proc, bin, run, done: () => rmSync(root, { recursive: true, force: true }) };
}

const PARENT = "11111111-2222-3333-4444-555555555555";
const CHILD = "66666666-7777-8888-9999-000000000000";

test("LINUX_SCRIPT, no sqlite3: the python3 fallback still reports a completed Codex child", { skip: (!POSIX && NOT_HERE) || (!PY && "python3 not installed") }, () => {
  const s = sandbox();
  try {
    assert.equal(existsSync(join(s.bin, "sqlite3")), false);
    const cx = join(s.home, ".codex"), ses = join(cx, "sessions");
    mkdirSync(ses, { recursive: true });
    const pr = join(ses, `rollout-2026-12-06T10-00-00-${PARENT}.jsonl`), cr = join(ses, `rollout-2026-12-06T10-01-00-${CHILD}.jsonl`);
    writeFileSync(pr, '{"type":"event_msg","payload":{"type":"task_started"}}\n');
    writeFileSync(cr, '{"type":"event_msg","payload":{"type":"task_started"}}\n{"type":"event_msg","payload":{"type":"task_complete"}}\n');
    execFileSync(PY, ["-c", `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.execute("create table threads (id text, name text, cwd text, created_at_ms integer, rollout_path text, agent_nickname text, agent_path text, model text, reasoning_effort text)")
c.execute("create table thread_spawn_edges (parent_thread_id text, child_thread_id text)")
c.execute("insert into threads values (?,?,?,?,?,?,?,?,?)", (sys.argv[2], "main", "/p", 1, sys.argv[4], None, None, "gpt-6.2", "high"))
c.execute("insert into threads values (?,?,?,?,?,?,?,?,?)", (sys.argv[3], "kid ü", "/p", 2, sys.argv[5], "Ada", "/root/kid", "gpt-6.2", "low"))
c.execute("insert into thread_spawn_edges values (?,?)", (sys.argv[2], sys.argv[3]))
c.commit()`, join(cx, "state_5.sqlite"), PARENT, CHILD, pr, cr]);
    // Codex process 4242 holds the parent's rollout open (as /proc/<pid>/fd shows it).
    mkdirSync(join(s.proc, "4242", "fd"), { recursive: true });
    symlinkSync(pr, join(s.proc, "4242", "fd", "7"));

    const { out } = s.run(["X:4242"]);
    const g = P.parseRound(out);
    assert.deepEqual([...g.open], [PARENT]);
    assert.deepEqual(g.rows.map((r) => [r.id, r.parent]).sort(), [[PARENT, null], [CHILD, PARENT]].sort());
    assert.equal(g.rows.find((r) => r.id === CHILD).name, "kid ü");
    // Both rollouts get a state line; the child's says it is over.
    assert.equal(g.st.get(cr)?.running, false, out);
    assert.equal(g.st.get(pr)?.running, true);
    assert.ok(g.st.get(cr).end > 0);
  } finally { s.done(); }
});

const SID = "8564702f-0ac0-41cb-81df-fc3e391e5d56";

test("LINUX_SCRIPT: the model scan is skipped while the transcript is unchanged (an empty scan too)", { skip: !POSIX && NOT_HERE }, () => {
  const s = sandbox();
  try {
    const dir = join(s.home, ".claude", "projects", "-p");
    mkdirSync(dir, { recursive: true });
    const tr = join(dir, `${SID}.jsonl`);
    writeFileSync(tr, '{"type":"user","message":"hi"}\n');
    const scans = (tails) => tails.filter((t) => /^-c (262144|4194304) /.test(t)).length;

    // No assistant turn yet: scanned once, an empty model with its key.
    let r = s.run([`C:-p:${SID}:0`]);
    let g = P.parseRound(r.out);
    assert.equal(scans(r.tails), 2, "both ends read once");
    assert.equal(g.models.has(SID), false);
    const k0 = g.modelKeys.get(SID);
    assert.match(k0 ?? "", /^\d+-\d+$/);
    const off = g.notes.get(SID).find((e) => e.t === "O").n;
    // Same size and mtime: no scan, no M line, notes still read.
    r = s.run([`C:-p:${SID}:${off}:${k0}`]);
    g = P.parseRound(r.out);
    assert.equal(scans(r.tails), 0, r.tails.join("|"));
    assert.equal(g.modelKeys.has(SID), false);
    assert.ok(g.notes.get(SID).some((e) => e.t === "O"));

    // The transcript grows: scanned again, the new key and the model.
    appendFileSync(tr, '{"type":"assistant","message":{"model":"claude-opus-5-5"}}\n');
    r = s.run([`C:-p:${SID}:${off}:${k0}`]);
    g = P.parseRound(r.out);
    assert.equal(scans(r.tails), 1);
    assert.equal(g.models.get(SID), "claude-opus-5-5");
    const k1 = g.modelKeys.get(SID);
    assert.notEqual(k1, k0);
    r = s.run([`C:-p:${SID}:0:${k1}`]);
    assert.equal(scans(r.tails), 0);
    assert.equal(P.parseRound(r.out).models.has(SID), false);
  } finally { s.done(); }
});
