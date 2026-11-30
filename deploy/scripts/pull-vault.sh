#!/usr/bin/env bash
# A copy of production's vault on this Mac (KBC-198, ADR 0042): the server holds the original,
# so this only ever reads from it. For local work (staging, kb's terminal reviews); nothing
# here goes back. Run on the Mac:
#   deploy/scripts/pull-vault.sh --host nova-alexandria --dry-run
#   deploy/scripts/pull-vault.sh --host nova-alexandria [--vault <dir>] [--delete]
# --delete also removes here what is no longer on the server (never this Mac's own _* files).
# The VM's files are the app's (uid 10001) and some are its only: read there with sudo.
set -euo pipefail

VAULT="${KB_VAULT:-$HOME/dev/personal/hermetismo}"
HOST="${KB_CHAT_HOST:-}"
REMOTE_ROOT="${KB_CHAT_REMOTE_ROOT:-/srv/kb-chat}"
DRY_RUN=0
DELETE=0

die() { echo "pull-vault: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --vault) VAULT="${2:-}"; shift 2 ;;
    --delete) DELETE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h | --help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done
[ -n "$HOST" ] || die "--host user@host is required (or KB_CHAT_HOST)"
VAULT="${VAULT%/}"
mkdir -p "$VAULT"

RSYNC=(rsync -a --human-readable --itemize-changes --partial --rsync-path="sudo rsync")
# Never the server's marker nor anything of this Mac's own (_models, the transcriber's lock).
RSYNC+=(--exclude='/.*' --exclude='/_models/')
# --delete never touches this Mac's own top-level _* folders (protected, still received).
[ "$DELETE" -eq 1 ] && RSYNC+=(--delete --filter='P /_*/')
[ "$DRY_RUN" -eq 1 ] && RSYNC+=(--dry-run)
"${RSYNC[@]}" "$HOST:$REMOTE_ROOT/vault/" "$VAULT/"
if [ "$DRY_RUN" -eq 1 ]; then echo "pull-vault: dry run, nothing copied"; fi
echo "pull-vault: $HOST:$REMOTE_ROOT/vault -> $VAULT"
echo "pull-vault: the index here is this Mac's own: kb index --embed=false && qmd embed, when needed"
