// .github/scripts/verify-bins.sh (helper.yml, job `verify`) on temporary trees: missing binaries fail, a
// complete and consistent set passes (attestation off here). POSIX shells only (skipped on Windows, where
// `bash` may be WSL's).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".github", "scripts", "verify-bins.sh");
const skip = process.platform === "win32" || spawnSync("sha256sum", ["--version"]).error ? "needs bash and sha256sum" : false;
const MODS = ["agents-plus", "files-plus", "changes-plus"];
const EXES = ["herdrplus-probe-x64.exe", "herdrplus-probe-arm64.exe"];

function tree(fill) {
  const root = mkdtempSync(join(tmpdir(), "hp-verify-"));
  for (const m of MODS) fill(m, join(root, "mods", m, "bin"));
  return root;
}
function complete(m, d, content = (f) => `binary ${f}`) {
  mkdirSync(d, { recursive: true });
  const sums = EXES.map((f) => { writeFileSync(join(d, f), content(f, m)); return `${createHash("sha256").update(content(f, m)).digest("hex")}  ${f}`; });
  writeFileSync(join(d, "SHA256SUMS"), sums.join("\n") + "\n");
}
function verify(root) {
  const r = spawnSync("bash", [SCRIPT, root], { encoding: "utf8", env: { ...process.env, VERIFY_ATTESTATION: "0" } });
  rmSync(root, { recursive: true, force: true });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("verify: no binaries at all fails (it passed as \"no committed binaries yet\")", { skip }, () => {
  const r = verify(mkdtempSync(join(tmpdir(), "hp-verify-")));
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /MISSING: mods\/agents-plus\/bin\/herdrplus-probe-arm64\.exe/);
});

test("verify: one mod without its bin/, or one executable missing, fails", { skip }, () => {
  let r = verify(tree((m, d) => { if (m !== "changes-plus") complete(m, d); }));
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /MISSING: mods\/changes-plus\/bin\/SHA256SUMS/);
  r = verify(tree((m, d) => { complete(m, d); if (m === "files-plus") rmSync(join(d, "herdrplus-probe-arm64.exe")); }));
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /MISSING: mods\/files-plus\/bin\/herdrplus-probe-arm64\.exe/);
});

test("verify: a complete, consistent set passes; a wrong hash or differing copies fail", { skip }, () => {
  let r = verify(tree((m, d) => complete(m, d)));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /verify: OK/);
  r = verify(tree((m, d) => { complete(m, d); if (m === "agents-plus") writeFileSync(join(d, "herdrplus-probe-x64.exe"), "changed"); }));
  assert.notEqual(r.code, 0, r.out);
  // Each copy matches its own SHA256SUMS, but files-plus's differs from agents-plus's.
  r = verify(tree((m, d) => complete(m, d, (f, mod) => `binary ${f} ${mod === "files-plus" ? "other" : ""}`)));
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /differs from agents-plus's/);
});
