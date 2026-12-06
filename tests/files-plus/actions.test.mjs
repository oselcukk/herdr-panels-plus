// files-plus actions.js against a Herdr test double (tests/agents-plus/stubs): the commands Reveal and Delete
// run per platform. Nothing runs on this machine: exec only records.
import "../agents-plus/stubs/hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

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

test("native Windows Delete: refused before any command runs", async () => {
  const A = await import("../../mods/files-plus/actions.js");
  const calls = herdr({ platform: "windows" }, {}, () => "");
  await assert.rejects(A.trashEntry({ path: "C:\\r\\a.txt", kind: "file", root: "C:\\r" }), /not available on Windows/);
  assert.deepEqual(calls, []);
});
