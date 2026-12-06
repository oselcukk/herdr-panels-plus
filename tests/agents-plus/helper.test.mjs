// mods/agents-plus/helper.js (copied byte-identical into files-plus and changes-plus): finding herdrplus-probe
// (lookup order, version handshake, arch switch, 10-minute retry), turning it off when it misbehaves, and the
// u: argument encoding. The helper is a stand-in (fixtures/probe-standin.mjs) run through Herdr's exec double.
import "./stubs/hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const STANDIN = fileURLToPath(new URL("./fixtures/probe-standin.mjs", import.meta.url));
let n = 0;
// A fresh helper.js (its state is per module instance, as per mod in Herdr).
const fresh = () => import(`../../mods/agents-plus/helper.js?t=${++n}`);

// An app home with the given mods' bin/ (files: name -> probe.json entry, or true for defaults).
function appHome(mods) {
  const base = mkdtempSync(join(tmpdir(), "hpp-helper-"));
  for (const [mod, files] of Object.entries(mods)) {
    const bin = join(base, "mods", mod, "bin");
    mkdirSync(bin, { recursive: true });
    const cfg = {};
    for (const [f, c] of Object.entries(files)) { writeFileSync(join(bin, f), ""); if (c !== true) cfg[f] = c; }
    writeFileSync(join(bin, "probe.json"), JSON.stringify(cfg));
  }
  return base;
}

// Herdr double: exec of an .exe that exists runs the stand-in; a missing one cannot start.
function herdr(base) {
  const calls = [];
  globalThis.__herdr = {
    appHome: () => base,
    exec: async (cmd, args = [], opt) => {
      calls.push([cmd, ...args]);
      if (!existsSync(cmd)) throw new Error(`cannot start ${cmd}: program not found`);
      const r = spawnSync(process.execPath, [STANDIN, cmd, ...args], { encoding: "utf8" });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
  };
  return calls;
}

// Date.now moved forward by `ms` while `f` runs.
async function later(ms, f) {
  const real = Date.now;
  Date.now = () => real() + ms;
  try { return await f(); } finally { Date.now = real; }
}

const X64 = "herdrplus-probe-x64.exe", A64 = "herdrplus-probe-arm64.exe";
const bin = (base, mod, f) => join(base, "mods", mod, "bin", f);

test("enc: [A-Za-z0-9.-] literal, every other UTF-8 byte _HH (upper-case hex)", async () => {
  const H = await fresh();
  assert.equal(H.enc("abc-XYZ.09"), "u:abc-XYZ.09");
  assert.equal(H.enc(""), "u:");
  assert.equal(H.enc("C:\\Users\\a b\\"), "u:C_3A_5CUsers_5Ca_20b_5C");
  assert.equal(H.enc("a_b"), "u:a_5Fb");
  assert.equal(H.enc("x,y\"z'"), "u:x_2Cy_22z_27");
  assert.equal(H.enc("ğü"), "u:_C4_9F_C3_BC");
  assert.equal(H.enc("€"), "u:_E2_82_AC");
  assert.equal(H.enc("😀"), "u:_F0_9F_98_80");
  assert.equal(H.enc("\uD800"), "u:_EF_BF_BD", "a lone surrogate is U+FFFD");
  assert.equal(H.enc("\t\n"), "u:_09_0A");
  // Round trip: decoding _HH gives the UTF-8 bytes back.
  const s = "C:/Ünïcödé dir/日本/file name,1.txt";
  const dec = (e) => Buffer.from(e.slice(2).replace(/_([0-9A-F]{2})|([A-Za-z0-9.-])/g, (m, h, c) => (h ? `%${h}` : `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`)).split("%").slice(1).map((x) => parseInt(x, 16))).toString("utf8");
  assert.equal(dec(H.enc(s)), s);
  assert.match(H.enc(s), /^u:[A-Za-z0-9._-]*$/);
});

test("parseVersion: V line fields, arch aliases, junk", async () => {
  const H = await fresh();
  assert.deepEqual(H.parseVersion("V\t1\t0.1.0\tx64\n"), { protocol: "1", version: "0.1.0", arch: "x64" });
  assert.deepEqual(H.parseVersion("V\t1\t0.1.0\tARM64\r\nP 1 0 00:01 x\n"), { protocol: "1", version: "0.1.0", arch: "arm64" });
  assert.equal(H.parseVersion("V\t1\t0.1.0\taarch64").arch, "arm64");
  assert.equal(H.parseVersion("V\t1\t0.1.0\tamd64").arch, "x64");
  assert.equal(H.parseVersion("V\t2\t9.0.0\tx64").protocol, "2");
  assert.equal(H.parseVersion(""), null);
  assert.equal(H.parseVersion("P 1 0 00:01 x\nV\t1\t0.1.0\tx64"), null, "only the first line");
  assert.equal(H.parseVersion("V\t"), null);
});

test("find: the mod's own x64 build, after its version handshake; cached", async () => {
  const base = appHome({ "agents-plus": { [X64]: true } });
  const calls = herdr(base);
  const H = await fresh();
  const h = await H.find("agents-plus");
  assert.equal(h.path, bin(base, "agents-plus", X64));
  assert.equal(h.arch, "x64");
  assert.equal(h.version, "0.1.0");
  assert.deepEqual(calls, [[h.path, "version"]]);
  assert.equal(await H.find("agents-plus"), h);
  assert.equal(calls.length, 1, "the handshake is cached");
  rmSync(base, { recursive: true, force: true });
});

test("find: arm64 machine -> the native arm64 build; without it the x64 build (emulated)", async () => {
  {
    const base = appHome({ "agents-plus": { [X64]: { arch: "arm64" }, [A64]: true } });
    const calls = herdr(base);
    const H = await fresh();
    const h = await H.find("agents-plus");
    assert.equal(h.path, bin(base, "agents-plus", A64));
    assert.equal(h.arch, "arm64");
    assert.deepEqual(calls.map((c) => c[1]), ["version", "version"]);
    rmSync(base, { recursive: true, force: true });
  }
  {
    const base = appHome({ "agents-plus": { [X64]: { arch: "arm64" } } });
    herdr(base);
    const H = await fresh();
    const h = await H.find("agents-plus");
    assert.equal(h.path, bin(base, "agents-plus", X64));
    assert.equal(h.arch, "x64");
    rmSync(base, { recursive: true, force: true });
  }
});

test("find: x64 build missing or failing -> arm64 build", async () => {
  for (const x of [null, { version: { code: 1 } }, { protocol: "2" }]) {
    const files = { [A64]: true };
    if (x) files[X64] = x;
    const base = appHome({ "agents-plus": files });
    herdr(base);
    const H = await fresh();
    const h = await H.find("agents-plus");
    assert.equal(h?.path, bin(base, "agents-plus", A64), JSON.stringify(x));
    rmSync(base, { recursive: true, force: true });
  }
});

test("find: lookup order is the mod's own bin/, then files-plus, agents-plus, changes-plus", async () => {
  const base = appHome({ "files-plus": { [X64]: true }, "agents-plus": { [X64]: true } });
  const calls = herdr(base);
  const H = await fresh();
  const h = await H.find("changes-plus");
  assert.equal(h.path, bin(base, "files-plus", X64));
  assert.deepEqual(calls.map((c) => c[0]), [bin(base, "changes-plus", X64), bin(base, "changes-plus", A64), bin(base, "files-plus", X64)]);
  const H2 = await fresh();
  assert.equal((await H2.find("agents-plus")).path, bin(base, "agents-plus", X64), "own bin/ first");
  rmSync(base, { recursive: true, force: true });
});

test("find: none usable -> null; not asked again for 10 minutes, then found", async () => {
  for (const cfg of [null, { protocol: "2" }, { version: { code: 3 } }, { version: { v: false } }]) {
    const base = appHome({ "agents-plus": cfg ? { [X64]: cfg, [A64]: cfg } : {} });
    const calls = herdr(base);
    const H = await fresh();
    assert.equal(await H.find("agents-plus"), null, JSON.stringify(cfg));
    const tries = calls.length;
    assert.ok(tries >= 2);
    assert.equal(await later(H.RETRY_MS - 5000, () => H.find("agents-plus")), null);
    assert.equal(calls.length, tries, "no new handshake inside 10 minutes");
    // A good build appears; after 10 minutes it is found.
    writeFileSync(bin(base, "agents-plus", X64), "");
    writeFileSync(join(base, "mods", "agents-plus", "bin", "probe.json"), "{}");
    const h = await later(H.RETRY_MS + 1000, () => H.find("agents-plus"));
    assert.equal(h?.path, bin(base, "agents-plus", X64));
    rmSync(base, { recursive: true, force: true });
  }
});

test("find: no appHome -> null; concurrent calls share one lookup", async () => {
  globalThis.__herdr = { exec: async () => { throw new Error("no"); } };
  const H = await fresh();
  assert.equal(await H.find("agents-plus"), null);
  const base = appHome({ "agents-plus": { [X64]: true } });
  const calls = herdr(base);
  const H2 = await fresh();
  const [a, b] = await Promise.all([H2.find("agents-plus"), H2.find("agents-plus")]);
  assert.equal(a, b);
  assert.equal(calls.length, 1);
  rmSync(base, { recursive: true, force: true });
});

test("find: a backslashed appHome gives a backslashed path", async () => {
  const seen = [];
  globalThis.__herdr = {
    appHome: () => "C:\\Users\\u\\.config\\herdr-app",
    exec: async (cmd) => { seen.push(cmd); return { code: 0, stdout: "V\t1\t0.1.0\tx64\n", stderr: "" }; },
  };
  const H = await fresh();
  const h = await H.find("agents-plus");
  assert.equal(h.path, "C:\\Users\\u\\.config\\herdr-app\\mods\\agents-plus\\bin\\herdrplus-probe-x64.exe");
});

test("run: round output passes; exit code, missing or wrong V line, or no start turn the helper off for 10 minutes", async () => {
  const cases = [
    [{ round: { code: 1 } }, /exit 1/],
    [{ round: { v: false, body: "P 1 0 00:01 x\n" } }, /protocol missing/],
    [{ protocol: "1", round: { body: "" } }, null],
  ];
  for (const [cfg, err] of cases) {
    const base = appHome({ "agents-plus": { [X64]: cfg } });
    const calls = herdr(base);
    const H = await fresh();
    const h = await H.find("agents-plus");
    assert.ok(h);
    if (!err) {
      const r = await H.run(h, ["round", "X:12"], { timeout: 15000 });
      assert.equal(r.stdout, "V\t1\t0.1.0\tx64\n");
      assert.deepEqual(calls.at(-1), [h.path, "round", "X:12"]);
      assert.equal(await H.find("agents-plus"), h, "still on");
      // Gone between rounds (deleted, or blocked by security software): cannot start -> off.
      rmSync(h.path);
      await assert.rejects(H.run(h, ["round"]), /cannot start/);
    } else await assert.rejects(H.run(h, ["round"]), err);
    const tries = calls.length;
    assert.equal(await H.find("agents-plus"), null, "off");
    assert.equal(calls.length, tries);
    writeFileSync(h.path, "");
    writeFileSync(join(base, "mods", "agents-plus", "bin", "probe.json"), "{}");
    assert.equal((await later(H.RETRY_MS + 1000, () => H.find("agents-plus")))?.path, h.path, "found again after 10 minutes");
    rmSync(base, { recursive: true, force: true });
  }
});

test("run: a later protocol in the V line turns the helper off", async () => {
  const base = appHome({ "agents-plus": { [X64]: true } });
  herdr(base);
  const H = await fresh();
  const h = await H.find("agents-plus");
  writeFileSync(join(base, "mods", "agents-plus", "bin", "probe.json"), JSON.stringify({ [X64]: { protocol: "2" } }));
  await assert.rejects(H.run(h, ["round"]), /protocol 2/);
  assert.equal(await H.find("agents-plus"), null);
  rmSync(base, { recursive: true, force: true });
});

test("run: trash and reveal exit codes are answers (§7), not failures", async () => {
  const base = appHome({ "agents-plus": { [X64]: { trash: { code: 2 } } } });
  herdr(base);
  const H = await fresh();
  const h = await H.find("agents-plus");
  const r = await H.run(h, ["trash", H.enc("C:\\x\\y.txt")]);
  assert.equal(r.code, 2);
  assert.equal(await H.find("agents-plus"), h, "still on");
  assert.ok(readFileSync(join(base, "mods", "agents-plus", "bin", "calls.log"), "utf8").includes("trash u:C_3A_5Cx_5Cy.txt"));
  rmSync(base, { recursive: true, force: true });
});
