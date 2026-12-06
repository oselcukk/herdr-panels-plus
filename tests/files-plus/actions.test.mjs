// files-plus actions.js against a Herdr test double (tests/shared/stubs) and a stand-in helper
// (tests/shared/standin.mjs): the commands Reveal and Delete run per platform. Nothing runs on this machine:
// exec only records.
import "../shared/stubs/hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { standIn, isHelper } from "../shared/standin.mjs";

function herdr(win, set, answer) {
  const calls = [];
  globalThis.__herdr = {
    window: () => win, settings: () => set,
    exec: async (cmd, args = []) => { calls.push([cmd, ...args]); return { code: 0, stdout: answer(cmd, args) ?? "", stderr: "" }; },
  };
  return calls;
}
const tools = (list) => { globalThis[Symbol.for("herdr.plus.files.tools.v1")] = { list, at: Date.now(), busy: 0 }; };

test("WSL Reveal: a trailing space in the name survives wslpath's output", async () => {
  const A = await import("../../mods/files-plus/actions.js");
  tools(["gio", "wslpath", "powershell.exe"]);
  const calls = herdr({ platform: "windows" }, { wsl: "Ubuntu" }, (cmd) => (cmd === "wslpath" ? "\\\\wsl.localhost\\Ubuntu\\home\\u\\notes \n" : ""));
  await A.reveal({ path: "/home/u/notes ", kind: "file", root: "/home/u" });
  const ps = calls.find((c) => c[0] === "powershell.exe");
  assert.ok(ps, "powershell.exe ran");
  assert.ok(ps.at(-1).includes("'\\\\wsl.localhost\\Ubuntu\\home\\u\\notes '"), ps.at(-1));
});

test("WSL Reveal: empty wslpath output is an error, Explorer is not started", async () => {
  const A = await import("../../mods/files-plus/actions.js");
  tools(["wslpath", "powershell.exe"]);
  const calls = herdr({ platform: "windows" }, { wsl: "Ubuntu" }, () => "\n");
  await assert.rejects(A.reveal({ path: "/home/u/a", kind: "file", root: "/home/u" }), /no Windows path/);
  assert.ok(!calls.some((c) => c[0] === "powershell.exe"));
});

test("native Windows Delete without a helper: refused before any command runs", async () => {
  const A = await import("../../mods/files-plus/actions.js");
  globalThis[Symbol.for("herdr.plus.files.tools.v1")] = { list: [], helper: null, flags: null, at: Date.now(), busy: 0 };
  const calls = herdr({ platform: "windows" }, {}, () => "");
  await assert.rejects(A.trashEntry({ path: "C:\\r\\a.txt", kind: "file", root: "C:\\r" }), /not available on Windows/);
  assert.deepEqual(calls, []);
});

// ---- native Windows with the helper ----
// helper.js keeps its lookup in its module, which every copy of actions.js shares; a helper turned off stays
// off for 10 minutes. Each setup moves the clock past that, so no test inherits another's off state.
let fresh = 0, skew = 0;
const realNow = Date.now;
Date.now = () => realNow() + skew;
async function windows(opts) {
  skew += 11 * 60000;
  delete globalThis[Symbol.for("herdr.plus.files.tools.v1")];
  const s = standIn(opts);
  globalThis.__herdr = { window: () => ({ platform: "windows" }), settings: () => ({}), appHome: () => "C:\\Users\\me\\.config\\herdr-app", exec: s.exec };
  const n = ++fresh;
  const A = await import(`../../mods/files-plus/actions.js?w=${n}`);
  // Probe as main.js does when the panel opens (cx.spawn runs the task now).
  let task;
  A.probeTools({ spawn: (fn) => { task = fn(); } });
  await task;
  return { A, s };
}
const file = { path: "C:\\r\\it's ‘x’, ünï.txt", kind: "file", root: "C:\\r" };
const powershells = (s) => s.calls.filter((c) => c.cmd === "powershell");

test("native Windows: Delete shows only with a helper whose version names \"trash\"", async () => {
  const { buildMenu } = await import("../../mods/files-plus/fsops.js");
  const cases = [
    [{ version: "V\t1\t0.3.0\tx64\ttrash\n" }, true],
    [{ version: "V\t1\t0.3.0\tx64\treveal,trash" }, true],
    [{ version: "V\t1\t0.3.0\tx64\ntrash on\n" }, true],
    [{ version: "V\t1\t0.3.0\tx64\ntrash off\n" }, false],
    [{ version: "V\t1\t0.3.0\tx64" }, false], // built without Delete
    [{ version: "V\t1\t0.3.0\tx64\treveal" }, false],
    [{ version: "V\t1\t0.3.0\tx64\ttrashy" }, false],
    [{ version: "V\t2\t0.3.0\tx64\ttrash" }, false], // another protocol: no helper at all
    [{ missing: ["x64", "arm64"] }, false],
  ];
  for (const [opts, shown] of cases) {
    const { A } = await windows(opts);
    const pl = A.placeOf(file);
    const ids = buildMenu(file, pl, true).map((i) => i.id);
    assert.equal(ids.includes("trash"), shown, JSON.stringify(opts));
    assert.equal(pl.reveal, "Reveal in Explorer");
    if (shown) assert.deepEqual(pl.trash, { go: "Move to Recycle Bin", bin: "the Recycle Bin", note: "If Windows cannot recycle it, Windows asks before deleting it for good." });
  }
});

test("native Windows Delete: the helper's trash with the encoded path; success checks the item is gone", async () => {
  let got = null;
  const { A, s } = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: (a, raw) => { got = { a, raw }; return { code: 0 }; } } });
  // The exists check after it (PowerShell: exit 1 = absent) says the item is gone.
  let present = false;
  globalThis.__herdr.exec = async (cmd, args, o) => (cmd === "powershell" ? (s.calls.push({ cmd, args, opts: o }), { code: present ? 0 : 1, stdout: "", stderr: "" }) : s.exec(cmd, args, o));
  assert.equal(await A.trashEntry(file), "trashed");
  assert.deepEqual(got.a, [file.path]);
  assert.match(got.raw[0], /^u:[A-Za-z0-9._-]+$/);
  const ps = powershells(s);
  assert.equal(ps.length, 1, "only the exists check");
  assert.ok(!/Remove-Item|VisualBasic|Delete/.test(ps[0].args.at(-1)));
  // Exit 0 but the item is still there: an error, not a success.
  present = true;
  await assert.rejects(A.trashEntry(file), /still there: the Recycle Bin refused it/);
});

test("native Windows Delete: codes that are errors show their own message; nothing else is tried", async () => {
  const cases = [
    [2, /Windows would have deleted it for good without asking \(.*\), so it was left in place/],
    [1, /the Recycle Bin refused it \(access denied\)/],
    [4, /Deleted for good WITHOUT Windows asking/],
    [7, /ended with code 7; nothing else was tried/],
  ];
  for (const [code, msg] of cases) {
    const { A, s } = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: () => ({ code, stderr: "access denied\n" }) } });
    await assert.rejects(A.trashEntry(file), msg, String(code));
    const after = s.calls.filter((c) => !(isHelper(c.cmd) && ["version", "trash"].includes(c.args[0])));
    assert.deepEqual(after, [], `code ${code}: no other command`);
    assert.equal(s.helperCalls().filter((c) => c.args[0] === "trash").length, 1, "trash asked once");
  }
});

test("native Windows Delete: Windows asked and the user said No (3) is not an error; Yes (5) is a delete", async () => {
  // 3: kept. No error, no exists check, nothing else runs.
  const no = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: () => ({ code: 3, stderr: "kept: Windows asked and the answer was no\n" }) } });
  assert.equal(await no.A.trashEntry(file), "kept");
  assert.deepEqual(no.s.calls.filter((c) => !(isHelper(c.cmd) && ["version", "trash"].includes(c.args[0]))), []);
  // 5: deleted for good after the user's Yes; the exists check confirms it is gone.
  const yes = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: () => ({ code: 5 }) } });
  let present = false;
  globalThis.__herdr.exec = async (cmd, args, o) => (cmd === "powershell" ? (yes.s.calls.push({ cmd, args, opts: o }), { code: present ? 0 : 1, stdout: "", stderr: "" }) : yes.s.exec(cmd, args, o));
  assert.equal(await yes.A.trashEntry(file), "deleted");
  assert.equal(powershells(yes.s).length, 1, "only the exists check");
  present = true;
  await assert.rejects(yes.A.trashEntry(file), /still there/);
});

test("native Windows Delete: the helper may wait for Windows' question (long timeout)", async () => {
  let opts = null;
  const { A, s } = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: () => ({ code: 3 }) } });
  const exec = globalThis.__herdr.exec;
  globalThis.__herdr.exec = async (cmd, args, o) => { if (args?.[0] === "trash") opts = o; return exec(cmd, args, o); };
  await A.trashEntry(file);
  assert.ok(s.helperCalls().some((c) => c.args[0] === "trash"));
  assert.ok(opts?.timeout >= 10 * 60 * 1000, JSON.stringify(opts));
});

test("native Windows Delete: a lost helper result is checked, not assumed (still there: not deleted)", async () => {
  const { A, s } = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: () => { throw new Error("timed out"); } } });
  // The exists check (PowerShell exit 0) says the item is still there.
  const exec = globalThis.__herdr.exec;
  globalThis.__herdr.exec = async (cmd, args, o) => (cmd === "powershell" ? (s.calls.push({ cmd, args, opts: o }), { code: 0, stdout: "", stderr: "" }) : exec(cmd, args, o));
  const before = A.bus().dirty;
  await assert.rejects(A.trashEntry(file), /Not deleted: the Recycle Bin helper did not report back \(timed out\); the item is still there/);
  assert.equal(A.bus().dirty, before, "nothing changed: no refresh");
  // Only the helper and the exists check ran; trash was asked once.
  assert.ok(s.calls.every((c) => isHelper(c.cmd) || c.cmd === "powershell"));
  assert.ok(powershells(s).every((c) => !/Remove-Item|VisualBasic|Delete/.test(c.args.at(-1))));
  assert.equal(s.helperCalls().filter((c) => c.args[0] === "trash").length, 1, "trash asked once");
  // That helper is off now: the next Delete is refused before it runs.
  const n = s.calls.length;
  await assert.rejects(A.trashEntry(file), /not available/);
  assert.equal(s.calls.length, n);
});

test("native Windows Delete: the item went but the helper's result was lost: not \"Not deleted\"", async () => {
  // hpp-xplat-adv2 #2: the shell deleted (or recycled) the item, then exec rejected (timeout).
  let present = true;
  const { A, s } = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: () => { present = false; throw new Error("timed out"); } } });
  const exec = globalThis.__herdr.exec;
  globalThis.__herdr.exec = async (cmd, args, o) => (cmd === "powershell" ? (s.calls.push({ cmd, args, opts: o }), { code: present ? 0 : 1, stdout: "", stderr: "" }) : exec(cmd, args, o));
  const before = A.bus().dirty;
  const err = await A.trashEntry(file).then(() => null, (e) => e);
  assert.ok(err, "an error is shown");
  assert.doesNotMatch(err.message, /Not deleted/);
  assert.match(err.message, /Deleted or moved to the Recycle Bin; the result is unknown/);
  assert.ok(A.bus().dirty > before, "the listing refreshes");
  assert.equal(A.bus().gone, file.path);
  assert.equal(s.helperCalls().filter((c) => c.args[0] === "trash").length, 1, "trash asked once");
  // The check itself fails: unknown, never "Not deleted".
  const b = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: () => { throw new Error("timed out"); } } });
  const exec2 = globalThis.__herdr.exec;
  globalThis.__herdr.exec = async (cmd, args, o) => (cmd === "powershell" ? { code: 9, stdout: "", stderr: "boom" } : exec2(cmd, args, o));
  await assert.rejects(b.A.trashEntry(file), /Result unknown: .*check whether it is still there/);
});

test("native Windows Delete: the shown folder and drive roots are refused before the helper runs", async () => {
  const { A, s } = await windows({ version: "V\t1\t0.3.0\tx64\ttrash", sub: { trash: () => ({ code: 0 }) } });
  await assert.rejects(A.trashEntry({ path: "C:\\r", kind: "root", root: "C:\\r" }), /cannot be deleted/);
  await assert.rejects(A.trashEntry({ path: "C:\\", kind: "dir", root: "C:\\" }), /cannot be deleted/);
  await assert.rejects(A.trashEntry({ path: "rel\\x", kind: "file", root: "C:\\r" }), /cannot be deleted/);
  assert.equal(s.helperCalls().length, 0);
});

test("native Windows Reveal: the helper's reveal first; Explorer through PowerShell when it fails or is absent", async () => {
  let r = await windows({ version: "V\t1\t0.3.0\tx64", sub: { reveal: () => ({ code: 0 }) } });
  await r.A.reveal(file);
  assert.deepEqual(r.s.helperCalls().map((c) => c.args[0]), ["reveal"]);
  assert.equal(powershells(r.s).length, 0);
  for (const opts of [
    { version: "V\t1\t0.3.0\tx64", sub: { reveal: () => ({ code: 1, stderr: "no" }) } },
    { version: "V\t1\t0.3.0\tx64", sub: { reveal: () => { throw new Error("blocked"); } } },
    { missing: ["x64", "arm64"] },
  ]) {
    r = await windows(opts);
    await r.A.reveal(file);
    const ps = powershells(r.s);
    assert.equal(ps.length, 1, JSON.stringify(opts));
    assert.ok(ps[0].args.at(-1).includes("explorer.exe"));
    assert.ok(ps[0].args.at(-1).includes("'C:\\r\\it''s ‘‘x’’, ünï.txt'"));
  }
});

test("macOS / Linux / WSL: no helper is looked for", async () => {
  for (const [win, set] of [[{ platform: "macos" }, {}], [{ platform: "linux" }, {}], [{ platform: "windows" }, { wsl: "Ubuntu" }]]) {
    delete globalThis[Symbol.for("herdr.plus.files.tools.v1")];
    const s = standIn({ other: () => "gio\n" });
    globalThis.__herdr = { window: () => win, settings: () => set, appHome: () => "/x", exec: s.exec };
    const A = await import(`../../mods/files-plus/actions.js?p=${++fresh}`);
    let task;
    A.probeTools({ spawn: (fn) => { task = fn(); } });
    await task;
    assert.ok(!s.calls.some((c) => isHelper(c.cmd)), win.platform);
  }
});
