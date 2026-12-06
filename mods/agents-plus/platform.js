// agents-plus: what differs between the machines Herdr runs on, and the parsers every one of them shares.
// Pure: imports nothing from Herdr, so `node --test tests/agents-plus` loads it as is.
//
// Three local modes:
//   "macos"   the original path: ps/lsof/pgrep, BSD stat, /bin/sh scripts, folder watches.
//   "linux"   Linux, and Windows with WSL active: the same one-round shell script as another machine
//             (LINUX_SCRIPT, GNU stat and /proc), run here, read by the same parser (parseRound).
//   "windows" native Windows without WSL: no sh/ps/lsof/perl. With a usable herdrplus-probe (helper.js), the
//             helper's `round` gives the same tagged lines as LINUX_SCRIPT and everything is on ("windows-helper"
//             features). Without one (missing, blocked, another protocol, failing): Claude Code sub-agents through
//             PowerShell (.NET file reads, Win32_Process for the session's pid) when Herdr gives the terminal's
//             pid; Codex/Antigravity sub-agents and one-shot CLI rows are off.

// window(), settings() -> the local mode, or null while unknown (no window: `herdr-app check`).
export function hostMode(win, set) {
  const p = win?.platform;
  if (p === "macos") return "macos";
  if (p === "linux") return "linux";
  if (p === "windows") return set?.wsl ? "linux" : "windows";
  return null;
}

// What each local mode reads. Off is off: the poll never asks for it there. "windows-helper" is native
// Windows while herdrplus-probe answers; "windows" is native Windows without it.
export const FEATURES = {
  macos: { claudeSubs: true, codexSubs: true, agySubs: true, cliRows: true, cliOrphans: true },
  linux: { claudeSubs: true, codexSubs: true, agySubs: true, cliRows: true, cliOrphans: true },
  windows: { claudeSubs: true, codexSubs: false, agySubs: false, cliRows: false, cliOrphans: false },
  "windows-helper": { claudeSubs: true, codexSubs: true, agySubs: true, cliRows: true, cliOrphans: true },
};

// The local mode and the helper (helper.js find(): {path, arch} or null) -> how this machine is polled:
//   "macos"       ps/lsof/pgrep and folder watches
//   "round"       one tagged round: LINUX_SCRIPT through sh (Linux, WSL), or herdrplus-probe round (native Windows)
//   "powershell"  native Windows without a usable helper
// and which FEATURES apply. The helper counts only on native Windows.
export function localPath(mode, helper = null) {
  if (mode === "macos") return { path: "macos", features: FEATURES.macos };
  if (mode === "linux") return { path: "round", features: FEATURES.linux };
  if (mode === "windows") return helper ? { path: "round", features: FEATURES["windows-helper"] } : { path: "powershell", features: FEATURES.windows };
  return null;
}

// Claude Code's project folder name for a cwd: every character but a letter or digit becomes "-"
// ("/Users/a/p" -> "-Users-a-p", "C:\Users\a\p" -> "C--Users-a-p").
export const slugOf = (cwd) => String(cwd ?? "").replace(/[^A-Za-z0-9]/g, "-");

// A working folder spelled one way, for matching a terminal to a Codex thread. Windows paths (C:\x,
// \\srv\share\x) lose an extended-length or device prefix (\\?\D:\x, \\?\UNC\srv\share\x: the Codex CLI
// stores its cwd as \\?\D:\... on Windows), get "/" separators and no trailing one, and lose case; POSIX
// paths are kept exactly. null for no path.
export function cwdKey(p) {
  if (typeof p !== "string" || !p) return null;
  const s = p.replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, "\\\\").replace(/^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/, "");
  if (!/^[A-Za-z]:([\\/]|$)/.test(s) && !/^\\\\[^\\/]/.test(s)) return p;
  const k = s.replace(/\\/g, "/").replace(/\/+$/, "");
  return (/^[A-Za-z]:$/.test(k) ? k + "/" : k).toLowerCase();
}
export const sameCwd = (a, b) => { const k = cwdKey(a); return k !== null && k === cwdKey(b); };

// `CLAUDE_CONFIG_DIR` (or `CODEX_HOME`) as Herdr reads it: empty means unset, a leading ~ is the home folder.
export function configDir(value, home, rel) {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) return `${home}/${rel}`;
  if (v === "~") return home;
  if (/^~[\\/]/.test(v)) return `${home}/${v.slice(2)}`;
  return v.replace(/[\\/]+$/, "") || v;
}

// A folder watch's batch -> what changed for one Claude session: everything (the root), its sub-agents,
// its transcript. `win`: Windows paths use backslashes; both sides are compared with forward slashes.
export function watchHits(paths, root, sid, win = false) {
  const n = win ? (p) => String(p).replace(/\\/g, "/") : (p) => p;
  const r = n(root);
  const ps = (paths ?? []).map(n);
  const all = ps.some((p) => p === r || p === `${r}/`);
  return {
    all,
    subs: all || ps.some((p) => p.includes(`/${sid}/subagents`)),
    notes: all || ps.some((p) => p.endsWith(`/${sid}.jsonl`)),
  };
}

const lines = (s) => String(s ?? "").split(/\r?\n/);

// SUBS_SCRIPT / WIN_SUBS output: "<id>\t<birth> <mtime>\t<meta.json>" per sub-agent, oldest first.
export function parseSubs(stdout) {
  const list = [];
  for (const line of lines(stdout)) {
    const [id, times, json] = line.split("\t");
    if (!id || !json) continue;
    try {
      const meta = JSON.parse(json);
      const [b, m] = (times ?? "").trim().split(/\s+/).map(Number);
      list.push({ ...meta, id, start: b ? b * 1000 : null, end: m ? m * 1000 : null });
    } catch {}
  }
  list.sort((x, y) => (x.start ?? 0) - (y.start ?? 0));
  return list;
}

// One <task-notification> status into a session's notes: the newest per task wins.
function note(inf, id, status, ts) {
  const at = ts ? Date.parse(ts) || 0 : 0;
  const old = inf.notes.get(id);
  if (!old || at >= old.at) inf.notes.set(id, { status, at });
}

// NOTES_SCRIPT / WIN_NOTES output ("RESET", "<task-id>\t<status>\t<timestamp>", "OFF\t<bytes>") into
// inf.notes / inf.notesOff, then inf.notesSig.
export function applyNotes(inf, stdout) {
  for (const line of lines(stdout)) {
    const [a, b, c] = line.split("\t");
    if (a === "RESET") { inf.notesOff = 0; inf.notes = new Map(); continue; }
    if (a === "OFF") { inf.notesOff += Number(b) || 0; continue; }
    if (!a || !b) continue;
    note(inf, a, b, c);
  }
  inf.notesSig = notesSig(inf);
}

export const notesSig = (inf) => [...(inf.notes ?? new Map())].map(([k, v]) => k + v.status + v.at).join();

// The model of the last real assistant message in a transcript's end (null: none there).
export function lastAssistantModel(text) {
  const ls = String(text ?? "").split("\n");
  for (let i = ls.length - 1; i >= 0; i--) {
    if (!ls[i].includes('"assistant"')) continue;
    try {
      const j = JSON.parse(ls[i]);
      const m = j?.type === "assistant" ? j.message?.model : null;
      if (m && m !== "<synthetic>") return m;
    } catch {}
  }
  return null;
}

// ps etime: [[dd-]hh:]mm:ss -> ms
export function etimeMs(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(s ?? "");
  return m ? ((+(m[1] ?? 0) * 24 + +(m[2] ?? 0)) * 3600 + +m[3] * 60 + +m[4]) * 1000 : 0;
}

// ---- a process's arguments (ps args, a LINUX_SCRIPT or herdrplus-probe P line, or Herdr's argv) ----

// Flags that take a value, so the next word isn't the prompt.
const VALUE_FLAGS = new Set(["-m", "--model", "-c", "--config", "-s", "--sandbox", "-C", "--cd", "--profile", "-i", "--image", "-o", "--output-last-message",
  "--color", "--output-schema", "--add-dir", "--enable", "--disable", "-a", "--ask-for-approval", "--effort", "--mode", "--project", "--conversation", "-r", "--resume",
  "--log-file", "--settings", "--json-schema", "--output-format", "--input-format", "--print-timeout", "--agent", "--session", "-f", "--file", "--format",
  "--allowedTools", "--allowed-tools", "--disallowedTools", "--permission-mode", "--append-system-prompt", "--system-prompt", "--max-turns", "--variant", "--title",
  "--setting-sources", "--fallback-model", "--mcp-config", "--session-id", "--agents", "--betas", "--port", "--hostname"]);
// Launch wrappers that run a program given after their own options (or exec it in place): skipped, so
// `caffeinate -i codex exec ...` or `timeout 600 opencode run ...` reads as the CLI itself. Per wrapper,
// the options that take a separate value, and how many plain words (a duration) come before the program.
// Windows' `cmd /d /s /c <command>` and `powershell|pwsh [options] -Command <command>` are read apart (afterCmd, afterPs).
const WRAPPERS = {
  caffeinate: { vals: ["-t", "-w"] }, nice: { vals: ["-n"] }, nohup: {}, env: { vals: ["-u", "-P", "-S", "-C", "--unset", "--chdir"], vars: true },
  time: { vals: ["-o", "-f", "--output", "--format"] }, gtime: { vals: ["-o", "-f", "--output", "--format"] },
  timeout: { vals: ["-s", "-k", "--signal", "--kill-after"], words: 1 }, gtimeout: { vals: ["-s", "-k", "--signal", "--kill-after"], words: 1 },
  stdbuf: { vals: ["-i", "-o", "-e"] }, gstdbuf: { vals: ["-i", "-o", "-e"] }, unbuffer: {}, setsid: {}, chrt: { words: 1 }, ionice: { vals: ["-c", "-n"] },
};

// A program word -> its name. A POSIX word is split at "/" only, as ever. A Windows word (a backslash, a
// quote, a drive, or an .exe/.cmd/.bat/.com end) also loses its quotes and that suffix and is lower-cased
// (Windows names ignore case): `"C:\Program Files\nodejs\Codex.CMD"` -> "codex". herdrplus-probe already
// gives word 0 (and an interpreter's word 1) as `C:/.../codex`; words inside a cmd/PowerShell command are raw.
export function progName(w) {
  const s = String(w ?? "");
  if (!/[\\"]|^[A-Za-z]:|\.(?:exe|cmd|bat|com)["']*$/i.test(s)) return s.split("/").pop();
  return s.replace(/^["']+|["']+$/g, "").replace(/\\/g, "/").split("/").pop().replace(/\.(?:exe|cmd|bat|com)$/i, "").toLowerCase();
}

// The command string at word i, as cmd or PowerShell reads it (in place): an argv element holding the whole
// string (Herdr's argv) is split into words, and a quoted program path with spaces in it is joined again.
function respread(tok, i) {
  if (i >= tok.length) return;
  if (/\s/.test(tok[i].trim())) tok.splice(i, 1, ...tok[i].trim().split(/\s+/));
  // PowerShell's call operator glued to the program (`&'C:\...'`, `"&'C:\...'"`) goes; a word that was only it too.
  tok[i] = tok[i].replace(/^(["']*)&/, "$1");
  if (/^["']*$/.test(tok[i]) && i + 1 < tok.length) { tok.splice(i, 1); return respread(tok, i); }
  const lead = /^["']+/.exec(tok[i])?.[0];
  if (!lead) return;
  const q = lead[lead.length - 1];
  if (tok[i].slice(lead.length).includes(q)) return;
  for (let j = i + 1; j < tok.length && j < i + 16; j++) {
    if (tok[j].includes(q)) { tok.splice(i, j - i + 1, tok.slice(i, j + 1).join(" ")); return; }
  }
}

// cmd's switches (/d /s /q /e:on ...) up to /c or /k: the index of the command after it, or tok.length
// (an interactive cmd runs no program).
function afterCmd(tok, i) {
  for (; i < tok.length; i++) {
    if (/^\/[ck]$/i.test(tok[i])) {
      respread(tok, ++i);
      if (/^call$/i.test(tok[i] ?? "")) respread(tok, ++i);
      return i;
    }
    if (!/^\/[a-z](?::\S*)?$/i.test(tok[i])) break;
  }
  return tok.length;
}

// PowerShell's parameters (any unambiguous prefix) up to -Command, or up to the first plain word: the index
// of the command, past a call operator (`& 'C:\...\codex.exe' exec ...`). -File and -EncodedCommand run no
// readable program: tok.length.
const PS_VALUE = ["-executionpolicy", "-workingdirectory", "-windowstyle", "-outputformat", "-inputformat", "-configurationname", "-settingsfile", "-psconsolefile", "-version", "-custompipename"];
const PS_VALUE_SHORT = new Set(["-ep", "-ex", "-wd", "-w", "-o", "-of", "-if", "-v"]);
function afterPs(tok, i) {
  for (; i < tok.length; i++) {
    const a = tok[i].toLowerCase();
    if (a === "-c" || (a.length >= 4 && "-command".startsWith(a))) { i++; break; }
    if (a === "-f" || a === "-e" || a === "-ec" || (a.length >= 3 && ("-file".startsWith(a) || "-encodedcommand".startsWith(a)))) return tok.length;
    if (!a.startsWith("-")) break;
    if (PS_VALUE_SHORT.has(a) || (a.length >= 4 && PS_VALUE.some((n) => n.startsWith(a)))) i++;
  }
  respread(tok, i);
  while (tok[i] === "&" || tok[i] === ".") respread(tok, ++i);
  return i;
}

const SHELLS = new Set(["cmd", "powershell", "pwsh"]);

// Index of the program word after any launch wrappers (and a node/bun/deno interpreter) at `i`. A Windows
// command string after cmd /c or powershell -Command is re-split in `tok` itself.
export function skipWrappers(tok, i = 0) {
  for (let n = 0; n < 8 && i < tok.length; n++) {
    const base = progName(tok[i]);
    // Windows shells by any case (`CMD`, `PowerShell`): only Windows has them under these names.
    const sh = base.toLowerCase();
    if (sh === "cmd") { i = afterCmd(tok, i + 1); continue; }
    if (sh === "powershell" || sh === "pwsh") { i = afterPs(tok, i + 1); continue; }
    const w = WRAPPERS[base];
    if (!w) break;
    i++;
    let words = w.words ?? 0;
    while (i < tok.length) {
      const a = tok[i];
      if (a === "--") { i++; break; }
      if (a.startsWith("-") && a.length > 1) { i += (w.vals ?? []).includes(a) ? 2 : 1; continue; }
      if (w.vars && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) { i++; continue; }
      if (words > 0) { words--; i++; continue; }
      break;
    }
  }
  if (/^(node|bun|deno)$/.test(progName(tok[i] ?? ""))) i++;
  return i;
}
// ps shows a newline in an argument as `\012` (and a tab as `\011`); herdrplus-probe does the same.
const firstLines = (s) => s.split(/\\012|\n/).map((l) => l.replace(/\\011/g, " ").trim()).filter(Boolean);
// A one-shot agent CLI in a ps args line: codex exec, agy -p, opencode run, claude -p; also behind a launch
// wrapper, and as the native binary's full path (`.../vendor/.../bin/codex exec`). On Windows also behind
// cmd /c or powershell -Command, as a .exe/.cmd/.bat, and as a backslashed path.
export function oneShot(args) {
  const tok = String(args ?? "").trim().split(/\s+/);
  const i = skipWrappers(tok);
  const base = progName(tok[i] ?? "");
  const rest = tok.slice(i + 1);
  // Through cmd or PowerShell the words keep the command string's own quotes.
  const shell = tok.slice(0, i).some((w) => SHELLS.has(progName(w).toLowerCase()));
  const unq = (v) => v.replace(/^["']|["']$/g, "");
  const printFlag = (a) => a === "-p" || a === "--print" || a === "--prompt";
  let cli = null, words = null;
  if (base === "codex" && rest[0] === "exec") { cli = "codex"; words = rest.slice(1); }
  else if (base === "opencode" && rest[0] === "run") { cli = "opencode"; words = rest.slice(1); }
  else if ((base === "agy" || base === "antigravity") && rest.some(printFlag)) { cli = "agy"; words = rest; }
  else if (base === "claude" && rest.some(printFlag)) { cli = "claude"; words = rest; }
  if (!cli) return null;
  const dd = words.indexOf("--");
  let model = argvModel(dd < 0 ? words : words.slice(0, dd)), effort = null;
  for (let j = 0; j < words.length - 1; j++) {
    if (words[j] === "--") break;
    if (words[j] !== "-c" && words[j] !== "--config") continue;
    const kv = words[j + 1];
    if (!model && /^model=/.test(kv)) model = unq(kv.slice(6));
    if (/^model_reasoning_effort=/.test(kv)) effort = unq(kv.slice(23));
  }
  for (let j = 0; j < words.length - 1 && !effort; j++) {
    if (words[j] === "--") break;
    if (words[j] === "--effort") effort = words[j + 1];
    else if (words[j].startsWith("--effort=")) effort = words[j].slice(9);
  }
  if (shell) { model = model && unq(model); effort = effort && unq(effort); }
  // The prompt: words that are neither flags nor flag values; after `--`, everything.
  const prompt = [];
  for (let j = 0; j < words.length; j++) {
    const w = words[j];
    if (w === "--") { prompt.push(...words.slice(j + 1)); break; }
    if (w.startsWith("-") && w.length > 1) { if (VALUE_FLAGS.has(w)) j++; continue; }
    if (w === "resume" && !prompt.length && cli === "codex") continue;
    prompt.push(w);
  }
  // One short line: the prompt's first line; a lone `$skill` line (`$imagegen`) keeps the line after it.
  const lines = firstLines(prompt.join(" "));
  let task = lines[0] ?? "";
  if (/^\$[\w-]+$/.test(task) && lines[1]) task = `${task} · ${lines[1]}`;
  task = task.replace(/\s+/g, " ").trim();
  if (shell) task = task.replace(/^["']+|["']+$/g, "").trim();
  return { cli, model, effort, task: task.length > 70 ? task.slice(0, 69) + "…" : task };
}
// `-m X`, `--model X`, `--model=X` in an argv.
export function argvModel(argv) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "-m" || a === "--model") && argv[i + 1]) return argv[i + 1];
    if (typeof a === "string" && a.startsWith("--model=")) return a.slice(8);
  }
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// LINUX_SCRIPT's tagged lines (another machine's, or this one's on Linux/WSL) -> plain data:
//   procs/kids   process table (pid -> {pid, ppid, start, args}; ppid -> [pid])
//   sessions     Claude session files of live processes (pid -> json)
//   cfg          {codex, agy} config lines seen (a key only when its line came)
//   subs         Claude sub-agents per session id (an empty list for a session with none)
//   notes        per session id, in order: {t:"R"} reset, {t:"N", id, status, ts}, {t:"O", n} bytes read
//   models       session id -> its last assistant model
//   modelKeys    session id -> the transcript's "<size>-<mtime>" that model scan read (also for an empty scan)
//   env          pid -> HC_TERMINAL_ID ("" when none)
//   open/rows/st Codex: open rollout ids, thread rows, rollout path -> {end, running}
//   dpids/times/recs/tails  Antigravity: pid -> conversations, transcript times, sub-agent records, new transcript ends
export function parseRound(stdout, now = Date.now()) {
  const out = {
    procs: new Map(), kids: new Map(), sessions: new Map(), cfg: {}, subs: new Map(), notes: new Map(), models: new Map(), modelKeys: new Map(),
    env: new Map(), open: new Set(), rows: [], st: new Map(), dpids: new Map(), times: new Map(), recs: [], tails: new Map(),
  };
  const ev = (sid) => { if (!out.notes.has(sid)) out.notes.set(sid, []); return out.notes.get(sid); };
  let tail = null;
  for (const line of String(stdout ?? "").split("\n")) {
    if (line.startsWith("P ")) {
      const m = /^P\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const pid = +m[1], ppid = +m[2];
      out.procs.set(pid, { pid, ppid, start: now - etimeMs(m[3]), args: m[4] });
      if (!out.kids.has(ppid)) out.kids.set(ppid, []);
      out.kids.get(ppid).push(pid);
      continue;
    }
    const f = line.split("\t");
    const [tag, a, b] = f;
    if (tag === "T") { if (tail && tail.id === a) tail.lines.push(f.slice(2).join("\t")); continue; }
    if (tag === "C") { try { const j = JSON.parse(b); if (j?.sessionId && j?.cwd) out.sessions.set(+a, j); } catch {} }
    else if (tag === "K") {
      if (a === "codex") out.cfg.codex = /model\s*=\s*"([^"]+)"/.exec(b ?? "")?.[1] ?? null;
      else if (a === "agy") { try { out.cfg.agy = JSON.parse(b || "null")?.model ?? null; } catch { out.cfg.agy = null; } }
    } else if (tag === "Z") { if (!out.subs.has(a)) out.subs.set(a, []); }
    else if (tag === "A") {
      try {
        const meta = JSON.parse(f.slice(4).join("\t"));
        const [bt, mt] = (f[3] ?? "").trim().split(/\s+/).map(Number);
        if (!out.subs.has(a)) out.subs.set(a, []);
        out.subs.get(a).push({ ...meta, id: b, start: bt ? bt * 1000 : null, end: mt ? mt * 1000 : null });
      } catch {}
    } else if (tag === "R") ev(a).push({ t: "R" });
    else if (tag === "N") { if (b && f[3]) ev(a).push({ t: "N", id: b, status: f[3], ts: f[4] }); }
    else if (tag === "O") ev(a).push({ t: "O", n: Number(b) || 0 });
    else if (tag === "M") { if (b) out.models.set(a, b); if (f[3]) out.modelKeys.set(a, f[3]); }
    else if (tag === "E") out.env.set(+a, b || "");
    else if (tag === "F") { if (UUID.test(a)) out.open.add(a); }
    // "Q\t<json>": the rows are the first field (the inline parser this replaced read the second, always empty).
    else if (tag === "Q") { try { out.rows = JSON.parse(a || "[]"); } catch { out.rows = []; } }
    else if (tag === "W") out.st.set(a, { end: (Number(b) || 0) * 1000, running: !/task_complete|turn_aborted/.test(f[3] ?? "") });
    else if (tag === "D") { if (UUID.test(b)) { if (!out.dpids.has(+a)) out.dpids.set(+a, new Set()); out.dpids.get(+a).add(b); } }
    else if (tag === "G") { const [bt, mt] = (b ?? "").trim().split(/\s+/).map(Number); out.times.set(a, { start: bt ? bt * 1000 : null, end: mt ? mt * 1000 : null }); }
    else if (tag === "S") { try { const j = JSON.parse(f.slice(2).join("\t")); if (UUID.test(j.conversationId ?? "")) out.recs.push({ parent: a, ...j }); } catch {} }
    else if (tag === "U") { tail = { id: a, end: (Number(b) || 0) * 1000, lines: [] }; out.tails.set(a, tail); }
  }
  for (const l of out.subs.values()) l.sort((x, y) => (x.start ?? 0) - (y.start ?? 0));
  return out;
}

// One session's note events from parseRound into its inf (in the order the script printed them).
export function applyNoteEvents(inf, events) {
  for (const e of events ?? []) {
    if (e.t === "R") { inf.notesOff = 0; inf.notes = new Map(); }
    else if (e.t === "N") note(inf, e.id, e.status, e.ts);
    else if (e.t === "O") inf.notesOff = (inf.notesOff ?? 0) + e.n;
  }
}

// Another machine (`hc machine ls`), or this one on Linux and on Windows with WSL: everything a poll needs in
// one round, as tagged lines (parseRound reads them). The arguments say what to read: C:<slug>:<sid>:<bytes read>[:<key>]
// per Claude session (<key>: "<size>-<mtime>" of the transcript when its model was last scanned; the same key
// skips the scan and prints no M line), X:<pid> Codex processes, G:<pid> Antigravity processes, E:<pid> orphaned CLIs (their
// HC_TERMINAL_ID), T:<conv>:<mtime> the Antigravity transcripts already parsed. GNU stat, /proc instead of lsof
// and ps -E, perl for transcripts, sqlite3 or python3 for Codex's state. CLAUDE_CONFIG_DIR and CODEX_HOME are
// honoured as Herdr does (empty means unset, a leading ~ is $HOME).
export const LINUX_SCRIPT = String.raw`C=${"$"}{CLAUDE_CONFIG_DIR:-$HOME/.claude}; X=${"$"}{CODEX_HOME:-$HOME/.codex}; A=$HOME/.gemini/antigravity-cli
case $C in "~") C=$HOME;; "~/"*) C=$HOME/${"$"}{C#"~/"};; esac; case $X in "~") X=$HOME;; "~/"*) X=$HOME/${"$"}{X#"~/"};; esac
ps -u "$(id -u)" -ww -o pid=,ppid=,etime=,args= 2>/dev/null | sed 's/^/P /'
for f in "$C"/sessions/*.json; do [ -e "$f" ] || continue; p=$(basename "$f" .json); [ -d "/proc/$p" ] && printf 'C\t%s\t%s\n' "$p" "$(tr -d '\n' < "$f")"; done
printf 'K\tcodex\t%s\n' "$(grep -m1 -E '^[[:space:]]*model[[:space:]]*=' "$X/config.toml" 2>/dev/null)"
printf 'K\tagy\t%s\n' "$(tr -d '\n' < "$A/settings.json" 2>/dev/null)"
xp=; gp=; known=' '
cl() {
  d="$C/projects/$1/$2"; f="$d.jsonl"; off=$3; mk=$4
  for m in "$d"/subagents/agent-*.meta.json; do [ -e "$m" ] || continue; id=$(basename "$m" .meta.json); printf 'A\t%s\t%s\t%s\t%s\n' "$2" "$id" "$(stat -c '%W %Y' "$d/subagents/$id.jsonl" 2>/dev/null)" "$(tr -d '\n' < "$m")"; done
  printf 'Z\t%s\n' "$2"
  st=$(stat -c '%s %Y' "$f" 2>/dev/null) || return 0
  s=${"$"}{st%% *}; nk=$(printf %s "$st" | tr ' ' -)
  if [ "$s" -lt "$off" ]; then off=0; printf 'R\t%s\n' "$2"; fi
  tail -c +$((off+1)) "$f" | S=$2 perl -ne 'BEGIN{$n=0} last unless /\n$/; $n+=length; my ($ts)=/"timestamp":"([^"]+)"/; while(/task-id>([A-Za-z0-9_-]+)<\/task-id>.{0,900}?<status>([a-z_]+)<\/status>/g){print "N\t$ENV{S}\t$1\t$2\t$ts\n"} END{print "O\t$ENV{S}\t$n\n"}'
  mo() { tail -c "$1" "$f" 2>/dev/null | perl -ne 'print "$1\n" if /"type":"assistant"/ && /"model":"([^"]+)"/ && $1 ne "<synthetic>"' | tail -1; }
  [ "$nk" = "$mk" ] && return 0
  m=$(mo 262144); [ -n "$m" ] || m=$(mo 4194304)
  printf 'M\t%s\t%s\t%s\n' "$2" "$m" "$nk"
}
one() { unset IFS; set +f; t=$1; shift; case $t in
  C) cl "$@";; X) xp="$xp $1";; G) gp="$gp $1";; T) known="$known$1:$2 ";;
  E) printf 'E\t%s\t%s\n' "$1" "$(tr '\0' '\n' 2>/dev/null < "/proc/$1/environ" | sed -n 's/^HC_TERMINAL_ID=//p' | tail -1)";;
esac; }
for a; do IFS=:; set -f; one $a; done
unset IFS; set +f
if [ -n "$xp" ]; then
  ids=$(for p in $xp; do for l in /proc/$p/fd/*; do readlink "$l"; done; done 2>/dev/null | sed -nE 's#^.*/rollout-[^/]*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$#\1#p' | sort -u)
  in=
  for i in $ids; do printf 'F\t%s\n' "$i"; in="$in,'$i'"; done
  if [ -n "$in" ]; then
    q="with recursive tr(id) as (select id from threads where id in ($(printf %s "$in" | cut -c2-)) union select e.child_thread_id from thread_spawn_edges e join tr on e.parent_thread_id = tr.id) select t.id, t.name, t.cwd, t.created_at_ms as created, t.rollout_path as path, t.agent_nickname as nick, t.agent_path as apath, t.model, t.reasoning_effort as effort, e.parent_thread_id as parent from threads t join tr on t.id = tr.id left join thread_spawn_edges e on e.child_thread_id = t.id"
    db=$X/state_5.sqlite
    if command -v sqlite3 >/dev/null 2>&1; then js=$(sqlite3 -readonly -json "$db" "$q" 2>/dev/null)
    elif command -v python3 >/dev/null 2>&1; then js=$(python3 -c 'import sqlite3,json,sys
c=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True); c.row_factory=sqlite3.Row
print(json.dumps([dict(r) for r in c.execute(sys.argv[2])], separators=(",", ":"), ensure_ascii=False))' "$db" "$q" 2>/dev/null)
    else js=; fi
    printf 'Q\t%s\n' "$(printf %s "$js" | tr -d '\n')"
    printf %s "$js" | grep -oE '"path":"[^"]*"' | sed 's/^"path":"//; s/"$//' | while IFS= read -r f; do printf 'W\t%s\t%s\t%s\n' "$f" "$(stat -c %Y "$f" 2>/dev/null)" "$(tail -c 65536 "$f" 2>/dev/null | grep -oE '"type":"(task_started|task_complete|turn_aborted)"' | tail -1)"; done
  fi
fi
if [ -n "$gp" ]; then
  dl=$(for p in $gp; do for l in /proc/$p/fd/*; do readlink "$l"; done 2>/dev/null | sed -nE "s#^.*/antigravity-cli/(conversations/([0-9a-f-]{36})\.db|brain/([0-9a-f-]{36}))\$#D\t$p\t\2\3#p"; done | sort -u)
  [ -n "$dl" ] && printf '%s\n' "$dl"
  q=$(printf '%s\n' "$dl" | cut -f3 | sort -u | tr '\n' ' ')
  if [ -n "$dl" ] && cd "$A/brain" 2>/dev/null; then
    seen=' '
    while [ -n "$q" ]; do
      set -- $q; c=$1; shift; q="$*"
      case "$seen" in *" $c "*) continue;; esac; seen="$seen$c "
      g="$c/.system_generated"
      printf 'G\t%s\t%s\n' "$c" "$(stat -c '%W %Y' "$g/logs/transcript.jsonl" 2>/dev/null)"
      for s in "$g"/subagents/*.json; do
        [ -e "$s" ] || continue
        printf 'S\t%s\t%s\n' "$c" "$(tr -d '\n' < "$s")"
        k=$(basename "$s" .json); q="$q $k"
        tf="$k/.system_generated/logs/transcript.jsonl"
        mt=$(stat -c %Y "$tf" 2>/dev/null) || continue
        case "$known" in *" $k:$mt "*) ;; *) printf 'U\t%s\t%s\n' "$k" "$mt"; tail -c 262144 "$tf" | sed "s/^/T\t$k\t/";; esac
      done
    done
  fi
fi
exit 0`;

// ---- native Windows: PowerShell ----
// Windows PowerShell 5.1 is always there ("powershell"); the scripts use nothing newer. They hold no double
// quote and no newline, so the command line Herdr builds for them can't be split or unquoted on the way.

// A PowerShell single-quoted literal; PowerShell reads curly single quotes as quotes too, so they're doubled like '.
export const psQuote = (s) => `'${String(s).replace(/['‘’‚‛]/g, "$&$&")}'`;

// powershell argv running `body` (a `param(...)` script block) with `args`; output decoded as UTF-8.
export function psArgv(body, args = []) {
  return ["-NoProfile", "-NonInteractive", "-Command",
    `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { ${body} } ${args.map(psQuote).join(" ")}`.trim()];
}

// Opens a file for reading while Claude Code keeps writing it.
const PS_OPEN = String.raw`[IO.FileStream]::new($f, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))`;
const PS_READ = String.raw`$r = 0; while ($r -lt $buf.Length) { $k = $s.Read($buf, $r, $buf.Length - $r); if ($k -le 0) { break }; $r += $k }`;

// SUBS_SCRIPT for Windows: per agent-*.meta.json in $d, "<id>\t<birth> <mtime>\t<meta>" (seconds).
export const WIN_SUBS = String.raw`param($d); $tb = [char]9; $nl = [char]10; if (-not [IO.Directory]::Exists($d)) { return }; foreach ($m in [IO.Directory]::GetFiles($d, 'agent-*.meta.json')) { $id = [IO.Path]::GetFileName($m) -replace '\.meta\.json$', ''; $j = [IO.Path]::Combine($d, $id + '.jsonl'); $t = ''; if ([IO.File]::Exists($j)) { $i = [IO.FileInfo]::new($j); $b = ([DateTimeOffset]$i.CreationTimeUtc).ToUnixTimeSeconds(); $e = ([DateTimeOffset]$i.LastWriteTimeUtc).ToUnixTimeSeconds(); $t = '' + $b + ' ' + $e }; $c = [IO.File]::ReadAllText($m) -replace '[\r\n]', ''; [Console]::Out.Write($id + $tb + $t + $tb + $c + $nl) }`;

// NOTES_SCRIPT for Windows: transcript $f from byte $o on, complete lines only.
export const WIN_NOTES = String.raw`param($f, $o); $tb = [char]9; $nl = [char]10; if (-not [IO.File]::Exists($f)) { return }; $o = [int64]$o; $s = ${PS_OPEN}; try { $len = $s.Length; if ($len -lt $o) { $o = 0; [Console]::Out.Write('RESET' + $nl) }; $buf = New-Object byte[] ([int]($len - $o)); $s.Position = $o; ${PS_READ} } finally { $s.Dispose() }; $n = 0; for ($x = $r - 1; $x -ge 0; $x--) { if ($buf[$x] -eq 10) { $n = $x + 1; break } }; $text = [Text.Encoding]::UTF8.GetString($buf, 0, $n); foreach ($l in $text.Split($nl)) { $ts = [regex]::Match($l, '\x22timestamp\x22:\x22([^\x22]+)\x22').Groups[1].Value; foreach ($m in [regex]::Matches($l, 'task-id>([A-Za-z0-9_-]+)</task-id>.{0,900}?<status>([a-z_]+)</status>')) { [Console]::Out.Write($m.Groups[1].Value + $tb + $m.Groups[2].Value + $tb + $ts + $nl) } }; [Console]::Out.Write('OFF' + $tb + $n + $nl)`;

// tail -c for Windows: the last $b bytes of $f as text.
export const WIN_TAIL = String.raw`param($f, $b); if (-not [IO.File]::Exists($f)) { return }; $s = ${PS_OPEN}; try { $st = [Math]::Max([int64]0, $s.Length - [int64]$b); $buf = New-Object byte[] ([int]($s.Length - $st)); $s.Position = $st; ${PS_READ} } finally { $s.Dispose() }; [Console]::Out.Write([Text.Encoding]::UTF8.GetString($buf, 0, $r))`;

// pgrep for Windows: per root pid in $roots (space-separated), "<root>\t<pid>" for each process below it
// that has a Claude session file in $c/sessions.
export const WIN_SESSIONS = String.raw`param($c, $roots); $tb = [char]9; $nl = [char]10; $kids = @{}; foreach ($p in (Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId)) { $q = [int]$p.ParentProcessId; if (-not $kids.ContainsKey($q)) { $kids[$q] = New-Object System.Collections.ArrayList }; [void]$kids[$q].Add([int]$p.ProcessId) }; foreach ($r in ($roots -split ' ')) { if (-not $r) { continue }; $st = New-Object System.Collections.Stack; $st.Push([int]$r); $seen = @{}; while ($st.Count -gt 0 -and $seen.Count -lt 4096) { $x = $st.Pop(); if ($seen.ContainsKey($x)) { continue }; $seen[$x] = 1; if ($x -ne [int]$r -and [IO.File]::Exists([IO.Path]::Combine($c, 'sessions', '' + $x + '.json'))) { [Console]::Out.Write($r + $tb + $x + $nl) }; if ($kids.ContainsKey($x)) { foreach ($y in $kids[$x]) { $st.Push($y) } } } }`;

// An environment variable of this Windows user's processes (CLAUDE_CONFIG_DIR).
export const WIN_ENV = String.raw`param($v); [Console]::Out.Write('' + [Environment]::GetEnvironmentVariable($v))`;

// Which of the pids in $ids (space-separated) are running, one per line, then "OK" (the answer is complete:
// a missing pid is gone). Get-Process -Id with several ids lists the found ones and skips the rest silently.
export const WIN_ALIVE = String.raw`param($ids); $nl = [char]10; $want = @(($ids -split ' ') | Where-Object { $_ } | ForEach-Object { [int]$_ }); if ($want.Count) { foreach ($p in @(Get-Process -Id $want -ErrorAction SilentlyContinue)) { [Console]::Out.Write('' + $p.Id + $nl) } }; [Console]::Out.Write('OK' + $nl)`;

// WIN_ALIVE output -> the running pids, or null when the answer is not complete (no "OK" line).
export function parseAlive(stdout) {
  const ls = lines(stdout).map((l) => l.trim());
  if (!ls.includes("OK")) return null;
  return new Set(ls.map(Number).filter((p) => Number.isInteger(p) && p > 0));
}

// WIN_SESSIONS output -> pids with a session file, in the order printed.
export const parseSessionPids = (stdout) => lines(stdout).map((l) => Number(l.split("\t")[1])).filter((p) => Number.isInteger(p) && p > 0);
