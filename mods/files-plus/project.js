// files-plus / changes-plus: the "Launch" / "Project" tabs over the Files and Changes panels.
// Kept byte-identical in mods/files-plus/ and mods/changes-plus/: a mod cannot import from another mod's folder.
// One detector (whichever copy's timer gets there first) finds, for the focused agent terminal, the git repo
// it works in, and publishes it with setShared("plus.projects"); the person's tab pick per terminal is
// setShared("plus.picks"). Both panels read the same two values, so they always show the same folder.
// Read-only towards ~/.claude and ~/.codex.
// macOS and Linux (and Windows with WSL, where local commands run in the distro): the detector runs. Native
// Windows has no sh or perl: it stays off there for this computer's terminals and the panels show the
// folder the terminal opened in.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { terminals, focused, panes, exec, hc, home, shared, setShared, window, settings } from "herdr";
import * as L from "./logic.js";

const PROJECTS = "plus.projects", PICKS = "plus.picks";
const TICK_MS = 2500, SESSION_MS = 10000, INFO_MS = 30000;
// A first read of a transcript looks at its end only (16 MB for the session, 2 MB per sub-agent); after
// that, only what was appended. Files whose size did not change are not opened.
const FIRST_BYTES = 16 * 1024 * 1024, FIRST_SUB_BYTES = 2 * 1024 * 1024;
const KEEP = 50; // newest candidate edits per read that get their git root looked up

const kindOf = (k) => {
  const id = `${k.program?.key ?? ""} ${k.agent ?? ""} ${k.report?.app ?? ""} ${k.app ?? ""}`.toLowerCase();
  if (/claude/.test(id)) return "claude";
  if (/codex/.test(id)) return "codex";
  return null;
};
const slugOf = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, "-");
const machineOf = (addr) => (String(addr).includes("/") ? String(addr).split("/")[0] : null);
// This computer: "macos", "linux", "wsl" or "windows" (see logic.js).
const localKind = () => L.hostKind(window()?.platform, settings()?.wsl);

// The terminal's Claude session: its foreground/own pid, else a child of its shell. "<pid>\t<json>".
const SESSION_SCRIPT = 'try(){ f="$HOME/.claude/sessions/$1.json"; [ -f "$f" ] || return 1; printf "%s\\t" "$1"; tr -d "\\n" < "$f"; echo; exit 0; }; for p in "$@"; do [ -n "$p" ] && try "$p"; done; for p in "$@"; do [ -n "$p" ] || continue; for c in $(ps -A -o pid= -o ppid= 2>/dev/null | awk -v p="$p" "\\$2 == p { print \\$1 }"); do try "$c"; done; done; exit 0';

// One Perl process reads every transcript from where the last read stopped, complete lines only.
// Args: <sub-agent folder or -> then <file> <offset> <cwd> triples (offset -1: never read); sub-agent
// transcripts not listed start at -1. Prints per file read "F\t<file>", "E\t<timestamp>\t<absolute path>"
// per edit, then "OFF\t<bytes read up to>". Claude: Edit/Write/MultiEdit/NotebookEdit tool_use blocks of
// assistant messages. Codex: apply_patch file headers in tool calls (relative ones against the thread's
// cwd) and patch_apply events' files.
const EXTRACT_PL = String.raw`
use strict; use JSON::PP; my $J = JSON::PP->new->allow_nonref; my $cwd;
sub abs_ { my $p = shift; $p =~ s/^\s+|\s+$//g; return undef if $p eq '' || $p =~ /[\t\n]/; return $p =~ m{^/} ? $p : (defined $cwd && $cwd ne '' ? "$cwd/$p" : undef); }
sub one {
  my ($f, $off, $cap) = @_; ($cwd) = $_[3]; my $size = -s $f; return unless defined $size;
  $off = $size > $cap ? $size - $cap : 0 if $off < 0; $off = 0 if $size < $off;
  print "F\t$f\n"; if ($size == $off) { print "OFF\t$off\n"; return; }
  open(my $h, '<:raw', $f) or do { print "OFF\t$off\n"; return; }; seek($h, $off, 0); my $n = 0;
  while (my $l = <$h>) {
    last unless $l =~ /\n$/; $n += length $l;
    if ($l =~ /"name":"(?:Edit|Write|MultiEdit|NotebookEdit)"/ && $l =~ /"type":"assistant"/) {
      my $j = eval { $J->decode($l) }; next unless ref $j eq 'HASH' && ($j->{type} // '') eq 'assistant';
      my $c = ref $j->{message} eq 'HASH' ? $j->{message}{content} : undef; next unless ref $c eq 'ARRAY';
      for my $b (@$c) {
        next unless ref $b eq 'HASH' && ($b->{type} // '') eq 'tool_use' && ($b->{name} // '') =~ /^(?:Edit|Write|MultiEdit|NotebookEdit)$/;
        my $p = ref $b->{input} eq 'HASH' ? ($b->{input}{file_path} // $b->{input}{notebook_path}) : undef;
        next unless defined $p && !ref $p; $p = abs_($p); print "E\t", ($j->{timestamp} // ''), "\t$p\n" if defined $p;
      }
    } elsif ($l =~ /"type":"(?:turn_context|session_meta)"/) {
      my $j = eval { $J->decode($l) }; my $c = ref $j eq 'HASH' && ref $j->{payload} eq 'HASH' ? $j->{payload}{cwd} : undef;
      $cwd = $c if defined $c && !ref $c && $c =~ m{^/};
    } elsif ($l =~ /\*\*\* (?:Add|Update|Delete) File: |\*\*\* Move to: |"patch_apply_/) {
      my $j = eval { $J->decode($l) }; next unless ref $j eq 'HASH' && ref $j->{payload} eq 'HASH';
      my $p = $j->{payload}; my $ts = $j->{timestamp} // ''; my $t = $p->{type} // '';
      if ($t =~ /^patch_apply_/ && ref $p->{changes} eq 'HASH') { for (keys %{$p->{changes}}) { my $a = abs_($_); print "E\t$ts\t$a\n" if defined $a; } }
      elsif ($t =~ /^(?:custom_tool_call|function_call|local_shell_call)$/) {
        my $x = $p->{input} // $p->{arguments} // ''; $x = $J->encode($x) if ref $x; $x =~ s/\\n/\n/g;
        while ($x =~ /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): ([^\n"\\]+)/mg) { my $a = abs_($1); print "E\t$ts\t$a\n" if defined $a; }
      }
    }
  }
  close $h; print "OFF\t", $off + $n, "\n";
}
my ($dir, @rest) = @ARGV; my %seen;
while (@rest >= 3) { my ($f, $o, $c) = splice(@rest, 0, 3); $seen{$f} = 1; one($f, $o, ${FIRST_BYTES}, $c); }
if ($dir ne '-') { for my $f (glob("\Q$dir\E/agent-*.jsonl")) { one($f, -1, ${FIRST_SUB_BYTES}, '') unless $seen{$f}; } }
`;

// Git root per folder ("<folder>\t<root>", empty root: none); a missing folder is walked up to one that exists.
const ROOT_SCRIPT = 'for d in "$@"; do case "$d" in "~"*) d="$HOME${d#\\~}";; esac; e="$d"; while [ ! -d "$e" ] && [ "$e" != / ] && [ -n "$e" ]; do e=$(dirname "$e"); done; r=$(git -C "$e" rev-parse --show-toplevel 2>/dev/null); printf "%s\\t%s\\n" "$1" "$r"; shift; done';

function store() {
  return globalThis[Symbol.for("herdr.plus.project.v1")] ??= { terms: new Map(), roots: new Map(), homes: new Map(), running: 0, at: 0 };
}

// The focused terminal's address (a terminal block reports it directly; a pane through panes()).
export function focusedTerminal() {
  const f = focused();
  if (!f) return null;
  if (f.terminal) return f.terminal;
  return f.pane ? panes().find((p) => p.pane === f.pane)?.terminal ?? null : null;
}

// What the panels show: `base` is the plain location ({cwd, on, ...}) of the focused pane.
export function view(base) {
  const addr = focusedTerminal();
  const info = addr ? shared(PROJECTS)?.[addr] : null;
  const pick = addr ? shared(PICKS)?.[addr] : null;
  const c = L.chosen(base.cwd, info?.project ?? null, pick);
  return { ...c, addr, open: base.cwd, project: info?.project ?? null };
}

function pickTab(addr, tab, project) {
  const picks = { ...(shared(PICKS) ?? {}) };
  if (tab === "project") delete picks[addr]; else picks[addr] = { tab, project };
  setShared(PICKS, picks);
}

const baseName = (p) => (p ?? "").split(/[\\/]/).filter(Boolean).pop() ?? p ?? "";

// The tab strip under a panel's header; nothing when there is one folder.
export function tabBar(id, v, t) {
  if (!v.two) return null;
  const tab = (key, label, folder) => {
    const on = v.tab === key;
    return h_flex().id(`${id}-tab-${key}`).h(24).min_w(0).px(10).gap(6).items_center().rounded(6).text_size(12)
      .when(on, (e) => e.bg(t.selected).text_color(t.foreground))
      .when(!on, (e) => e.text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { if (!on) pickTab(v.addr, key, v.project); cx.stop_propagation(); })
      .tooltip(folder)
      .child(div().flex_none().child(label))
      .child(div().min_w(0).truncate().text_color(t.dim).child(baseName(folder)));
  };
  return h_flex().h(34).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
    .child(tab("open", "Launch", v.open))
    .child(tab("project", "Project", v.project));
}

// Background work: one tick at a time across every copy of both mods.
export function startDetector(cx) {
  cx.spawn(async (cx) => {
    for (;;) {
      const s = store(), now = Date.now();
      if ((!s.running || now - s.running > 60000) && now - s.at >= TICK_MS - 100) {
        s.running = now;
        try { await tick(s); } catch {}
        s.at = Date.now();
        s.running = 0;
      }
      await cx.sleep(TICK_MS);
    }
  });
}

// With WSL, home() is the Windows one; the distro's comes from its shell, like another machine's.
async function homeOf(s, on) {
  if (!on && localKind() !== "wsl") return home();
  const k = on ?? "";
  if (!s.homes.has(k)) {
    const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on }).catch(() => null);
    if (r?.code !== 0 || !r.stdout) return null;
    s.homes.set(k, r.stdout.trim());
  }
  return s.homes.get(k);
}

async function roots(s, on, dirs) {
  const now = Date.now(), out = new Map(), want = [];
  for (const d of new Set(dirs)) {
    const c = s.roots.get(JSON.stringify([on, d]));
    // Found roots stay 10 minutes; "no repo" is asked again after 30 s (a fresh `git init`).
    if (c && now < c.until) out.set(d, c.root); else want.push(d);
  }
  for (let i = 0; i < want.length; i += 40) {
    const part = want.slice(i, i + 40);
    const r = await exec("sh", ["-c", ROOT_SCRIPT, "plus", ...part], { on }).catch(() => null);
    if (r?.code !== 0) continue;
    for (const line of r.stdout.split("\n")) {
      const [d, root] = line.split("\t");
      if (!d) continue;
      out.set(d, root || null);
      s.roots.set(JSON.stringify([on, d]), { root: root || null, until: now + (root ? 600000 : 30000) });
    }
  }
  return out;
}

function publish(addr, value) {
  const cur = shared(PROJECTS) ?? {};
  const old = cur[addr];
  if (value === null ? old === undefined : old && old.open === value.open && old.project === value.project) return;
  const next = { ...cur };
  if (value === null) delete next[addr]; else next[addr] = value;
  setShared(PROJECTS, next);
}

async function tick(s) {
  const live = new Map(terminals().filter((k) => k.state === "live").map((k) => [k.address, k]));
  // Closed terminals: their state, published project and pick go.
  for (const a of [...s.terms.keys()]) if (!live.has(a)) s.terms.delete(a);
  for (const key of [PROJECTS, PICKS]) {
    const cur = shared(key);
    if (cur && Object.keys(cur).some((a) => !live.has(a))) setShared(key, Object.fromEntries(Object.entries(cur).filter(([a]) => live.has(a))));
  }
  const addr = focusedTerminal(), k = addr ? live.get(addr) : null;
  if (!k) return;
  const kind = kindOf(k), on = machineOf(addr);
  if (!kind || (kind === "codex" && on) || (!on && localKind() === "windows")) { publish(addr, null); return; }
  let term = s.terms.get(addr);
  if (!term || term.kind !== kind) { term = { kind, files: new Map(), best: null, infoAt: 0, sessionAt: 0 }; s.terms.set(addr, term); }
  const now = Date.now();
  const H = await homeOf(s, on);
  if (!H) return;
  if (now - term.infoAt >= INFO_MS) {
    const d = JSON.parse((await hc(["get", addr])).stdout);
    term.infoAt = now;
    term.pid = d.pid ?? null; term.fg = d.foreground?.pid ?? null; term.created = d.created_ms ?? 0;
    term.start = d.cwd ?? null; term.title = d.title ?? "";
    const argv = d.foreground?.argv ?? d.argv ?? [];
    const sig = JSON.stringify(argv);
    if (sig !== term.argvSig) {
      term.argvSig = sig;
      term.addDirs = L.addDirs(argv, d.foreground?.cwd ?? d.cwd, H);
      term.addRoots = null;
    }
  }
  let files = [], sub = "-";
  const bgDirs = [term.start, k.cwd];
  if (kind === "claude") {
    if (!term.sid || now - term.sessionAt >= SESSION_MS) {
      term.sessionAt = now;
      const r = await exec("sh", ["-c", SESSION_SCRIPT, "plus", String(term.fg ?? ""), String(term.pid ?? "")], { on }).catch(() => null);
      const line = (r?.stdout ?? "").split("\n").find((x) => x.includes("\t"));
      let ses = null;
      try { ses = line ? JSON.parse(line.slice(line.indexOf("\t") + 1)) : null; } catch {}
      if (ses?.sessionId && ses.cwd) {
        if (ses.sessionId !== term.sid) { term.files = new Map(); }
        term.sid = ses.sessionId; term.scwd = ses.cwd;
      } else { term.sid = null; }
    }
    if (term.sid) {
      const dir = `${H}/.claude/projects/${slugOf(term.scwd)}`;
      files = [`${dir}/${term.sid}.jsonl`];
      sub = `${dir}/${term.sid}/subagents`;
      bgDirs.push(term.scwd);
    }
  } else {
    files = await codexRollouts(s, term, k, live, H);
  }
  const bg = L.background(bgDirs, H);
  const edits = [];
  if (files.length || sub !== "-") {
    for (const f of files) if (!term.files.has(f)) term.files.set(f, { off: -1, cwd: term.cwds?.get(f) ?? "" });
    const args = ["-e", EXTRACT_PL, sub];
    for (const [f, st] of term.files) args.push(f, String(st.off), st.cwd || term.cwds?.get(f) || "");
    const r = await exec("perl", args, { on, timeout: 60000 }).catch(() => null);
    if (r?.code === 0) {
      let cur = null;
      for (const line of r.stdout.split("\n")) {
        const [tag, a, b] = line.split("\t");
        if (tag === "F") { cur = a; if (!term.files.has(cur)) term.files.set(cur, { off: -1, cwd: "" }); }
        else if (tag === "E" && b) edits.push({ ts: a, path: b });
        else if (tag === "OFF" && cur) term.files.get(cur).off = Number(a) || 0;
      }
    }
  }
  const cands = L.candidates(edits, bg).sort((x, y) => (x.ts < y.ts ? -1 : x.ts > y.ts ? 1 : 0)).slice(-KEEP);
  const dirOf = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
  if (term.addDirs?.length && !term.addRoots) {
    const m = await roots(s, on, term.addDirs);
    term.addRoots = term.addDirs.map((d) => m.get(d)).filter(Boolean);
  }
  if (cands.length) {
    const m = await roots(s, on, cands.map((e) => dirOf(e.path)));
    term.best = L.advance(term.best, cands.map((e) => ({ ...e, root: m.get(dirOf(e.path)) ?? null })), bg);
  }
  publish(addr, { open: k.cwd ?? term.start, project: L.project(term.best, term.addRoots ?? [], bg, k.cwd ?? term.start) });
}

// Linux (and WSL): open files through /proc instead of lsof.
const FDS_SCRIPT = 'for p in "$@"; do for l in /proc/"$p"/fd/*; do readlink "$l"; done; done 2>/dev/null; exit 0';
// Linux without the sqlite3 program: Python's sqlite3 module, read-only.
const SQLITE_PY = 'import sqlite3,json,sys\nc=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True); c.row_factory=sqlite3.Row\nprint(json.dumps([dict(r) for r in c.execute(sys.argv[2])]))';

// Codex (this computer only): the terminal's thread and its spawned threads' rollouts, the way agents-plus
// maps them (the shared app-server holds every live rollout open, so: the thread named like the terminal's
// title, else the newest root thread in its folder when it is the only codex terminal there).
async function codexRollouts(s, term, k, live, H) {
  // Anything but Linux/WSL keeps the macOS tools (ps -axo, lsof).
  const mac = localKind() !== "linux" && localKind() !== "wsl";
  const ps = await exec("ps", [mac ? "-axo" : "-eo", "pid=,args="]).catch(() => null);
  const pids = L.codexPids(ps?.stdout);
  if (!pids.length) return [];
  const lo = mac ? await exec("lsof", ["-a", "-p", pids.join(","), "-Fn"]).catch(() => null)
    : await exec("sh", ["-c", FDS_SCRIPT, "plus", ...pids]).catch(() => null);
  const open = L.rolloutIds(lo?.stdout, mac);
  if (!open.size) return [];
  const ids = [...open].map((i) => `'${i}'`).join(",");
  const q = `with recursive tr(id) as (select id from threads where id in (${ids}) union select e.child_thread_id from thread_spawn_edges e join tr on e.parent_thread_id = tr.id)
    select t.id, t.name, t.cwd, t.created_at_ms as created, t.rollout_path as path, e.parent_thread_id as parent from threads t join tr on t.id = tr.id left join thread_spawn_edges e on e.child_thread_id = t.id`;
  const db = `${mac ? home() : H}/.codex/state_5.sqlite`;
  let r = await exec("sqlite3", ["-readonly", "-json", db, q]).catch(() => null);
  if (!mac && r?.code !== 0) r = await exec("python3", ["-c", SQLITE_PY, db, q]).catch(() => null);
  let rows = [];
  try { rows = JSON.parse(r?.stdout || "[]"); } catch { return []; }
  const tops = rows.filter((x) => !x.parent && open.has(x.id));
  const head = String(k.title ?? term.title ?? "").split(" | ")[0].trim();
  let root = head ? tops.find((x) => x.name && x.name.trim() === head) : null;
  if (!root) {
    const cwd = k.cwd;
    const same = [...live.values()].filter((o) => kindOf(o) === "codex" && !machineOf(o.address) && o.cwd === cwd);
    if (same.length === 1) root = tops.filter((x) => x.cwd === cwd && (x.created ?? 0) >= (term.created ?? 0) - 5000).sort((a, b) => (b.created ?? 0) - (a.created ?? 0))[0];
  }
  if (!root) return [];
  const byParent = new Map();
  for (const x of rows) if (x.parent) { if (!byParent.has(x.parent)) byParent.set(x.parent, []); byParent.get(x.parent).push(x); }
  const out = [], cwds = new Map(), stack = [root];
  while (stack.length) {
    const x = stack.pop();
    if (x.path) { out.push(x.path); cwds.set(x.path, x.cwd ?? ""); }
    stack.push(...(byParent.get(x.id) ?? []));
  }
  term.cwds = cwds;
  return out;
}
