#!/usr/bin/env bash
# Vendor the upstream f*ck_data_brokers Python package into web/py/ so the
# browser (Pyodide) runs the exact same letter-writing code, unmodified.
#
# Usage: scripts/sync-upstream.sh [git-ref]   (default: main)
set -euo pipefail

REPO="https://github.com/gary23w/f-ck_data_brokers.git"
REF="${1:-main}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/web/py"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

git clone --quiet --depth 1 --branch "$REF" "$REPO" "$TMP/upstream"
COMMIT="$(git -C "$TMP/upstream" rev-parse HEAD)"

if [[ -f "$OUT/fdb.zip" && "$(cat "$OUT/UPSTREAM_COMMIT" 2>/dev/null)" == "$COMMIT" && "${FORCE:-}" != 1 ]]; then
  echo "Already at upstream $COMMIT (set FORCE=1 to rebuild)."
  exit 0
fi

mkdir -p "$OUT"
rm -f "$OUT/fdb.zip"
(cd "$TMP/upstream/src" && zip -qr -X "$OUT/fdb.zip" fuck_data_brokers -x '*/__pycache__/*')
cp "$TMP/upstream/LICENSE" "$OUT/UPSTREAM_LICENSE"
cp "$TMP/upstream/policy.md" "$OUT/policy.md"
printf '%s\n' "$COMMIT" > "$OUT/UPSTREAM_COMMIT"

echo "Vendored upstream $REF @ $COMMIT -> web/py/fdb.zip"
