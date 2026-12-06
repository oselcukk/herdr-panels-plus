// Prints a sh script that runs files-plus's and project.js's Linux shell lines for real on a Linux machine:
//   node tests/files-plus/linux-smoke.mjs | ssh <host> sh -s
// It works in its own mktemp folder under /tmp, removes only that folder and the one item it put in the
// Trash, starts nothing in the background and changes nothing else.
import { readFileSync } from "node:fs";
import * as F from "../../mods/files-plus/fsops.js";

const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
// project.js imports "herdr", so its single-quoted script constants are read from the source text.
const src = readFileSync(new URL("../../mods/files-plus/project.js", import.meta.url), "utf8");
const constant = (name) => new Function(`return ${new RegExp(`const ${name} = ('(?:[^'\\\\]|\\\\.)*');`).exec(src)[1]}`)();

const NAMES = ["a'b", "semi;colon", "$(touch PWNED)", "back`touch PWNED`tick", "sp ace", "dq\"x", "*?[x]", "-dash", "ünï €"];

process.stdout.write(`set -u
# Linux only: elsewhere gio/trash would put the test file in that system's own Trash.
[ "$(uname -s)" = Linux ] || { echo "linux-smoke: Linux only" >&2; exit 2; }
PROBE=${q(F.PROBE_SH)}
EXISTS=${q(F.EXISTS_SH)}
CREATE=${q(F.CREATE_FILE_SH)}
RENAME=${q(F.RENAME_SH)}
TRASH=${q(F.LINUX_TRASH_SH)}
ROOTS=${q(constant("ROOT_SCRIPT"))}
FDS=${q(constant("FDS_SCRIPT"))}
SESSION=${q(constant("SESSION_SCRIPT"))}
echo "== $(uname -sr)"
echo "tools: $(sh -c "$PROBE" files-plus ${F.TOOLS.join(" ")} | tr '\\n' ' ')"
for t in perl git sqlite3 python3 lsof; do printf '%s: %s\\n' "$t" "$(command -v "$t" || echo missing)"; done
perl -MJSON::PP -e 'print "perl JSON::PP: ok\\n"' 2>/dev/null || echo "perl JSON::PP: missing"
d=$(mktemp -d /tmp/herdr-plus-smoke.XXXXXX) || exit 1
cd "$d" || exit 1
echo "== file ops in $d"
ok=0; bad=0
check() { if [ "$1" = "$2" ] || { [ "$2" = nz ] && [ "$1" != 0 ]; }; then ok=$((ok+1)); else bad=$((bad+1)); echo "FAIL $3 (exit $1, want $2)"; fi; }
for n in ${NAMES.map(q).join(" ")}; do
  p="$d/$n"
  sh -c "$EXISTS" files-plus "$p"; check $? 1 "absent: $n"
  sh -c "$CREATE" files-plus "$p"; check $? 0 "create: $n"
  sh -c "$EXISTS" files-plus "$p"; check $? 0 "exists: $n"
  printf keep > "$p"; sh -c "$CREATE" files-plus "$p" 2>/dev/null; check $? nz "no clobber: $n"
  [ "$(cat "$p")" = keep ]; check $? 0 "content kept: $n"
  sh -c "$RENAME" files-plus "$p" "$p.renamed"; check $? 0 "rename: $n"
  [ ! -e "$p" ] && [ -e "$p.renamed" ]; check $? 0 "renamed: $n"
  mkdir "$d/dir $n"; check $? 0 "mkdir: $n"
done
printf 1 > x1; printf 2 > x2
sh -c "$RENAME" files-plus "$d/x1" "$d/x2" 2>/dev/null; check $? 1 "rename onto an existing name refused"
[ "$(cat x1)$(cat x2)" = 12 ]; check $? 0 "both kept"
[ ! -e PWNED ] && [ ! -e "$HOME/PWNED" ]; check $? 0 "no code ran"
echo "== trash"
t="$d/trash me \\$(touch PWNED) a'b"; : > "$t"; tn=\${t##*/}
if sh -c "$PROBE" files-plus gio trash-put | grep -q .; then
  sh -c "$TRASH" files-plus "$t"; check $? 0 "trash"
  [ ! -e "$t" ]; check $? 0 "gone from its folder"
  found=; for b in "$HOME/.local/share/Trash" "/tmp/.Trash-$(id -u)"; do
    if [ -e "$b/files/$tn" ]; then found=$b; echo "in the Trash: $b/files/$tn"; cat "$b/info/$tn.trashinfo"; rm -f "$b/files/$tn" "$b/info/$tn.trashinfo"; fi
  done
  [ -n "$found" ]; check $? 0 "found in a Trash (then removed: only this smoke file)"
else
  sh -c "$TRASH" files-plus "$t" 2>&1; check $? 1 "no trash tool: refuses"
  [ -e "$t" ]; check $? 0 "no trash tool: the file stays"
fi
echo "== project.js scripts"
git init -q "$d/repo" && mkdir -p "$d/repo/sub"
out=$(sh -c "$ROOTS" plus "$d/repo/sub" "$d/repo/missing/deeper" "$d")
printf '%s\\n' "$out"
[ "$(printf '%s\\n' "$out" | cut -f2 | head -2 | sort -u)" = "$(cd "$d/repo" && pwd -P)" ]; check $? 0 "git roots (a missing folder walks up)"
sleep 30 < "$d/x2" & sp=$!
fd=$(sh -c "$FDS" plus "$sp"); kill "$sp" 2>/dev/null; wait "$sp" 2>/dev/null
printf '%s\\n' "$fd" | grep -qx "$d/x2"; check $? 0 "open files through /proc"
sh -c "$SESSION" plus "$$" >/dev/null; check $? 0 "claude session lookup runs (ps -A -o pid= -o ppid=)"
ps -eo pid=,args= | head -1 | grep -q .; check $? 0 "ps -eo pid=,args="
cd / && rm -rf "$d"
echo "== $ok passed, $bad failed"
[ "$bad" -eq 0 ]
`);
