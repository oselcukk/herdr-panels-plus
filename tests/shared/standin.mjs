// A stand-in for herdrplus-probe behind a stubbed `exec`: answers `version` and the subcommands a test gives,
// decodes the u: arguments, and records every call. Nothing runs on this machine.
export const dec = (a) => {
  if (!String(a).startsWith("u:")) return a;
  const bytes = [];
  for (let i = 2; i < a.length; i++) {
    if (a[i] === "_") { bytes.push(parseInt(a.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(a.charCodeAt(i));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
};
export const isHelper = (cmd) => /herdrplus-probe-(x64|arm64)\.exe$/.test(cmd);
// Every argument a helper gets is a subcommand, a number, "-" or u:-encoded: no raw path.
export const SAFE_ARG = /^(u:[A-Za-z0-9._-]*|-?\d+|-|[a-z][a-z-]*)$/;

// opts: version (string, or {x64, arm64}), missing (paths or arch names that cannot start), sub (handlers:
// (decoded args, raw args) -> stdout string or {code, stdout, stderr}), other ((cmd, args) -> stdout or result).
export function standIn(opts = {}) {
  const calls = [];
  const exec = async (cmd, args = [], o = {}) => {
    calls.push({ cmd, args, opts: o });
    if (isHelper(cmd)) {
      const arch = /arm64\.exe$/.test(cmd) ? "arm64" : "x64";
      if ((opts.missing ?? []).some((m) => m === arch || m === cmd)) throw new Error(`cannot start ${cmd}: program not found`);
      if (args[0] === "version") {
        const v = typeof opts.version === "object" ? opts.version[arch] : opts.version ?? `V\t1\t0.1.0\t${arch}`;
        if (v instanceof Error) throw v;
        return { code: v == null ? 1 : 0, stdout: v ?? "", stderr: "" };
      }
      const f = opts.sub?.[args[0]];
      if (!f) return { code: 1, stdout: "", stderr: `no stand-in for ${args[0]}` };
      const r = await f(args.slice(1).map(dec), args.slice(1));
      return typeof r === "string" ? { code: 0, stdout: r, stderr: "" } : { code: 0, stdout: "", stderr: "", ...r };
    }
    const r = opts.other ? await opts.other(cmd, args, o) : "";
    return typeof r === "string" ? { code: 0, stdout: r, stderr: "" } : { code: 0, stdout: "", stderr: "", ...r };
  };
  return { exec, calls, helperCalls: () => calls.filter((c) => isHelper(c.cmd) && c.args[0] !== "version") };
}
