// A stand-in for herdrplus-probe. helper.test.mjs's exec double runs `node <this file> <bin/...exe path> <args>`
// for an .exe path that exists (an empty file); a missing one is "cannot start", as in Herdr.
// What it does comes from `probe.json` beside the .exe: per file name (or "*"): {arch, protocol, <subcommand>: {code, v, body}}.
// Every call is recorded in `calls.log` beside the .exe.
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { dirname, join, basename } from "node:path";

const self = process.argv[2];
const dir = dirname(self);
const cfgFile = join(dir, "probe.json");
const all = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, "utf8")) : {};
const cfg = { ...(all["*"] ?? {}), ...(all[basename(self)] ?? {}) };
const args = process.argv.slice(3);
appendFileSync(join(dir, "calls.log"), `${basename(self)} ${args.join(" ")}\n`);
const own = /arm64/.test(basename(self)) ? "arm64" : "x64";
const v = `V\t${cfg.protocol ?? "1"}\t0.1.0\t${cfg.arch ?? own}\n`;
const sub = args[0];
const c = cfg[sub] ?? {};
if (sub === "version") process.stdout.write(c.v === false ? "" : v);
else if (sub === "round") process.stdout.write((c.v === false ? "" : v) + (c.body ?? ""));
else if (sub === "trash") process.stdout.write("");
process.exitCode = c.code ?? 0;
