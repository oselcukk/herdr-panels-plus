// helper.js (finding and running herdrplus-probe) through its API only: find(mod), enc(s), run(h, args, opts),
// as files-plus and changes-plus use it. exec is a stand-in (standin.mjs); nothing runs on this machine.
// helper.js keeps its state per module instance: each test imports a fresh one.
import "./stubs/hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { standIn, dec, isHelper } from "./standin.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const APP = "C:\\Users\\me\\.config\\herdr-app";
let n = 0;
const fresh = () => import(`../../mods/files-plus/helper.js?fresh=${++n}`);
const H = await fresh();

async function host(exec) {
  for (const s of Object.getOwnPropertySymbols(globalThis)) if (String(s.description).startsWith("herdr.plus.helper")) delete globalThis[s];
  globalThis.__herdr = { window: () => ({ platform: "windows" }), settings: () => ({}), appHome: () => APP, exec };
  return fresh();
}

test("helper.js is byte-identical in files-plus and changes-plus (and agents-plus once it has one)", () => {
  const a = readFileSync(`${repo}mods/files-plus/helper.js`);
  assert.ok(a.equals(readFileSync(`${repo}mods/changes-plus/helper.js`)));
  if (existsSync(`${repo}mods/agents-plus/helper.js`)) assert.ok(a.equals(readFileSync(`${repo}mods/agents-plus/helper.js`)), "agents-plus");
});

test("enc: [A-Za-z0-9.-] literal, every other UTF-8 byte _HH; round-trips", () => {
  assert.equal(H.enc("C:\\a b\\"), "u:C_3A_5Ca_20b_5C");
  assert.equal(H.enc("x.y-Z09"), "u:x.y-Z09");
  assert.equal(H.enc(""), "u:");
  assert.equal(H.enc("ü"), "u:_C3_BC");
  assert.equal(H.enc("_"), "u:_5F");
  for (const s of ["C:\\Users\\me\\it's \"q\" ,;&|^%!", "\\\\srv\\share\\ünï €\\", "a\tb\nc", "😀/x"]) {
    const e = H.enc(s);
    assert.match(e, /^u:[A-Za-z0-9._-]*$/, s);
    assert.equal(dec(e), s);
  }
});

test("find: the mod's own bin/ first, x64 handshake", async () => {
  const s = standIn({ version: "V\t1\t0.2.0\tx64\n" });
  const H = await host(s.exec);
  const h = await H.find("files-plus");
  assert.equal(h.path, `${APP}\\mods\\files-plus\\bin\\herdrplus-probe-x64.exe`);
  assert.equal(h.arch, "x64");
  assert.deepEqual(s.calls.map((c) => c.args), [["version"]]);
  // Cached: no second handshake.
  assert.equal(await H.find("files-plus"), h);
  assert.equal(s.calls.length, 1);
});

test("find: an arm64 machine switches to the arm64 build; x64 that cannot start falls to arm64", async () => {
  let s = standIn({ version: { x64: "V\t1\t0.2.0\tarm64", arm64: "V\t1\t0.2.0\tarm64" } });
  let h = await (await host(s.exec)).find("files-plus");
  assert.equal(h.arch, "arm64");
  assert.ok(h.path.endsWith("\\files-plus\\bin\\herdrplus-probe-arm64.exe"));
  s = standIn({ missing: ["x64"], version: { arm64: "V\t1\t0.2.0\tarm64" } });
  h = await (await host(s.exec)).find("files-plus");
  assert.equal(h.arch, "arm64");
  // An arm64 machine whose arm64 build does not answer keeps the emulated x64 one.
  s = standIn({ missing: ["arm64"], version: { x64: "V\t1\t0.2.0\tarm64" } });
  h = await (await host(s.exec)).find("files-plus");
  assert.equal(h.arch, "x64");
});

test("find: changes-plus looks in its own bin/, then files-plus's, then agents-plus's", async () => {
  const own = `${APP}\\mods\\changes-plus\\bin\\`, files = `${APP}\\mods\\files-plus\\bin\\`;
  const s = standIn({ missing: [`${own}herdrplus-probe-x64.exe`, `${own}herdrplus-probe-arm64.exe`] });
  const H = await host(s.exec);
  const h = await H.find("changes-plus");
  assert.equal(h.path, `${files}herdrplus-probe-x64.exe`);
  assert.deepEqual(s.calls.map((c) => c.cmd), [`${own}herdrplus-probe-x64.exe`, `${own}herdrplus-probe-arm64.exe`, `${files}herdrplus-probe-x64.exe`]);
});

test("find: no helper, a wrong protocol or a failing version -> null, asked again only after 10 minutes", async () => {
  for (const opts of [{ missing: ["x64", "arm64"] }, { version: "V\t2\t9.0.0\tx64" }, { version: { x64: null, arm64: null } }, { version: "garbage" }]) {
    const s = standIn(opts);
    const H = await host(s.exec);
    assert.equal(await H.find("files-plus"), null, JSON.stringify(opts));
    const n = s.calls.length;
    assert.ok(n > 0);
    assert.equal(await H.find("files-plus"), null);
    assert.equal(s.calls.length, n, "cached for the retry window");
  }
});

test("run: exec of the helper's path; a helper that cannot start is dropped until the retry", async () => {
  let fail = false;
  const s = standIn({ sub: { roots: () => { if (fail) throw new Error("blocked"); return "x\ty\n"; } } });
  const H = await host(s.exec);
  const h = await H.find("files-plus");
  const r = await H.run(h, ["roots", H.enc("C:\\x")], { timeout: 5 });
  assert.equal(r.stdout, "x\ty\n");
  const last = s.calls.at(-1);
  assert.ok(isHelper(last.cmd) && last.cmd === h.path);
  assert.deepEqual(last.args, ["roots", "u:C_3A_5Cx"]);
  assert.equal(last.opts.timeout, 5);
  fail = true;
  await assert.rejects(H.run(h, ["roots"]));
  assert.equal(await H.find("files-plus"), null);
});
