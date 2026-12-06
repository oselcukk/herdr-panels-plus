// .github/workflows/helper.yml: the structure the release relies on (text checks; no YAML parser in Node).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const Y = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".github", "workflows", "helper.yml"), "utf8").replace(/\r\n/g, "\n");
// One job's text: from "  <name>:" to the next job.
const job = (name) => {
  const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z-]*:\\n|(?![\\s\\S]))`, "m").exec(Y);
  assert.ok(m, `job ${name}`);
  return m[1];
};

test("windows runners run clippy with -D warnings on the Windows code (Delete on, all targets)", () => {
  const w = job("windows");
  assert.match(w, /cargo clippy --locked --workspace --all-targets --features herdrplus-probe\/trash -- -D warnings/);
  const step = w.split("\n      - ").find((s) => s.includes("cargo clippy"));
  assert.doesNotMatch(step, /continue-on-error/);
});

test("a failed Delete gate or benchmark turns the run red (gate job), and publish still picks Delete by the gate", () => {
  const g = job("gate");
  assert.match(g, /if: always\(\)/);
  assert.match(g, /needs: \[windows\]/);
  assert.match(g, /gate-\$a\.txt/);
  assert.match(g, /bench-\$a\.txt/);
  assert.match(g, /exit 1/);
  const w = job("windows");
  assert.match(w, /dist\/gate-\$\{\{ matrix\.arch \}\}\.txt/);
  assert.match(w, /dist\/bench-\$\{\{ matrix\.arch \}\}\.txt/);
  const p = job("publish");
  assert.match(p, /if \[ "\$gx" = success \] && \[ "\$ga" = success \]; then v=on; else v=off; fi/);
});

test("verify runs the strict script (missing binaries fail)", () => {
  const v = job("verify");
  assert.match(v, /bash \.github\/scripts\/verify-bins\.sh \./);
  assert.doesNotMatch(v, /no committed binaries yet/);
});
