#!/usr/bin/env bash
# kb's AI keys from this Mac's Keychain to the server's .env (KBC-198, ADR 0042), for the
# `vault-worker` service only (KB_WORKER_<NAME>). Values travel on ssh's standard input, never
# in an argument, a file here or the output. Run on the Mac:
#   deploy/scripts/push-kb-keys.sh --host nova-alexandria
# Then restart the worker on the VM (deploy.sh or `docker compose ... up -d vault-worker`).
set -euo pipefail

HOST="${KB_CHAT_HOST:-}"
REMOTE_ROOT="${KB_CHAT_REMOTE_ROOT:-/srv/kb-chat}"
SERVICE="nova-alexandria-transcriber-kb"
NAMES=(OPENROUTER_API_KEY FIRECRAWL_API_KEY JINA_API_KEY)

die() { echo "push-kb-keys: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    -h | --help) sed -n '2,7p' "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done
[ -n "$HOST" ] || die "--host user@host is required (or KB_CHAT_HOST)"
command -v security >/dev/null || die "the Keychain (security) is on macOS only"

lines=""
sent=()
for name in "${NAMES[@]}"; do
  value="$(security find-generic-password -s "$SERVICE" -a "$name" -w 2>/dev/null || true)"
  [ -n "$value" ] || continue
  # Single quotes: compose reads the value as it is (a `$` is never expanded).
  case "$value" in *"'"* | *$'\n'*) die "$name in the Keychain has a quote or a line break; fix it there first" ;; esac
  lines+="KB_WORKER_${name}='${value}'"$'\n'
  sent+=("$name")
done
[ "${#sent[@]}" -gt 0 ] || die "no kb key in this Mac's Keychain ($SERVICE): transcriber keys set"
# shellcheck disable=SC2016 # expanded on the VM, not here
# On the VM: each name's old line goes, the new one is appended; .env stays root's, 0600.
remote='set -eu; f='"$REMOTE_ROOT"'/deploy/.env; umask 077
while IFS= read -r line; do
  [ -n "$line" ] || continue
  name="${line%%=*}"
  case "$name" in KB_WORKER_*) ;; *) exit 3 ;; esac
  { grep -v "^$name=" "$f" || [ $? -eq 1 ]; } >"$f.next"
  printf "%s\n" "$line" >>"$f.next"
  chmod 0600 "$f.next"
  mv -f "$f.next" "$f"
done'
printf '%s' "$lines" | ssh "$HOST" sudo bash -c "$(printf '%q' "$remote")"
echo "push-kb-keys: ${sent[*]} in $HOST:$REMOTE_ROOT/deploy/.env (KB_WORKER_*); values not shown"
