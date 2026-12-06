#!/usr/bin/env bash
# The committed helper binaries (helper.yml, job `verify`): both executables and SHA256SUMS in every mod's
# bin/, SHA256SUMS naming exactly those two, each copy matching it, the three copies identical, and (unless
# VERIFY_ATTESTATION=0, for tests) a build-provenance attestation for each executable. Anything missing fails.
# Usage: verify-bins.sh [repository root]
set -euo pipefail
root="${1:-.}"
mods="agents-plus files-plus changes-plus"
exes="herdrplus-probe-arm64.exe herdrplus-probe-x64.exe"
missing=0
for m in $mods; do
  for f in $exes SHA256SUMS; do
    if [ ! -f "$root/mods/$m/bin/$f" ]; then echo "MISSING: mods/$m/bin/$f"; missing=1; fi
  done
done
if [ "$missing" != 0 ]; then echo "verify: FAILED: committed binaries are missing"; exit 1; fi
for m in $mods; do
  d="$root/mods/$m/bin"
  listed=$(awk '{ sub(/^\*/, "", $2); print $2 }' "$d/SHA256SUMS" | sort | tr '\n' ' ')
  if [ "$listed" != "$exes " ]; then echo "verify: FAILED: mods/$m/bin/SHA256SUMS lists '$listed', not '$exes'"; exit 1; fi
  (cd "$d" && sha256sum -c SHA256SUMS)
  for f in $exes SHA256SUMS; do
    cmp "$d/$f" "$root/mods/agents-plus/bin/$f" || { echo "verify: FAILED: mods/$m/bin/$f differs from agents-plus's"; exit 1; }
  done
done
if [ "${VERIFY_ATTESTATION:-1}" != 0 ]; then
  for f in $exes; do gh attestation verify "$root/mods/agents-plus/bin/$f" --repo "${GITHUB_REPOSITORY:?}"; done
fi
echo "verify: OK"
