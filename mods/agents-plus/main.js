// Modified by the herdr-panels-plus authors from Herdr's shipped `agents` mod (Herdr 0.1.18, Apache-2.0; see LICENSES/ and NOTICE.md).
// Agents in grouped or priority views; parents take their most urgent sub-agent's place.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, exec, hc, home, readTextFile, watchFolder, checking, knownAgents, machines } from "herdr";

// ---- agents-plus: Claude Code sub-agents (Agent tool) as virtual rows, and models ----
// Read-only: everything below only reads ~/.claude, ~/.codex and ~/.gemini.
const CLAUDE = `${home()}/.claude`;
const CODEX = `${home()}/.codex`;
const AGY = `${home()}/.gemini/antigravity-cli`;
// An unfinished sub-agent whose transcript hasn't moved for this long is shown as stale (still listed).
const STALE_MS = 60 * 60000;
// The longest one local poll may take before the next one starts anyway.
const POLL_MAX_MS = 20000;
// Row colors in one place. A value is a theme key ("foreground", "blocked", ...) or a "#rrggbb" literal.
const COLORS = {
  main: "foreground", // a top-level agent's name (idle ones stay muted)
  child: "foreground", // a real hc child agent's name
  sub: "muted", // a virtual sub-agent's name (italic)
  stale: "blocked", // the stale sub-agent's static mark
  model: "dim", // model text
  line: "input", // tree connectors
};
const col = (t, k) => { const v = COLORS[k]; return typeof v === "string" && v.startsWith("#") ? v : t[v] ?? t.dim; };
// One-shot CLI rows show the CLI's own icon (codex -> Codex, agy -> Antigravity, ...); false gives them the owner's.
const CLI_OWN_ICON = true;
// A CLI's entries in the app's program table (knownAgents() keys), and the shipped icon when the table lacks it.
const CLI_PROG = {
  codex: { keys: ["codex"], name: "Codex", icon: "icons/codex.svg", tint: false },
  agy: { keys: ["antigravity", "agy"], name: "Antigravity", icon: "icons/antigravity.svg", tint: false },
  opencode: { keys: ["opencode"], name: "opencode", icon: "icons/opencode.svg", tint: true },
  claude: { keys: ["claude"], name: "Claude Code", icon: "icons/claude.svg", tint: false },
};
const kindOf = (k) => {
  const id = `${k.program?.key ?? ""} ${k.agent ?? ""} ${k.report?.app ?? ""} ${k.app ?? ""}`.toLowerCase();
  if (/claude/.test(id)) return "claude";
  if (/codex/.test(id)) return "codex";
  if (/antigravity|\bagy\b/.test(id)) return "agy";
  return k.program?.agent ? "agent" : null;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// ps etime: [[dd-]hh:]mm:ss -> ms
function etimeMs(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(s ?? "");
  return m ? ((+(m[1] ?? 0) * 24 + +(m[2] ?? 0)) * 3600 + +m[3] * 60 + +m[4]) * 1000 : 0;
}
// Flags that take a value, so the next word isn't the prompt.
const VALUE_FLAGS = new Set(["-m", "--model", "-c", "--config", "-s", "--sandbox", "-C", "--cd", "--profile", "-i", "--image", "-o", "--output-last-message",
  "--color", "--output-schema", "--add-dir", "--enable", "--disable", "-a", "--ask-for-approval", "--effort", "--mode", "--project", "--conversation", "-r", "--resume",
  "--log-file", "--settings", "--json-schema", "--output-format", "--input-format", "--print-timeout", "--agent", "--session", "-f", "--file", "--format",
  "--allowedTools", "--allowed-tools", "--disallowedTools", "--permission-mode", "--append-system-prompt", "--system-prompt", "--max-turns", "--variant", "--title",
  "--setting-sources", "--fallback-model", "--mcp-config", "--session-id", "--agents", "--betas", "--port", "--hostname"]);
// Launch wrappers that run a program given after their own options (or exec it in place): skipped, so
// `caffeinate -i codex exec ...` or `timeout 600 opencode run ...` reads as the CLI itself. Per wrapper,
// the options that take a separate value, and how many plain words (a duration) come before the program.
const WRAPPERS = {
  caffeinate: { vals: ["-t", "-w"] }, nice: { vals: ["-n"] }, nohup: {}, env: { vals: ["-u", "-P", "-S", "-C", "--unset", "--chdir"], vars: true },
  time: { vals: ["-o", "-f", "--output", "--format"] }, gtime: { vals: ["-o", "-f", "--output", "--format"] },
  timeout: { vals: ["-s", "-k", "--signal", "--kill-after"], words: 1 }, gtimeout: { vals: ["-s", "-k", "--signal", "--kill-after"], words: 1 },
  stdbuf: { vals: ["-i", "-o", "-e"] }, gstdbuf: { vals: ["-i", "-o", "-e"] }, unbuffer: {}, setsid: {}, chrt: { words: 1 }, ionice: { vals: ["-c", "-n"] },
};
// Index of the program word after any launch wrappers (and a node/bun/deno interpreter) at `i`.
function skipWrappers(tok, i = 0) {
  for (let n = 0; n < 8 && i < tok.length; n++) {
    const base = tok[i].split("/").pop();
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
  if (/(^|\/)(node|bun|deno)$/.test(tok[i] ?? "")) i++;
  return i;
}
// ps shows a newline in an argument as `\012` (and a tab as `\011`).
const firstLines = (s) => s.split(/\\012|\n/).map((l) => l.replace(/\\011/g, " ").trim()).filter(Boolean);
// A one-shot agent CLI in a ps args line: codex exec, agy -p, opencode run, claude -p; also behind a launch
// wrapper, and as the native binary's full path (`.../vendor/.../bin/codex exec`).
function oneShot(args) {
  const tok = args.trim().split(/\s+/);
  const i = skipWrappers(tok);
  const base = (tok[i] ?? "").split("/").pop();
  const rest = tok.slice(i + 1);
  const printFlag = (a) => a === "-p" || a === "--print" || a === "--prompt";
  let cli = null, words = null;
  if (base === "codex" && rest[0] === "exec") { cli = "codex"; words = rest.slice(1); }
  else if (base === "opencode" && rest[0] === "run") { cli = "opencode"; words = rest.slice(1); }
  else if ((base === "agy" || base === "antigravity") && rest.some(printFlag)) { cli = "agy"; words = rest; }
  else if (base === "claude" && rest.some(printFlag)) { cli = "claude"; words = rest; }
  if (!cli) return null;
  const dd = words.indexOf("--");
  let model = argvModel(dd < 0 ? words : words.slice(0, dd)), effort = null;
  const unq = (v) => v.replace(/^["']|["']$/g, "");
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
  return { cli, model, effort, task: task.length > 70 ? task.slice(0, 69) + "…" : task };
}
const CLI_NAME = { codex: "codex exec", opencode: "opencode run", agy: "agy -p", claude: "claude -p" };
// A Pheidias lane (its heighliner): `env [-u VAR]... PHEIDIAS_LANE=.. PHEIDIAS_JOB=.. [PHEIDIAS_MODE=B|C] /bin/sh -c
// <wrapper> pheidias-lane <log> <exit> <pid> <tee> <CLI argv...>`, maybe behind hc's login shell. Herdr sees env or
// sh there, so the terminal's own argv says which CLI runs: {cli, model, effort, task, long}. Mode B is one-shot,
// C long; without PHEIDIAS_MODE a one-shot form (codex exec, claude -p, agy -p, opencode run) is one-shot.
const LANE_MARKER = "pheidias-lane";
const LANE_CLI = { codex: "codex", claude: "claude", agy: "agy", antigravity: "agy", opencode: "opencode" };
function laneOf(argv) {
  if (!Array.isArray(argv)) return null;
  const i = argv.indexOf(LANE_MARKER);
  if (i < 2 || argv[i - 2] !== "-c") return null;
  const cli = argv.slice(i + 5);
  const o = oneShot(cli.join(" "));
  const j = skipWrappers(cli);
  const kind = o?.cli ?? LANE_CLI[(cli[j] ?? "").split("/").pop()];
  if (!kind) return null;
  const mode = argv.slice(0, i - 2).find((a) => typeof a === "string" && a.startsWith("PHEIDIAS_MODE="))?.slice(14);
  const words = cli.slice(j + 1);
  const dd = words.indexOf("--");
  return {
    cli: kind, model: o?.model ?? argvModel(dd < 0 ? words : words.slice(0, dd)), effort: o?.effort ?? null, task: o?.task ?? null,
    long: mode === "C" || (mode !== "B" && !o),
  };
}
const slugOf = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, "-");
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
// "sonnet" -> "Sonnet", "claude-opus-5-5" -> "Opus 5.5", "gpt-6.2-astra" -> "GPT-6.2 Astra".
function prettyModel(m) {
  if (!m || typeof m !== "string") return null;
  const s = m.replace(/\[[^\]]*\]$/, "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (!s || s === "inherit" || s === "<synthetic>") return null;
  // "opencode/deepseek-v4.1-flash-free": the provider prefix goes.
  if (s.includes("/")) return prettyModel(s.split("/").pop());
  let r = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?$/i.exec(s);
  if (r) return r[2] ? `${cap(r[1])} ${r[2]}${r[3] ? "." + r[3] : ""}` : cap(r[1]);
  r = /^claude-(\d+)(?:-(\d))?-(opus|sonnet|haiku)/i.exec(s);
  if (r) return `${cap(r[3])} ${r[1]}${r[2] ? "." + r[2] : ""}`;
  r = /^gpt-([\d.]+[a-z]?)(?:-(.+))?$/i.exec(s);
  if (r) return `GPT-${r[1]}${r[2] ? " " + r[2].split("-").map(cap).join(" ") : ""}`;
  // "gemini-3.8-flash-high" -> "Gemini 3.8 Flash High"
  r = /^gemini-([\d.]+)(?:-(.+))?$/i.exec(s);
  if (r) return `Gemini ${r[1]}${r[2] ? " " + r[2].split("-").map(cap).join(" ") : ""}`;
  // "deepseek-v4.1-flash-free" -> "DeepSeek V4.1 Flash Free"
  r = /^deepseek-(.+)$/i.exec(s);
  if (r) return `DeepSeek ${r[1].split("-").map((w) => (/^v\d/i.test(w) ? w.toUpperCase() : cap(w))).join(" ")}`;
  return s;
}
// `-m X`, `--model X`, `--model=X` in an argv.
function argvModel(argv) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "-m" || a === "--model") && argv[i + 1]) return argv[i + 1];
    if (typeof a === "string" && a.startsWith("--model=")) return a.slice(8);
  }
  return null;
}
async function readSession(pid) {
  if (!pid) return null;
  const text = await readTextFile(`${CLAUDE}/sessions/${pid}.json`).catch(() => null);
  if (!text) return null;
  try { const j = JSON.parse(text); return j?.sessionId && j?.cwd ? j : null; } catch { return null; }
}
const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
// One line per sub-agent: id, "birth mtime" of its transcript (seconds), its meta.json.
const SUBS_SCRIPT = 'cd "$1" 2>/dev/null || exit 0; for m in agent-*.meta.json; do [ -e "$m" ] || continue; id=${m%.meta.json}; printf "%s\\t%s\\t%s\\n" "$id" "$(stat -f "%B %m" "$id.jsonl" 2>/dev/null)" "$(tr -d "\\n" < "$m")"; done';
// The session transcript from byte $2 on, complete lines only: "<task-id>\t<status>\t<timestamp>" per
// <task-notification>, then "OFF\t<bytes read>". A shrunk file starts over ("RESET").
const NOTES_SCRIPT = 'f=$1; o=$2; s=$(stat -f %z "$f" 2>/dev/null) || exit 0; if [ "$s" -lt "$o" ]; then o=0; echo RESET; fi; tail -c +$((o+1)) "$f" | perl -ne \'BEGIN{$n=0} last unless /\\n$/; $n+=length; my ($ts)=/"timestamp":"([^"]+)"/; while(/task-id>([A-Za-z0-9_-]+)<\\/task-id>.{0,900}?<status>([a-z_]+)<\\/status>/g){print "$1\\t$2\\t$ts\\n"} END{print "OFF\\t$n\\n"}\'';
// Per Codex rollout: path, mtime, the last turn marker in its end.
const CODEX_STATE_SCRIPT = 'for f; do printf "%s\\t%s\\t%s\\n" "$f" "$(stat -f %m "$f" 2>/dev/null)" "$(tail -c 65536 "$f" 2>/dev/null | grep -oE \'"type":"(task_started|task_complete|turn_aborted)"\' | tail -1)"; done';
// Per Antigravity conversation, and its sub-agents' in turn: its transcript times, its sub-agent records.
const AGY_SCRIPT = 'cd "$1" 2>/dev/null || exit 0; shift; q="$*"; seen=" "; while [ -n "$q" ]; do set -- $q; c=$1; shift; q="$*"; case "$seen" in *" $c "*) continue;; esac; seen="$seen$c "; g="$c/.system_generated"; printf "M\\t%s\\t%s\\n" "$c" "$(stat -f "%B %m" "$g/logs/transcript.jsonl" 2>/dev/null)"; for s in "$g"/subagents/*.json; do [ -e "$s" ] || continue; printf "S\\t%s\\t%s\\n" "$c" "$(tr -d "\\n" < "$s")"; q="$q $(basename "$s" .json)"; done; done; exit 0';

// Another machine (`hc machine ls`): everything a poll needs in one ssh round, as tagged lines. The
// arguments say what to read: C:<slug>:<sid>:<bytes read> per Claude session, X:<pid> Codex processes,
// G:<pid> Antigravity processes, E:<pid> orphaned CLIs (their HC_TERMINAL_ID), T:<conv>:<mtime> the
// Antigravity transcripts already parsed. Linux: GNU stat, /proc instead of lsof and ps -E.
const REMOTE_POLL_MS = 6000;
// The remote round's own exec timeout, under POLL_MAX_MS so a slow ssh normally ends there first.
const REMOTE_EXEC_MS = 15000;
const REMOTE_SCRIPT = String.raw`C=$HOME/.claude; X=$HOME/.codex; A=$HOME/.gemini/antigravity-cli
ps -u "$(id -u)" -ww -o pid=,ppid=,etime=,args= 2>/dev/null | sed 's/^/P /'
for f in "$C"/sessions/*.json; do [ -e "$f" ] || continue; p=$(basename "$f" .json); [ -d "/proc/$p" ] && printf 'C\t%s\t%s\n' "$p" "$(tr -d '\n' < "$f")"; done
printf 'K\tcodex\t%s\n' "$(grep -m1 -E '^[[:space:]]*model[[:space:]]*=' "$X/config.toml" 2>/dev/null)"
printf 'K\tagy\t%s\n' "$(tr -d '\n' < "$A/settings.json" 2>/dev/null)"
xp=; gp=; known=' '
cl() {
  d="$C/projects/$1/$2"; f="$d.jsonl"; off=$3
  for m in "$d"/subagents/agent-*.meta.json; do [ -e "$m" ] || continue; id=$(basename "$m" .meta.json); printf 'A\t%s\t%s\t%s\t%s\n' "$2" "$id" "$(stat -c '%W %Y' "$d/subagents/$id.jsonl" 2>/dev/null)" "$(tr -d '\n' < "$m")"; done
  printf 'Z\t%s\n' "$2"
  s=$(stat -c %s "$f" 2>/dev/null) || return 0
  if [ "$s" -lt "$off" ]; then off=0; printf 'R\t%s\n' "$2"; fi
  tail -c +$((off+1)) "$f" | S=$2 perl -ne 'BEGIN{$n=0} last unless /\n$/; $n+=length; my ($ts)=/"timestamp":"([^"]+)"/; while(/task-id>([A-Za-z0-9_-]+)<\/task-id>.{0,900}?<status>([a-z_]+)<\/status>/g){print "N\t$ENV{S}\t$1\t$2\t$ts\n"} END{print "O\t$ENV{S}\t$n\n"}'
  mo() { tail -c "$1" "$f" 2>/dev/null | perl -ne 'print "$1\n" if /"type":"assistant"/ && /"model":"([^"]+)"/ && $1 ne "<synthetic>"' | tail -1; }
  m=$(mo 262144); [ -n "$m" ] || m=$(mo 4194304)
  printf 'M\t%s\t%s\n' "$2" "$m"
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
print(json.dumps([dict(r) for r in c.execute(sys.argv[2])]))' "$db" "$q" 2>/dev/null)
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

// Antigravity transcript end -> {done, model, task, start}.
function agyParse(text) {
  const lines = text.split("\n");
  let lastIn = -1, lastSend = -1, lastPlain = false, model = null, task = null, start = null;
  lines.forEach((l, i) => {
    let j;
    try { j = JSON.parse(l); } catch { return; }
    const calls = Array.isArray(j.tool_calls) ? j.tool_calls : [];
    if (j.type === "PLANNER_RESPONSE") {
      if (j.model) model = j.model;
      lastPlain = !calls.length && j.status === "DONE";
      if (calls.some((c) => c?.name === "send_message")) lastSend = i;
    } else if (j.type === "SYSTEM_MESSAGE" || j.type === "USER_INPUT") {
      lastPlain = false;
      const c = String(j.content ?? "");
      if (j.type === "USER_INPUT" || c.includes("[Message]")) {
        lastIn = i;
        if (!task) { const m = /content=([^\n]*)/.exec(c); task = m ? m[1].trim().slice(0, 80) : null; }
      }
    } else if (j.type !== "GENERIC" || j.status !== "DONE") lastPlain = false;
    if (!start && j.created_at) start = Date.parse(j.created_at) || null;
  });
  return { done: lastPlain && lastSend > lastIn, model, task, start };
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    // agents-plus state: per terminal what it runs and its Claude session; per session folder its sub-agents.
    this.info = new Map();
    this.subs = new Map();
    this.watches = new Map();
    this.cfg = { at: 0 };
    // Process table (pid -> {ppid, start, args}), children by ppid; one ps call per poll.
    this.procs = new Map();
    this.kidsOf = new Map();
    // Codex/Antigravity sub-agents and one-shot CLIs, per terminal address: trees of virtual items.
    this.cx = new Map();
    this.ag = new Map();
    this.cli = new Map();
    this.agyCache = new Map();
    // Orphaned one-shot CLIs: "pid args" -> the HC_TERMINAL_ID in its environment (or null).
    this.envOf = new Map();
    // The app's program table (knownAgents()), for one-shot CLI rows' icons.
    this.known = null;
    this.knownAt = 0;
    this.extAt = 0;
    this.sig = "";
    // agents-plus: terminals on other machines (`<machine>/<terminal>`), per machine name: their own state, polled apart.
    this.remote = new Map();
    // Background work starts only in a live window (a check runs init() for real); every task below
    // belongs to this view, so a reload or close stops it and the new build's init() registers it again.
    if (checking()) return;
    // Re-renders relative times (idle/stale) every 30 s.
    cx.timer.every(30000, (cx) => cx.notify());
    // A poll that never settles (a call that hangs) must not stop the rows: after POLL_MAX_MS the loop goes on
    // without it (what it was waiting on is kept in localStorage "stall"); a late finish of the stuck one is dropped.
    cx.spawn(async (cx) => {
      for (let gen = 1; ; gen++) {
        this.gen = gen;
        let done = false;
        const p = this.poll(cx, gen).catch(() => {}).then(() => { done = true; });
        await Promise.race([p, cx.sleep(POLL_MAX_MS)]);
        if (!done) {
          try { localStorage.setItem("stall", JSON.stringify({ at: Date.now(), stage: this.stage ?? null })); } catch {}
          this.stage = null;
        }
        await cx.sleep(4000);
      }
    });
    // Other machines: one loop per machine with live agent terminals, each its own ssh round every
    // REMOTE_POLL_MS (no folder watch there). Loops never wait on each other or on the local poll.
    this.remoteLoops = new Map();
    cx.spawn(async (cx) => {
      for (;;) {
        try { this.startRemoteLoops(cx); } catch {}
        await cx.sleep(REMOTE_POLL_MS);
      }
    });
  }

  // Finds new agent terminals and refreshes what's cheap; process lookups happen once per terminal.
  async poll(cx, gen = this.gen) {
    const now = Date.now();
    const cur = () => gen === this.gen;
    const at = (st) => { if (cur()) this.stage = st; };
    const live = terminals().filter((k) => k.state === "live" && !String(k.address).includes("/"));
    const seen = new Set();
    let dirty = false;
    if (now - this.cfg.at > 60000) {
      this.cfg.at = now;
      const toml = await readTextFile(`${CODEX}/config.toml`).catch(() => null);
      this.cfg.codex = /^\s*model\s*=\s*"([^"]+)"/m.exec(toml ?? "")?.[1] ?? null;
      const agy = await readTextFile(`${AGY}/settings.json`).catch(() => null);
      try { this.cfg.agy = JSON.parse(agy ?? "null")?.model ?? null; } catch { this.cfg.agy = null; }
    }
    if (CLI_OWN_ICON && now - this.knownAt > 600000) {
      this.knownAt = now;
      at("knownAgents");
      this.known = await knownAgents().catch(() => this.known);
    }
    at("ps");
    await this.scanProcs();
    if (!cur()) return;
    // One-shot CLIs first, from this ps table alone, so a slow step below can't hold them back.
    for (const [addr, inf] of this.info) this.cli.set(addr, [...this.cliTree(inf.pid), ...(this.orphRows?.get(addr) ?? [])]);
    for (const k of live) {
      const kind = kindOf(k);
      if (!kind) continue;
      seen.add(k.address);
      let inf = this.info.get(k.address);
      if (!inf || inf.kind !== kind) { inf = { kind, at: 0 }; this.info.set(k.address, inf); }
      // The terminal's own process (root of its process tree), re-asked when it's gone.
      if (!inf.pid || !this.procs.has(inf.pid)) {
        try {
          at(`hc get ${k.address}`);
          const d = JSON.parse((await hc(["get", k.address])).stdout);
          inf.pid = d.pid ?? null; inf.fg = d.foreground?.pid ?? null; inf.created = d.created_ms ?? 0; inf.cwdNow = d.foreground?.cwd ?? d.cwd ?? null;
          if (inf.argvModel === undefined) inf.argvModel = argvModel(d.foreground?.argv) ?? argvModel(d.argv);
        } catch {}
      }
      if (kind === "claude") {
        if (now - inf.at >= 30000) {
          inf.at = now;
          at(`claude session ${k.address}`);
          if (await this.claudeSession(k.address, inf, cx)) dirty = true;
          if (inf.dir) await this.loadNotes(inf);
        }
        if (inf.modelDirty && now - (inf.modelAt ?? 0) > 15000) { await this.loadModel(inf); dirty = true; }
        if (inf.dir && this.watches.get(inf.slug)?.failed && now - (inf.subsAt ?? 0) > 30000) { await this.loadSubs(inf.dir, inf); await this.loadNotes(inf); dirty = true; }
      } else if (kind !== "agent" && (now - inf.at >= 300000 || inf.cfg !== this.cfg[kind])) {
        inf.at = now;
        inf.cfg = this.cfg[kind];
        const m = inf.argvModel ?? this.cfg[kind] ?? null;
        if (m !== inf.model) { inf.model = m; dirty = true; }
      }
    }
    for (const a of [...this.info.keys()]) if (!seen.has(a)) { this.info.delete(a); dirty = true; }
    for (const m of [this.cx, this.ag, this.cli]) for (const a of [...m.keys()]) if (!seen.has(a)) m.delete(a);
    const slugs = new Set([...this.info.values()].map((i) => i.slug).filter(Boolean));
    for (const [slug, w] of this.watches) if (!slugs.has(slug)) { this.watches.delete(slug); w.pending?.cancel(); }
    for (const slug of slugs) this.watch(slug, cx);
    if (!cur()) return;
    // One-shot CLIs under each agent terminal: every poll, from the ps table already read.
    at("cli orphans");
    const orphans = await this.cliOrphans([...this.info.values()].map((i) => i.pid)).catch(() => new Map());
    this.orphRows = orphans;
    for (const [addr, inf] of this.info) this.cli.set(addr, [...this.cliTree(inf.pid), ...(orphans.get(addr) ?? [])]);
    // Codex and Antigravity sub-agents: open files (lsof) every 8 s.
    if (now - this.extAt >= 8000) {
      this.extAt = now;
      const byKind = (kd) => live.filter((k) => this.info.get(k.address)?.kind === kd);
      const cxt = byKind("codex"), agt = byKind("agy");
      at("codex/agy sub-agents");
      if (cxt.length) await this.loadCodex(cxt, now).catch(() => {}); else this.cx.clear();
      if (agt.length) await this.loadAgy(agt, now).catch(() => {}); else this.ag.clear();
    }
    if (!cur()) return;
    at(null);
    const sig = JSON.stringify([...this.cx, ...this.ag, ...this.cli].map(([a, l]) => [a, this.sigOf(l)]))
      + JSON.stringify([...this.info.values()].map((i) => [i.claudePid && this.procs.has(i.claudePid), i.notesSig]));
    if (sig !== this.sig) { this.sig = sig; dirty = true; }
    if (dirty) cx.notify();
  }

  sigOf(list) {
    return (list ?? []).map((v) => `${v.key}:${v.stale ? 1 : 0}:${v.model ?? ""}:${v.name}(${this.sigOf(v.kids)})`).join(",");
  }

  // The whole process table in one call.
  async scanProcs() {
    const r = await exec("ps", ["-axo", "pid=,ppid=,etime=,args="]).catch(() => null);
    if (!r?.stdout) return;
    const now = Date.now();
    const procs = new Map(), kids = new Map();
    for (const line of r.stdout.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const pid = +m[1], ppid = +m[2];
      procs.set(pid, { pid, ppid, start: now - etimeMs(m[3]), args: m[4] });
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid).push(pid);
    }
    this.procs = procs;
    this.kidsOf = kids;
  }

  // `ctx`: whose process table (this machine's, or a remote machine's state).
  descendants(pid, ctx = this) {
    const out = [];
    const stack = [...(ctx.kidsOf.get(pid) ?? [])];
    while (stack.length) { const p = stack.pop(); out.push(p); stack.push(...(ctx.kidsOf.get(p) ?? [])); }
    return out;
  }

  // One-shot agent CLIs below a terminal's process: a tree of virtual items (a CLI started by a CLI nests).
  cliTree(root, ctx = this) {
    return root && ctx.procs.has(root) ? this.cliWalk(root, null, ctx) : [];
  }

  // `same`: the CLI whose process is `pid`; its direct child running the same CLI (node wrapper ->
  // native binary) is the same run, not a nested one.
  cliWalk(pid, same, ctx = this) {
    const out = [];
    for (const c of ctx.kidsOf.get(pid) ?? []) {
      const p = ctx.procs.get(c);
      const o = p ? oneShot(p.args) : null;
      if (o && same === o.cli) { out.push(...this.cliWalk(c, o.cli, ctx)); continue; }
      if (!o) { out.push(...this.cliWalk(c, null, ctx)); continue; }
      out.push(this.cliNode(c, p, o, ctx));
    }
    return out;
  }

  cliNode(c, p, o, ctx = this) {
    return {
      key: `cli-${c}`, src: "cli", cli: o.cli, pid: c,
      name: o.task ? `${CLI_NAME[o.cli]}: ${o.task}` : CLI_NAME[o.cli],
      model: o.model ?? (o.cli === "codex" ? ctx.cfg.codex : o.cli === "agy" ? ctx.cfg.agy : null),
      start: p.start, stale: false, kids: this.cliWalk(c, o.cli, ctx),
      tip: [`Process: ${CLI_NAME[o.cli]} (pid ${c})`, o.task ? `Task: ${o.task}` : null, o.effort ? `Effort: ${o.effort}` : null],
    };
  }

  // One-shot CLIs outside every agent terminal's process tree (a CLI sent to the background whose shell
  // then exited is re-parented to launchd): placed by the HC_TERMINAL_ID in their environment, read once
  // per process (ps -E, only for these few pids). Address -> virtual items; no value, no row.
  async cliOrphans(roots) {
    const under = new Set();
    for (const r of roots) if (r && this.procs.has(r)) { under.add(r); for (const d of this.descendants(r)) under.add(d); }
    const found = [];
    for (const [pid, p] of this.procs) {
      if (under.has(pid)) continue;
      const o = oneShot(p.args);
      if (!o) continue;
      // Only a CLI's top process: one below another CLI is in that CLI's tree.
      let a = p.ppid, nested = false;
      for (let n = 0; a > 1 && n < 64; n++) {
        const q = this.procs.get(a);
        if (!q) break;
        if (oneShot(q.args)) { nested = true; break; }
        a = q.ppid;
      }
      if (!nested) found.push({ pid, p, o, key: `${pid} ${p.args}` });
    }
    const want = found.filter((f) => !this.envOf.has(f.key));
    if (want.length) {
      const r = await exec("ps", ["-E", "-ww", "-o", "pid=,command=", "-p", want.map((f) => f.pid).join(",")]).catch(() => null);
      if (r) {
        const got = new Map();
        for (const line of (r.stdout ?? "").split("\n")) {
          const m = /^\s*(\d+)\s(.*)$/.exec(line);
          // The environment follows the arguments: the last match is the real one.
          if (m) got.set(+m[1], [...m[2].matchAll(/(?:^|\s)HC_TERMINAL_ID=(\S+)/g)].pop()?.[1] ?? null);
        }
        for (const f of want) this.envOf.set(f.key, got.get(f.pid) ?? null);
      }
    }
    const keep = new Set(found.map((f) => f.key));
    for (const k of [...this.envOf.keys()]) if (!keep.has(k)) this.envOf.delete(k);
    const by = new Map();
    for (const f of found) {
      const t = this.envOf.get(f.key);
      if (!t || !this.info.has(t)) continue;
      if (!by.has(t)) by.set(t, []);
      by.get(t).push(this.cliNode(f.pid, f.p, f.o));
    }
    return by;
  }

  // <task-notification> statuses from the parent session's transcript, read from where the last read stopped.
  async loadNotes(inf) {
    if (!inf.slug || !inf.sid) return;
    const file = `${CLAUDE}/projects/${inf.slug}/${inf.sid}.jsonl`;
    if (inf.notesFile !== file) { inf.notesFile = file; inf.notesOff = 0; inf.notes = new Map(); }
    const r = await exec("/bin/sh", ["-c", NOTES_SCRIPT, "agents-plus", file, String(inf.notesOff)], { timeout: 60000 }).catch(() => null);
    if (!r?.stdout) return;
    for (const line of r.stdout.split("\n")) {
      const [a, b, c] = line.split("\t");
      if (a === "RESET") { inf.notesOff = 0; inf.notes = new Map(); continue; }
      if (a === "OFF") { inf.notesOff += Number(b) || 0; continue; }
      if (!a || !b) continue;
      const at = c ? Date.parse(c) || 0 : 0;
      const old = inf.notes.get(a);
      if (!old || at >= old.at) inf.notes.set(a, { status: b, at });
    }
    inf.notesSig = [...inf.notes].map(([k, v]) => k + v.status + v.at).join();
  }

  // The terminal's Claude process: the terminal's own pid, its foreground, or a child of its shell.
  async claudeSession(addr, inf, cx) {
    let s = await readSession(inf.claudePid);
    if (!s) {
      inf.claudePid = null;
      let d = null;
      try { d = JSON.parse((await hc(["get", addr])).stdout); } catch {}
      for (const p of [d?.foreground?.pid, d?.pid]) {
        if ((s = await readSession(p))) { inf.claudePid = p; break; }
      }
      if (!s && d?.pid) {
        const pg = await exec("pgrep", ["-P", String(d.pid)]).catch(() => null);
        for (const p of (pg?.stdout ?? "").split(/\s+/).filter(Boolean)) {
          if ((s = await readSession(p))) { inf.claudePid = Number(p); break; }
        }
      }
    }
    if (!s) {
      const had = Boolean(inf.dir);
      inf.sid = inf.dir = inf.slug = null;
      return had;
    }
    if (s.sessionId === inf.sid && slugOf(s.cwd) === inf.slug) return false;
    inf.sid = s.sessionId;
    inf.slug = slugOf(s.cwd);
    inf.dir = `${CLAUDE}/projects/${inf.slug}/${inf.sid}/subagents`;
    await this.loadModel(inf);
    await this.loadSubs(inf.dir, inf);
    await this.loadNotes(inf);
    return true;
  }

  // The model of the session's last assistant message; only the file's end is read.
  async loadModel(inf) {
    inf.modelAt = Date.now();
    inf.modelDirty = false;
    if (!inf.slug || !inf.sid) return;
    // The end first; a longer end only when that holds no real assistant turn (e.g. only "<synthetic>").
    for (const bytes of ["262144", "4194304"]) {
      const r = await exec("tail", ["-c", bytes, `${CLAUDE}/projects/${inf.slug}/${inf.sid}.jsonl`]).catch(() => null);
      const lines = (r?.stdout ?? "").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"assistant"')) continue;
        try {
          const j = JSON.parse(lines[i]);
          const m = j?.type === "assistant" ? j.message?.model : null;
          if (m && m !== "<synthetic>") { inf.model = m; return; }
        } catch {}
      }
    }
  }

  async loadSubs(dir, inf) {
    if (inf) inf.subsAt = Date.now();
    const r = await exec("/bin/sh", ["-c", SUBS_SCRIPT, "agents-plus", dir]).catch(() => null);
    const list = [];
    for (const line of (r?.stdout ?? "").split("\n")) {
      const [id, times, json] = line.split("\t");
      if (!id || !json) continue;
      try {
        const meta = JSON.parse(json);
        const [b, m] = (times ?? "").trim().split(/\s+/).map(Number);
        list.push({ ...meta, id, start: b ? b * 1000 : null, end: m ? m * 1000 : null });
      } catch {}
    }
    list.sort((x, y) => (x.start ?? 0) - (y.start ?? 0));
    this.subs.set(dir, list);
  }

  // Codex: the app-server daemon is shared by every codex TUI, so open rollouts say which threads are live,
  // not whose. A terminal takes the root thread whose name its title starts with; else, when it is the only
  // codex terminal in that folder, the newest root thread there started after it. Otherwise none (no guess).
  async loadCodex(terms, now) {
    const pids = new Set();
    for (const [pid, p] of this.procs) if (/(^|\/)codex(\s|$)/.test(p.args.split(/\s+/)[0] ?? "") && !/^\/Applications\//.test(p.args) && (/\bapp-server\b/.test(p.args) || terms.some((k) => this.info.get(k.address)?.pid === pid))) pids.add(pid);
    if (!pids.size) { this.cx.clear(); return; }
    const lo = await exec("lsof", ["-a", "-p", [...pids].join(","), "-Fn"]).catch(() => null);
    const open = new Set();
    for (const l of (lo?.stdout ?? "").split("\n")) {
      const m = /^n.*\/rollout-[^/]*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(l);
      if (m) open.add(m[1]);
    }
    if (!open.size) { this.cx.clear(); return; }
    const ids = [...open].filter((i) => UUID.test(i)).map((i) => `'${i}'`).join(",");
    const q = `with recursive tr(id) as (select id from threads where id in (${ids}) union select e.child_thread_id from thread_spawn_edges e join tr on e.parent_thread_id = tr.id)
      select t.id, t.name, t.cwd, t.created_at_ms as created, t.rollout_path as path, t.agent_nickname as nick, t.agent_path as apath, t.model, t.reasoning_effort as effort, e.parent_thread_id as parent
      from threads t join tr on t.id = tr.id left join thread_spawn_edges e on e.child_thread_id = t.id`;
    const r = await exec("sqlite3", ["-readonly", "-json", `${CODEX}/state_5.sqlite`, q]).catch(() => null);
    let rows = [];
    try { rows = JSON.parse(r?.stdout || "[]"); } catch { return; }
    const kids = rows.filter((x) => x.parent && x.path);
    const st = new Map();
    if (kids.length) {
      const s = await exec("/bin/sh", ["-c", CODEX_STATE_SCRIPT, "agents-plus", ...kids.map((x) => x.path)]).catch(() => null);
      for (const l of (s?.stdout ?? "").split("\n")) {
        const [p, m, mark] = l.split("\t");
        if (p) st.set(p, { end: (Number(m) || 0) * 1000, running: !/task_complete|turn_aborted/.test(mark ?? "") });
      }
    }
    this.cx = this.codexTrees(terms, rows, open, st, now);
  }

  // Codex trees per terminal from the thread rows (`rows`), the open rollouts' ids (`open`) and
  // each child rollout's state (`st`, path -> {end, running}). Shared by this machine and remote ones.
  codexTrees(terms, rows, open, st, now) {
    const kids = rows.filter((x) => x.parent && x.path);
    const byParent = new Map();
    for (const x of kids) { if (!byParent.has(x.parent)) byParent.set(x.parent, []); byParent.get(x.parent).push(x); }
    // Running children as items; a finished one's running children move up to its place.
    const build = (id) => (byParent.get(id) ?? []).sort((a, b) => (a.created ?? 0) - (b.created ?? 0)).flatMap((x) => {
      const s = st.get(x.path) ?? { running: true, end: 0 };
      const sub = build(x.id);
      if (!s.running) return sub;
      const name = (x.apath ?? "").split("/").filter(Boolean).pop() || x.nick || "Sub-agent";
      return [{
        key: `cx-${x.id}`, src: "codex", name, model: x.model, start: x.created, end: s.end,
        stale: Boolean(s.end && now - s.end > STALE_MS), kids: sub,
        tip: [x.nick ? `Agent: ${x.nick}` : null, x.apath ? `Path: ${x.apath}` : null, x.effort ? `Effort: ${x.effort}` : null],
      }];
    });
    const roots = rows.filter((x) => !x.parent && open.has(x.id));
    const claimed = new Set();
    const assign = new Map();
    for (const k of terms) {
      const head = String(k.title ?? "").split(" | ")[0].trim();
      const hit = head && roots.find((x) => x.name && x.name.trim() === head && !claimed.has(x.id));
      if (hit) { claimed.add(hit.id); assign.set(k.address, hit); }
    }
    for (const k of terms) {
      if (assign.has(k.address)) continue;
      const inf = this.infoOf(k.address);
      const cwd = inf?.cwdNow ?? k.cwd;
      if (terms.filter((o) => !assign.has(o.address) && (this.infoOf(o.address)?.cwdNow ?? o.cwd) === cwd).length !== 1) continue;
      const c = roots.filter((x) => !claimed.has(x.id) && x.cwd === cwd && (x.created ?? 0) >= (inf?.created ?? 0) - 5000).sort((a, b) => (b.created ?? 0) - (a.created ?? 0))[0];
      if (c) { claimed.add(c.id); assign.set(k.address, c); }
    }
    const out = new Map();
    for (const k of terms) { const root = assign.get(k.address); if (root) out.set(k.address, build(root.id)); }
    return out;
  }

  // Antigravity: the agy process holds its conversations' brain/<id> folders open (and conversations/<id>.db
  // while writing), the root's and its sub-agents'. Sub-agent records are brain/<id>/.system_generated/subagents/<child>.json; their state stays
  // ALIVE, so "finished" is read from the child's transcript: its last step a plain reply, after a
  // send_message that came after the last message it received.
  async loadAgy(terms, now) {
    const next = new Map();
    for (const k of terms) {
      const inf = this.info.get(k.address);
      const pids = inf?.pid ? [inf.pid, ...this.descendants(inf.pid)] : [];
      if (!pids.length) continue;
      const lo = await exec("lsof", ["-a", "-p", pids.join(","), "-Fn"]).catch(() => null);
      const convs = new Set();
      for (const l of (lo?.stdout ?? "").split("\n")) {
        // Open conversations/<id>.db while it works; brain/<id> (watched folder) stays open the whole session.
        const m = /^n.*\/antigravity-cli\/(?:conversations\/([0-9a-f-]{36})\.db|brain\/([0-9a-f-]{36}))$/.exec(l);
        if (m) m[1] = m[1] ?? m[2];
        if (m && UUID.test(m[1])) convs.add(m[1]);
      }
      if (!convs.size) continue;
      const r = await exec("/bin/sh", ["-c", AGY_SCRIPT, "agents-plus", `${AGY}/brain`, ...convs]).catch(() => null);
      const times = new Map(), recs = [];
      for (const l of (r?.stdout ?? "").split("\n")) {
        const [kind, c, rest] = l.split("\t");
        if (kind === "M") { const [b, m] = (rest ?? "").trim().split(/\s+/).map(Number); times.set(c, { start: b ? b * 1000 : null, end: m ? m * 1000 : null }); }
        else if (kind === "S") { try { const j = JSON.parse(rest); if (UUID.test(j.conversationId ?? "")) recs.push({ parent: c, ...j }); } catch {} }
      }
      for (const x of recs) {
        const tm = times.get(x.conversationId) ?? { end: null };
        const cache = this.agyCache.get(x.conversationId);
        if (cache && cache.end === tm.end && tm.end) continue;
        this.agyCache.set(x.conversationId, { end: tm.end, ...(await this.agyState(x.conversationId)) });
      }
      next.set(k.address, this.agyTrees(convs, times, recs, this.agyCache, now));
    }
    this.ag = next;
    if (this.agyCache.size > 300) this.agyCache.clear();
  }

  // A terminal's Antigravity tree: its open conversations (`convs`), their transcript times, the
  // sub-agent records under them and each child's parsed state (`cache`). Shared with remote machines.
  agyTrees(convs, times, recs, cache, now) {
    const childIds = new Set(recs.map((x) => x.conversationId));
    const byParent = new Map();
    for (const x of recs) { if (!byParent.has(x.parent)) byParent.set(x.parent, []); byParent.get(x.parent).push(x); }
    const build = (id, seen = new Set()) => {
      if (seen.has(id)) return [];
      seen.add(id);
      return (byParent.get(id) ?? []).flatMap((x) => {
        const c = cache.get(x.conversationId) ?? {};
        const tm = times.get(x.conversationId) ?? {};
        const sub = build(x.conversationId, seen);
        if (c.done || !tm.end) return sub;
        const d = x.subagentDescriptor ?? {};
        return [{
          key: `ag-${x.conversationId}`, src: "agy", name: d.role || d.typeName || "Sub-agent", agentType: d.typeName,
          model: c.model, start: c.start ?? tm.start, end: tm.end, stale: Boolean(tm.end && now - tm.end > STALE_MS), kids: sub,
          tip: [d.typeName ? `Type: ${d.typeName}` : null, c.task ? `Task: ${c.task}` : null],
        }];
      });
    };
    return [...convs].filter((c) => !childIds.has(c)).flatMap((c) => build(c));
  }

  async agyState(id) {
    const r = await exec("tail", ["-c", "262144", `${AGY}/brain/${id}/.system_generated/logs/transcript.jsonl`]).catch(() => null);
    return agyParse(r?.stdout ?? "");
  }

  // ---- other machines ----
  // Live agent terminals on other machines, by machine name.
  remoteTerms() {
    const by = new Map();
    for (const k of terminals()) {
      const a = String(k.address ?? "");
      const i = a.indexOf("/");
      if (i < 0 || k.state !== "live" || !kindOf(k)) continue;
      const m = a.slice(0, i);
      if (!by.has(m)) by.set(m, []);
      by.get(m).push(k);
    }
    return by;
  }

  // Starts a poll loop for each machine that has agent terminals and none yet; drops the state of
  // machines without any.
  startRemoteLoops(cx) {
    const by = this.remoteTerms();
    let dirty = false;
    for (const m of [...this.remote.keys()]) if (!by.has(m) && !this.remoteLoops.has(m)) { this.remote.delete(m); dirty = true; }
    if (dirty) cx.notify();
    for (const m of by.keys()) {
      if (this.remoteLoops.has(m)) continue;
      const token = {};
      this.remoteLoops.set(m, token);
      cx.spawn(async (cx) => {
        try { await this.remoteLoop(m, token, cx); } finally { if (this.remoteLoops.get(m) === token) this.remoteLoops.delete(m); }
      });
    }
  }

  // One machine's polls. A round that never settles (a hung ssh or hc call) is given up after POLL_MAX_MS:
  // the loop goes on, the late result is dropped (run.dead), and what it was waiting on is kept in
  // localStorage "stall.<machine>". Ends when the machine has no agent terminals left.
  async remoteLoop(on, token, cx) {
    for (let gen = 1; this.remoteLoops.get(on) === token; gen++) {
      const terms = this.remoteTerms().get(on);
      if (!terms) {
        if (this.remote.delete(on)) cx.notify();
        return;
      }
      // Disconnected (layout not ready): skip the round, show no rows rather than old ones.
      const ready = machines().some((x) => x.name === on && x.layout === "ready");
      if (!ready) {
        const R = this.remote.get(on);
        if (R && this.clearRemote(R)) cx.notify();
        await cx.sleep(REMOTE_POLL_MS);
        continue;
      }
      const run = { gen, stage: null, dead: false };
      let done = false, dirty = false;
      const p = this.pollMachine(on, terms, run).then((d) => { dirty = d; }, () => {}).then(() => { done = true; });
      await Promise.race([p, cx.sleep(POLL_MAX_MS)]);
      if (!done) {
        run.dead = true;
        try { localStorage.setItem(`stall.${on}`, JSON.stringify({ at: Date.now(), machine: on, stage: run.stage })); } catch {}
      } else if (dirty) cx.notify();
      await cx.sleep(REMOTE_POLL_MS);
    }
  }

  // Empties a machine's rows; true if it had any.
  clearRemote(R) {
    R.procs = new Map(); R.kidsOf = new Map(); R.sessions = new Map(); R.subs = new Map(); R.cx = new Map(); R.ag = new Map(); R.cli = new Map();
    const was = R.sig;
    R.sig = "";
    return was !== "";
  }

  // `run`: this round's {stage, dead}; once the loop gave up on it (dead), it changes nothing.
  async pollMachine(on, terms, run = { stage: null, dead: false }) {
    let R = this.remote.get(on);
    if (!R) {
      R = { on, info: new Map(), procs: new Map(), kidsOf: new Map(), cfg: { codex: null, agy: null }, sessions: new Map(),
        subs: new Map(), cx: new Map(), ag: new Map(), cli: new Map(), envOf: new Map(), agyCache: new Map(), sig: "" };
      this.remote.set(on, R);
    }
    const seen = new Set();
    for (const k of terms) {
      const kind = kindOf(k);
      seen.add(k.address);
      let inf = R.info.get(k.address);
      if (!inf || inf.kind !== kind) { inf = { kind, on, at: 0 }; R.info.set(k.address, inf); }
      // The terminal's process on that machine (hc get knows it), re-asked when it's gone from the table.
      if (!inf.pid || !R.procs.has(inf.pid)) {
        try {
          run.stage = `hc get ${k.address}`;
          const out = (await hc(["get", k.address])).stdout;
          if (run.dead) return false;
          const d = JSON.parse(out);
          inf.pid = d.pid ?? null; inf.created = d.created_ms ?? 0; inf.cwdNow = d.foreground?.cwd ?? d.cwd ?? null;
          if (inf.argvModel === undefined) inf.argvModel = argvModel(d.foreground?.argv) ?? argvModel(d.argv);
        } catch {}
      }
    }
    for (const a of [...R.info.keys()]) if (!seen.has(a)) R.info.delete(a);
    // What to read, from the last round's process table and session files (a new terminal shows a round later).
    const args = [];
    const bySid = new Map();
    for (const inf of R.info.values()) {
      if (inf.kind !== "claude") continue;
      const pid = inf.pid ? [inf.pid, ...this.descendants(inf.pid, R)].find((p) => R.sessions.has(p)) : null;
      const s = pid ? R.sessions.get(pid) : null;
      inf.claudePid = pid ?? null;
      if (!s) { inf.sid = inf.dir = inf.slug = null; continue; }
      if (s.sessionId !== inf.sid || slugOf(s.cwd) !== inf.slug) {
        inf.sid = s.sessionId; inf.slug = slugOf(s.cwd); inf.dir = `${on}:${inf.sid}`;
        inf.notesOff = 0; inf.notes = new Map(); inf.notesSig = "";
      }
      bySid.set(inf.sid, inf);
      args.push(`C:${inf.slug}:${inf.sid}:${inf.notesOff ?? 0}`);
    }
    const termOf = (kd) => [...R.info].filter(([, i]) => i.kind === kd && i.pid);
    const cxTerms = termOf("codex"), agTerms = termOf("agy");
    if (cxTerms.length) {
      const mine = new Set(cxTerms.flatMap(([, i]) => [i.pid, ...this.descendants(i.pid, R)]));
      for (const [pid, p] of R.procs) if (/(^|\/)codex(\s|$)/.test(p.args.split(/\s+/)[0] ?? "") && (/\bapp-server\b/.test(p.args) || mine.has(pid))) args.push(`X:${pid}`);
    }
    const agyPid = new Map();
    for (const [a, i] of agTerms) for (const p of [i.pid, ...this.descendants(i.pid, R)]) { agyPid.set(p, a); args.push(`G:${p}`); }
    for (const [id, c] of R.agyCache) if (c.end) args.push(`T:${id}:${Math.round(c.end / 1000)}`);
    const orphans = this.remoteOrphans(R);
    for (const f of orphans) if (!R.envOf.has(f.key)) args.push(`E:${f.pid}`);

    run.stage = "remote script";
    const r = await exec("sh", ["-c", REMOTE_SCRIPT, "agents-plus", ...args], { on, timeout: REMOTE_EXEC_MS }).catch(() => null);
    if (run.dead) return false;
    // Unreachable or failing: no rows rather than old ones.
    if (!r?.stdout) return this.clearRemote(R);
    run.stage = null;
    const now = Date.now();
    const procs = new Map(), kids = new Map(), sessions = new Map(), subs = new Map();
    const open = new Set(), st = new Map(), dpids = new Map(), times = new Map(), recs = [];
    let rows = [], tail = null;
    const tails = new Map();
    for (const line of r.stdout.split("\n")) {
      if (line.startsWith("P ")) {
        const m = /^P\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
        if (!m) continue;
        const pid = +m[1], ppid = +m[2];
        procs.set(pid, { pid, ppid, start: now - etimeMs(m[3]), args: m[4] });
        if (!kids.has(ppid)) kids.set(ppid, []);
        kids.get(ppid).push(pid);
        continue;
      }
      const f = line.split("\t");
      const [tag, a, b] = f;
      if (tag === "T") { if (tail && tail.id === a) tail.lines.push(f.slice(2).join("\t")); continue; }
      if (tag === "C") { try { const j = JSON.parse(b); if (j?.sessionId && j?.cwd) sessions.set(+a, j); } catch {} }
      else if (tag === "K") {
        if (a === "codex") R.cfg.codex = /model\s*=\s*"([^"]+)"/.exec(b ?? "")?.[1] ?? null;
        else if (a === "agy") { try { R.cfg.agy = JSON.parse(b || "null")?.model ?? null; } catch { R.cfg.agy = null; } }
      } else if (tag === "Z") { if (!subs.has(`${on}:${a}`)) subs.set(`${on}:${a}`, []); }
      else if (tag === "A") {
        const dir = `${on}:${a}`;
        try {
          const meta = JSON.parse(f.slice(4).join("\t"));
          const [bt, mt] = (f[3] ?? "").trim().split(/\s+/).map(Number);
          if (!subs.has(dir)) subs.set(dir, []);
          subs.get(dir).push({ ...meta, id: b, start: bt ? bt * 1000 : null, end: mt ? mt * 1000 : null });
        } catch {}
      } else if (tag === "R") { const inf = bySid.get(a); if (inf) { inf.notesOff = 0; inf.notes = new Map(); } }
      else if (tag === "N") {
        const inf = bySid.get(a);
        if (!inf || !b || !f[3]) continue;
        const at = f[4] ? Date.parse(f[4]) || 0 : 0;
        const old = inf.notes.get(b);
        if (!old || at >= old.at) inf.notes.set(b, { status: f[3], at });
      } else if (tag === "O") { const inf = bySid.get(a); if (inf) inf.notesOff = (inf.notesOff ?? 0) + (Number(b) || 0); }
      else if (tag === "M") { const inf = bySid.get(a); if (inf && b) inf.model = b; }
      else if (tag === "E") { for (const o of orphans) if (o.pid === +a) R.envOf.set(o.key, b || null); }
      else if (tag === "F") { if (UUID.test(a)) open.add(a); }
      else if (tag === "Q") { try { rows = JSON.parse(b || "[]"); } catch { rows = []; } }
      else if (tag === "W") st.set(a, { end: (Number(b) || 0) * 1000, running: !/task_complete|turn_aborted/.test(f[3] ?? "") });
      else if (tag === "D") { if (UUID.test(b)) { if (!dpids.has(+a)) dpids.set(+a, new Set()); dpids.get(+a).add(b); } }
      else if (tag === "G") { const [bt, mt] = (b ?? "").trim().split(/\s+/).map(Number); times.set(a, { start: bt ? bt * 1000 : null, end: mt ? mt * 1000 : null }); }
      else if (tag === "S") { try { const j = JSON.parse(f.slice(2).join("\t")); if (UUID.test(j.conversationId ?? "")) recs.push({ parent: a, ...j }); } catch {} }
      else if (tag === "U") { tail = { id: a, end: (Number(b) || 0) * 1000, lines: [] }; tails.set(a, tail); }
    }
    R.procs = procs; R.kidsOf = kids; R.sessions = sessions;
    for (const l of subs.values()) l.sort((x, y) => (x.start ?? 0) - (y.start ?? 0));
    R.subs = subs;
    for (const inf of bySid.values()) inf.notesSig = [...inf.notes].map(([k, v]) => k + v.status + v.at).join();
    // A main Codex/Antigravity row's model: its argv, else that machine's config.
    for (const inf of R.info.values()) if (inf.kind === "codex" || inf.kind === "agy") inf.model = inf.argvModel ?? R.cfg[inf.kind] ?? null;
    // One-shot CLIs: under the terminal's process, or orphaned and placed by HC_TERMINAL_ID (that machine's id).
    const byT = new Map();
    for (const o of this.remoteOrphans(R)) {
      const t = R.envOf.get(o.key);
      const addr = t ? `${on}/${t}` : null;
      if (!addr || !R.info.has(addr)) continue;
      if (!byT.has(addr)) byT.set(addr, []);
      byT.get(addr).push(this.cliNode(o.pid, o.p, o.o, R));
    }
    const keep = new Set(this.remoteOrphans(R).map((o) => o.key));
    for (const k of [...R.envOf.keys()]) if (!keep.has(k)) R.envOf.delete(k);
    R.cli = new Map([...R.info].map(([a, i]) => [a, [...this.cliTree(i.pid, R), ...(byT.get(a) ?? [])]]));
    // Codex and Antigravity sub-agents, with the same trees as here.
    const cxT = terms.filter((k) => R.info.get(k.address)?.kind === "codex");
    R.cx = cxT.length && open.size ? this.codexTrees(cxT, rows, open, st, now) : new Map();
    for (const t of tails.values()) R.agyCache.set(t.id, { end: t.end, ...agyParse(t.lines.join("\n")) });
    const ag = new Map();
    for (const [p, convs] of dpids) {
      const a = agyPid.get(p);
      if (!a) continue;
      if (!ag.has(a)) ag.set(a, new Set());
      for (const c of convs) ag.get(a).add(c);
    }
    R.ag = new Map([...ag].map(([a, convs]) => [a, this.agyTrees(convs, times, recs, R.agyCache, now)]));
    if (R.agyCache.size > 300) R.agyCache.clear();
    const sig = JSON.stringify([...R.info.keys()].map((a) => [a, this.infoOf(a)?.model ?? "", this.sigOf(this.virtual(a, now))]));
    if (sig === R.sig) return false;
    R.sig = sig;
    return true;
  }

  // One-shot CLIs on a remote machine outside its agent terminals' process trees (top CLI process only).
  remoteOrphans(R) {
    const under = new Set();
    for (const i of R.info.values()) if (i.pid && R.procs.has(i.pid)) { under.add(i.pid); for (const d of this.descendants(i.pid, R)) under.add(d); }
    const found = [];
    for (const [pid, p] of R.procs) {
      if (under.has(pid)) continue;
      const o = oneShot(p.args);
      if (!o) continue;
      let a = p.ppid, nested = false;
      for (let n = 0; a > 1 && n < 64; n++) {
        const q = R.procs.get(a);
        if (!q) break;
        if (oneShot(q.args)) { nested = true; break; }
        a = q.ppid;
      }
      if (!nested) found.push({ pid, p, o, key: `${pid} ${p.args}` });
    }
    return found;
  }

  // One recursive watch per project folder: sub-agent changes reload that session's list,
  // transcript changes mark its model for a (throttled) re-read and read new notifications.
  watch(slug, cx) {
    if (this.watches.has(slug)) return;
    const root = `${CLAUDE}/projects/${slug}`;
    const w = { failed: false };
    this.watches.set(slug, w);
    cx.spawn(async (cx) => {
      try {
        while (this.watches.get(slug) === w) {
          w.pending = watchFolder(root);
          const paths = await w.pending;
          if (this.watches.get(slug) !== w || !paths.length) continue;
          const all = paths.some((p) => p === root || p === `${root}/`);
          let dirty = false;
          for (const inf of this.info.values()) {
            if (inf.slug !== slug || !inf.sid) continue;
            if (all || paths.some((p) => p.includes(`/${inf.sid}/subagents`))) { await this.loadSubs(inf.dir, inf); dirty = true; }
            if (all || paths.some((p) => p.endsWith(`/${inf.sid}.jsonl`))) {
              const before = inf.notesSig;
              await this.loadNotes(inf);
              if (inf.notesSig !== before) dirty = true;
              if (Date.now() - (inf.modelAt ?? 0) > 15000) { await this.loadModel(inf); dirty = true; }
              else inf.modelDirty = true;
            }
          }
          if (dirty) cx.notify();
        }
      } catch {
        // Falls back to a 30 s re-read in poll(); a later poll tries watching again.
        w.failed = true;
        cx.timer.after(60000, () => { if (this.watches.get(slug) === w) this.watches.delete(slug); });
      }
    });
  }

  // A Claude sub-agent is over when meta says finished, or its last <task-notification> says so
  // (killed ones never get `finished`) and its transcript hasn't moved since (SendMessage restarts it).
  claudeOver(s, inf) {
    if (s.finished) return true;
    const n = inf.notes?.get(s.id.replace(/^agent-/, ""));
    if (!n || /^(running|started|pending|queued)$/.test(n.status)) return false;
    return !(n.at && s.end && s.end > n.at + 5000);
  }

  // Everything virtual under a terminal: Claude sub-agents, Codex/Antigravity sub-agents, one-shot CLIs.
  virtual(addr, now) {
    const inf = this.infoOf(addr);
    if (!inf) return [];
    // A remote terminal's rows live in its machine's state; the fields have the same names.
    const ctx = inf.on ? this.remote.get(inf.on) : this;
    if (!ctx) return [];
    const out = [];
    // A dead Claude process leaves no live sub-agents.
    if (inf.dir && (!inf.claudePid || ctx.procs.size === 0 || ctx.procs.has(inf.claudePid))) {
      for (const s of ctx.subs.get(inf.dir) ?? []) {
        if ((s.spawnDepth ?? 1) !== 1 || this.claudeOver(s, inf)) continue;
        out.push({
          key: `cc-${s.id}`, src: "claude", name: s.description || s.agentType || "Sub-agent", agentType: s.agentType,
          model: s.model, start: s.start, end: s.end, stale: Boolean(s.end && now - s.end > STALE_MS), kids: [],
          tip: [`Type: ${s.agentType || "?"}`],
        });
      }
    }
    out.push(...(ctx.cx.get(addr) ?? []), ...(ctx.ag.get(addr) ?? []), ...(ctx.cli.get(addr) ?? []));
    return out;
  }

  // A terminal's agents-plus state: this machine's in this.info, another machine's (`<machine>/<terminal>`) in its own.
  infoOf(addr) {
    const a = String(addr ?? "");
    const i = a.indexOf("/");
    return i < 0 ? this.info.get(a) : this.remote.get(a.slice(0, i))?.info.get(a);
  }

  modelOf(addr) {
    return prettyModel(this.infoOf(addr)?.model);
  }

  // A tree row's status word: a virtual sub-agent is listed only while it runs (or as stale).
  stOf(s) {
    if (s.v) return s.v.stale ? "stale" : "working";
    // A live Pheidias lane reports no status of its own: it works until its terminal ends.
    return kidStatus(s.t, this.listed) || (s.lane ? "working" : null);
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  // agents-plus: after the real ones, the terminal's virtual rows (sub-agents, one-shot CLIs), which may nest.
  // Each item: `path` (its ancestors' fold keys, nearest last) and `desc` (its own descendants).
  tree(all, addr, lead = [], path = []) {
    const owner = all.find((k) => k.address === addr);
    const kids = all.filter((k) => k.parent === addr && k.state === "live").map((k) => ({ k }));
    const virt = this.virtual(addr, Date.now()).map((v) => ({ v }));
    return this.branch(all, addr, { prog: owner?.program, model: this.infoOf(addr)?.model }, [...kids, ...virt], lead, path);
  }

  branch(all, addr, owner, nodes, lead, path) {
    const out = [];
    nodes.forEach((n, i) => {
      const last = i === nodes.length - 1;
      const lines = [...lead, last ? "└" : "├"];
      const next = [...lead, last ? "" : "│"];
      if (n.k) {
        // A Pheidias lane: its badge; its CLI's icon when Herdr doesn't know it as an agent (else Herdr's own).
        const lane = this.lane(n.k);
        const item = { t: n.k, lines, path, lane, prog: lane && !kindOf(n.k) ? this.cliProgram(all, lane.cli) : null };
        item.desc = this.tree(all, n.k.address, next, [...path, n.k.address]);
        out.push(item, ...item.desc);
        return;
      }
      const v = n.v;
      const key = `${addr}#${v.key}`;
      const prog = v.src === "cli" && CLI_OWN_ICON ? this.cliProgram(all, v.cli) ?? owner.prog : owner.prog;
      const item = { v, t: { address: key }, prog, parentModel: owner.model, lines, path };
      item.desc = this.branch(all, addr, { prog, model: v.model ?? owner.model }, (v.kids ?? []).map((c) => ({ v: c })), next, [...path, key]);
      out.push(item, ...item.desc);
    });
    return out;
  }

  // A terminal's Pheidias lane (laneOf), read once per terminal; its model falls back to that machine's CLI config.
  lane(k) {
    const id = `${k.address}\u0000${k.created_ms ?? ""}`;
    if (!this.lanes || this.lanes.size > 200) this.lanes = new Map();
    if (!this.lanes.has(id)) this.lanes.set(id, laneOf(k.argv));
    const l = this.lanes.get(id);
    if (!l) return null;
    const a = String(k.address ?? "");
    const cfg = (a.includes("/") ? this.remote.get(a.slice(0, a.indexOf("/")))?.cfg : this.cfg) ?? {};
    return { ...l, model: l.model ?? cfg[l.cli] ?? null };
  }

  // A lane row's hover box: its name, CLI, how it runs, task, model, effort. The row itself shows no model.
  laneTip(name, lane, model) {
    return [
      name,
      `Pheidias lane: ${CLI_PROG[lane.cli]?.name ?? lane.cli}, ${lane.long ? "long (interactive)" : "one-shot"}`,
      lane.task ? `Task: ${lane.task}` : null,
      model ? `Model: ${model}` : null,
      lane.effort ? `Effort: ${lane.effort}` : null,
    ].filter(Boolean).join("\n");
  }

  laneBadge(t, lane) {
    return div().flex_none().px(4).rounded(4).border(1).border_color(col(t, "line")).text_size(10).text_color(t.dim).child(lane.long ? "long" : "one-shot");
  }

  // Pheidias lanes without a parent (their job's own tab) missing from agents(): Herdr doesn't know their CLI, or
  // they have no pane. Top-level rows shaped like agents(), placed by their pane, else by the terminal's tab and
  // space labels. A lane Herdr knows keeps its icon and status; another works until its terminal ends.
  laneRows(all, listed) {
    const out = [];
    let sp = null, ps = null;
    for (const k of all) {
      if (k.state !== "live" || k.parent || listed.has(k.address)) continue;
      const lane = this.lane(k);
      if (!lane) continue;
      sp ??= spaces();
      ps ??= panes();
      const pane = ps.find((p) => p.terminal === k.address);
      const tabId = pane?.tab ?? k.labels?.["herdr.tab"] ?? null;
      const space = sp.find((s) => s.tabs.some((x) => x.id === tabId)) ?? sp.find((s) => s.id === k.labels?.["herdr.space"]);
      const tab = space?.tabs.find((x) => x.id === tabId);
      out.push({
        address: k.address, pane: pane?.pane ?? null, space: space?.id ?? "", space_name: space?.name ?? "", tab: tabId,
        tab_index: tab?.index ?? 0, tab_name: tab?.name ?? "", status: kindOf(k) ? kidStatus(k, new Map()) || "idle" : "working",
        app: k.report?.app ?? null, program: kindOf(k) ? k.program : this.cliProgram(all, lane.cli),
        title: k.title ?? "", pane_name: pane?.name ?? null, seq: 0, pinned: Boolean(k.labels?.["herdr.pinned"]), focused: Boolean(pane?.focused),
      });
    }
    return out;
  }

  // A CLI's own program entry: the app's program table, else a terminal that runs it, else the shipped icon.
  cliProgram(all, cli) {
    const c = CLI_PROG[cli];
    if (!c) return null;
    const hit = (p) => p?.icon && c.keys.includes(p.key);
    return (this.known ?? []).find(hit) ?? all.map((k) => k.program).find(hit)
      ?? { key: c.keys[0], name: c.name, icon: c.icon, tint: c.tint, tile: null, color: null, shell: false, agent: true };
  }

  // The fold chevron; folded, the count too, colored by the most urgent one.
  foldChip(t, key, subs) {
    const sts = subs.map((s) => this.stOf(s));
    const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
    const open = !this.folded.has(key);
    return div()
      .id(`fold-${key}`)
      .h(18)
      .px(3)
      .gap(3)
      .flex()
      .flex_none()
      .items_center()
      .rounded(4)
      .text_size(11)
      .text_color(open ? t.dim : top === "stale" ? col(t, "stale") : (t[top] ?? t.dim))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        open ? this.folded.add(key) : this.folded.delete(key);
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
      .when(!open, (el) => el.child(String(subs.length)));
  }

  // A virtual sub-agent: dashed connector, italic name, dim model; no click, details on hover.
  virtRow(t, s, compact) {
    const v = s.v;
    const pic = icon(s.prog, 14, t.foreground);
    const model = prettyModel(v.model) ?? prettyModel(s.parentModel);
    const name = v.name || "Sub-agent";
    const now = Date.now();
    const tip = [
      name,
      ...(v.tip ?? []).filter(Boolean),
      model ? `Model: ${model}` : null,
      v.start ? `Started ${hhmm(v.start)} · ${duration(now - v.start)}` : null,
      v.stale ? `Status: stale (no activity for ${duration(now - v.end)})` : "Status: running",
    ].filter(Boolean).join("\n");
    const own = s.lines.length - 1;
    return h_flex()
      .id(`vsub-${s.t.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .tooltip(tip)
      .children(s.lines.map((l, i) => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(col(t, "line")))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))
        .when(i === own, el => el.border_dashed())))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(h_flex().flex_1().min_w(0).gap(5).pr(6).items_center()
        // Geist (the UI font) ships without an italic face: the system font has one.
        .child(div().min_w(0).flex_shrink(1).truncate().font_family(".SystemUIFont").italic().text_color(col(t, "sub")).child(name))
        // The model stays short and gives way to the name: one line, cut at the end.
        // A one-shot CLI row keeps its model for the hover box: its name takes the whole width.
        .when(Boolean(model) && v.src !== "cli", el => el.child(div().flex_shrink(0).max_w(100).min_w(0).truncate().text_color(col(t, "model")).child(`· ${model}`))))
      .when(s.desc.length > 0, el => el.child(this.foldChip(t, s.t.address, s.desc)))
      .child(this.status(t, { status: v.stale ? "stale" : "working" }, compact));
  }

  subRow(t, s, shown, compact) {
    if (s.v) return this.virtRow(t, s, compact);
    const k = s.t;
    const st = this.stOf(s);
    const pic = icon(s.prog ?? k.program, 14, t.foreground);
    const on = k.address === shown;
    // A Pheidias lane: its name and how it runs (one-shot or long); model and the rest on hover.
    const lane = s.lane;
    const since = lane ? k.status_ms ?? k.created_ms : null;
    const where = [String(k.address).includes("/") ? String(k.address).split("/")[0] : null, since ? duration(Date.now() - since) : null].filter(Boolean).join(" · ");
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(col(t, "line")))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .when(!lane, el => el.child(div().flex_1().min_w(0).truncate().pr(6).text_color(col(t, "child")).child(k.name || k.template || k.program?.name || k.address)))
      .when(Boolean(lane), el => el.tooltip(this.laneTip(k.name || k.address, lane, this.modelOf(k.address) ?? prettyModel(lane.model)))
        .child(h_flex().flex_1().min_w(0).gap(5).pr(6).items_center()
          .child(div().min_w(0).flex_shrink(1).truncate().text_color(col(t, "child")).child(k.name || k.address))
          .child(this.laneBadge(t, lane))))
      // A terminal on another machine (`<machine>/<terminal>`) says which; a lane also how long since its last
      // status change (else its start), in the top-level rows' place: "vps · 4m", "vps", "4m".
      .when(Boolean(where), el => el.child(div().flex_none().mr(6).text_size(11).text_color(t.dim).child(where)))
      .when(s.desc.length > 0, el => el.child(div().mr(4).child(this.foldChip(t, k.address, s.desc))))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    // Stale (a sub-agent silent past STALE_MS): a still dot instead of the spinner.
    if (a.status === "stale") return div().size(7).mx(3).flex_none().rounded(4).bg(col(t, "stale"));
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    const all = terminals();
    // agents-plus: parentless Pheidias lanes Herdr doesn't list, among their space's agents.
    const lanes = this.laneRows(all, new Set(list.map((a) => a.address)));
    if (lanes.length) {
      const at = new Map(spaces().map((s, i) => [s.id, i]));
      const pos = (a) => at.get(a.space) ?? Infinity;
      list = [...list, ...lanes].map((a, i) => [a, i]).sort((x, y) => pos(x[0]) - pos(y[0]) || x[1] - y[1]).map(([a]) => a);
    }
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).filter((s) => !s.v).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (s0) => { const s = this.stOf(s0); return RANK[s === "done" || s === "stale" ? "idle" : s] ?? 0; };
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => kidRank(s)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, i, subs);
      if (this.folded.has(a.address)) return [r];
      // A folded row (real or virtual, at any depth) hides everything below it.
      return [r, ...subs.filter((s) => !s.path.some((p) => this.folded.has(p))).map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`<machine>/<terminal>`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      // A Pheidias lane (Herdr's agent or a lane row): its terminal's name and badge; its model only on hover.
      const term = all.find((k) => k.address === a.address);
      const lane = term ? this.lane(term) : null;
      const model = lane ? null : this.modelOf(a.address);
      const open = () => (a.pane ? run("pane.focus", { pane: a.pane }) : this.peek(a.address));
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(open)
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = lane && term.name ? term.name : full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(open)
        .when(Boolean(lane), el => el.tooltip(this.laneTip(name, lane, this.modelOf(a.address) ?? prettyModel(lane.model))))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : col(t, "main")).child(name))
          .when(full && Boolean(more) && !lane, el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`)))
          .when(Boolean(lane), el => el.child(this.laneBadge(t, lane))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(Boolean(model), el => el.child(div().flex_none().text_size(11).text_color(col(t, "model")).child(model)))
        .when(subs.length > 0, el => el.child(this.foldChip(t, a.address, subs)))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "agents-plus", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
