// herdr-panels-plus: finding and running `herdrplus-probe`, the native Windows helper (helper/ in the repo).
// One copy per mod, byte-identical in agents-plus, files-plus and changes-plus: nothing here is about one mod.
//
//   find(mod)          -> Promise<{path, arch, version, mod} | null>  a helper that answered the `version` handshake
//   enc(s)             -> "u:<enc>"  a free-form path argument that survives any quoting layer
//   run(h, args, opts) -> exec(h.path, args, opts), and the helper is turned off when it misbehaves
//   off(h), forget(mod)   turn it off for RETRY_MS / look again at the next find()
//
// Only the caller decides that this is native Windows; find() is never called elsewhere. A helper that is
// missing, cannot start (blocked by security software), speaks another protocol or fails is off: find() then
// gives null, and asks again after RETRY_MS. The caller keeps its own fallback (PowerShell) meanwhile.

import { exec, appHome } from "herdr";

export const PROTOCOL = "1";
// How long a helper that was missing or failed stays off before find() looks again.
export const RETRY_MS = 10 * 60000;
// The `version` handshake's own timeout.
const VERSION_MS = 10000;
// Where to look, after the mod's own bin/: the other mods of the set that ship a copy.
const SIBLINGS = ["files-plus", "agents-plus", "changes-plus"];
// Subcommands whose exit code is an answer (helper/PROTOCOL.md: trash 0 recycled, 3 kept after the user said
// No to Windows' question, 5 deleted after Yes, 2 refused, 1 error, 4 deleted without a question; reveal 0
// or 1), not a sign of a broken helper. Every other subcommand exits 0 or the helper is off.
const ANSWER_CODES = new Set(["trash", "reveal"]);
// Subcommands whose output starts with the `V` line.
const V_FIRST = new Set(["version", "round"]);

// mod -> {h} (found), {h: null, until} (off until then), {pending} (being looked for).
const state = new Map();

// `V\t<protocol>\t<semver>\t<arch>` -> {protocol, version, arch} (arch: the machine's, "x64" or "arm64"), or null.
export function parseVersion(stdout) {
  const first = String(stdout ?? "").split("\n")[0].replace(/\r$/, "");
  const f = first.split("\t");
  if (f[0] !== "V" || !f[1]) return null;
  const a = String(f[3] ?? "").trim().toLowerCase();
  const arch = a === "arm64" || a === "aarch64" ? "arm64" : a === "x64" || a === "x86_64" || a === "amd64" ? "x64" : a || null;
  return { protocol: f[1], version: f[2] ?? "", arch };
}

// The base's own separator (appHome() on Windows is a backslashed path).
function join(base, ...parts) {
  const sep = String(base).includes("\\") && !String(base).includes("/") ? "\\" : "/";
  return [String(base).replace(/[\\/]+$/, ""), ...parts].join(sep);
}

// One binary's `version`: {version, arch} when it starts, exits 0 and speaks PROTOCOL; else null.
async function handshake(path) {
  const r = await exec(path, ["version"], { timeout: VERSION_MS }).catch(() => null);
  if (!r || r.code !== 0) return null;
  const v = parseVersion(r.stdout);
  return v && v.protocol === PROTOCOL ? v : null;
}

// One mod's bin/: the x64 build first (it also starts on arm64 Windows, emulated, and says the machine is
// arm64), then the native arm64 build when the machine is arm64 or the x64 build did not answer.
async function probeDir(base, dir, mod) {
  const bin = (a) => join(base, "mods", dir, "bin", `herdrplus-probe-${a}.exe`);
  const x = await handshake(bin("x64"));
  if (x && x.arch !== "arm64") return { path: bin("x64"), arch: "x64", version: x.version, mod };
  const a = await handshake(bin("arm64"));
  if (a) return { path: bin("arm64"), arch: "arm64", version: a.version, mod };
  return x ? { path: bin("x64"), arch: "x64", version: x.version, mod } : null;
}

async function probe(mod) {
  let base;
  try { base = appHome(); } catch { return null; }
  if (!base) return null;
  for (const dir of [mod, ...SIBLINGS.filter((d) => d !== mod)]) {
    const h = await probeDir(base, dir, mod);
    if (h) return h;
  }
  return null;
}

// The helper for `mod`, or null (none usable now; looked for again RETRY_MS after the last try).
// Concurrent calls share one lookup; a found helper is kept until run() turns it off.
export async function find(mod) {
  const s = state.get(mod);
  if (s?.h) return s.h;
  if (s?.pending) return s.pending;
  if (s && Date.now() < s.until) return null;
  const pending = probe(mod).catch(() => null).then((h) => {
    state.set(mod, h ? { h } : { h: null, until: Date.now() + RETRY_MS });
    return h;
  });
  state.set(mod, { pending });
  return pending;
}

// Turns the helper off for its mod (find() gives null until RETRY_MS from now).
export function off(h) {
  if (!h?.mod) return;
  const s = state.get(h.mod);
  if (s?.h && s.h !== h) return;
  state.set(h.mod, { h: null, until: Date.now() + RETRY_MS });
}

// Drops what find() knows about `mod`: the next find() looks again at once (tests; a mod that knows better).
export function forget(mod) {
  state.delete(mod);
}

// "u:" + the UTF-8 bytes of s: [A-Za-z0-9.-] as they are, every other byte "_HH" (upper-case hex).
// A lone surrogate is encoded as U+FFFD.
export function enc(s) {
  let out = "u:";
  const byte = (b) => { out += "_" + b.toString(16).toUpperCase().padStart(2, "0"); };
  for (const ch of String(s ?? "")) {
    let c = ch.codePointAt(0);
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) {
      if (/[A-Za-z0-9.-]/.test(ch)) out += ch; else byte(c);
    } else if (c < 0x800) { byte(0xc0 | (c >> 6)); byte(0x80 | (c & 63)); }
    else if (c < 0x10000) { byte(0xe0 | (c >> 12)); byte(0x80 | ((c >> 6) & 63)); byte(0x80 | (c & 63)); }
    else { byte(0xf0 | (c >> 18)); byte(0x80 | ((c >> 12) & 63)); byte(0x80 | ((c >> 6) & 63)); byte(0x80 | (c & 63)); }
  }
  return out;
}

// Runs the helper. Rejects, and turns it off, when it cannot start, exits non-zero (except trash/reveal,
// whose codes are answers), or its V line is missing (round, version) or names another protocol.
export async function run(h, args = [], opts = {}) {
  let r;
  try { r = await exec(h.path, args, opts); } catch (e) { off(h); throw e; }
  const sub = args[0];
  if (!ANSWER_CODES.has(sub) && r.code !== 0) { off(h); throw new Error(`herdrplus-probe ${sub}: exit ${r.code}`); }
  const first = String(r.stdout ?? "").slice(0, 64);
  if (V_FIRST.has(sub) || first.startsWith("V\t")) {
    const v = parseVersion(r.stdout);
    if (!v || v.protocol !== PROTOCOL) { off(h); throw new Error(`herdrplus-probe ${sub}: protocol ${v?.protocol ?? "missing"}`); }
  }
  return r;
}
