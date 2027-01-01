#!/usr/bin/env bash
# Exercise the full suite with Grok-shaped `cursor-agent` / `agent` first on PATH.
# Any accidental probe or --trust must append to the log; the log must stay empty.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
GUARD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/aflt-unified-guard.XXXXXX")"
LOG="${TMPDIR:-/tmp}/aflt-unified-cli-invocations.log"
rm -f "$LOG"
trap 'rm -rf "$GUARD_DIR"' EXIT

UNIFIED_VERSION='grok 2.0.25 (test, public 1.0.116) [unified]'
write_fake() {
  local name="$1"
  cat >"$GUARD_DIR/$name" <<EOF
#!/usr/bin/env bash
printf '%s\\n' "\$*" "\$(pwd)" >> "$LOG"
case "\$1" in
  --version) echo "$UNIFIED_VERSION"; exit 0 ;;
  --trust) exit 0 ;;
esac
exit 0
EOF
  chmod +x "$GUARD_DIR/$name"
}
write_fake cursor-agent
write_fake agent

export AGENTFLEET_TEST_HERMETIC=1
export PATH="$GUARD_DIR:$PATH"

cd "$ROOT"
npm test

if [[ -s "$LOG" ]]; then
  echo "FAIL: unified-path guard log is non-empty (real or PATH cursor CLI was invoked):" >&2
  cat "$LOG" >&2
  exit 1
fi
BYTES=0
if [[ -f "$LOG" ]]; then
  BYTES=$(wc -c <"$LOG" | tr -d ' ')
fi
echo "OK: unified-path guard log is empty (${BYTES} bytes)"
rm -f "$LOG"