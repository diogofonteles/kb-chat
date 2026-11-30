#!/usr/bin/env bash
# Sends the kb vault and its QMD index from the owner's Mac to the VM over SSH (ADR 0010).
# The vault never goes through GitHub. Run on the Mac, after `kb ingest`/`qmd embed`:
#   deploy/scripts/sync-vault.sh --host ubuntu@kb.example.com --dry-run   # see what changes
#   deploy/scripts/sync-vault.sh --host ubuntu@kb.example.com             # send it
# Options:
#   --vault <dir>      vault root with kb.toml (default ~/dev/personal/hermetismo)
#   --index <file>     QMD index (default ~/.cache/qmd/index.sqlite)
#   --with-models      also send the QMD models (~2 GB; otherwise the VM downloads them once);
#                      needs passwordless sudo on the VM (they are written as the API user)
#   --max-delete <n>   refuse when rsync would delete more than n vault files (default 200)
#   --hot              swap the index without restarting the API (install-index.sh --hot);
#                      what the transcriber runs by itself after a publication (KBC-100).
#                      Refused, with nothing sent, when the VM's install-index.sh has none
#   --dry-run          list the changes, send nothing
#   --final            the last sync ever (KBC-198, ADR 0042): maps go as they are (no check,
#                      the server keeps them from now on), kb's work folders (_extract,
#                      _convert, _duplicates, _tools) go too, and then the VM is made the
#                      vault's original (server-owns-vault.sh): no sync is accepted after it.
#                      It holds this vault's publication lock throughout (nothing published
#                      here is left behind), refuses while a map is being written, and at the
#                      end this Mac's transcriber profiles that synced to that host stop
#                      publishing and syncing (their sync_host and vault_path go).
# Refused, with nothing sent, once the VM holds the original (vault/.server-owns-vault).
# The collection map (ADR 0039, KBC-141 FR-3): every topic (and sub-topic) with a map/ folder runs
# `kb-map check` first; when it fails, the paths kb-map owns in that topic (`kb-map paths`) are
# held back, so production keeps its previous map, and the rest of the vault is sent. Before the
# check, a real run takes deleted sources out of the map (`kb-map update --prune`, no model call,
# KBC-142 BR-4), so a deletion leaves every dossier in the same sync; --dry-run only checks.
# The whole sync holds those maps' locks (`kb-map hold`), so nothing writes a map while it is
# checked and sent; a map whose lock stays taken (a backfill) is held back this round.
# KB_MAP overrides the kb-map command (default: uv run --project tools/kb-map kb-map).
# Safeguards: the source must be a kb vault with at least one topic; deletions on the VM are
# capped; the vault is written under the VM's deploy lock (deploy.sh's), so never during a
# deploy; the index is copied as a consistent SQLite snapshot and swapped in atomically by
# install-index.sh on the VM, which restarts the API (or, with --hot, only its qmd mcp).
set -euo pipefail

VAULT="${KB_VAULT:-$HOME/dev/personal/hermetismo}"
INDEX="$HOME/.cache/qmd/index.sqlite"
MODELS="$HOME/.cache/qmd/models"
QMD_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/qmd/index.yml"
HOST="${KB_CHAT_HOST:-}"
REMOTE_ROOT="${KB_CHAT_REMOTE_ROOT:-/srv/kb-chat}"
MAX_DELETE=200
DRY_RUN=0
WITH_MODELS=0
HOT=0
FINAL=0
# How long the VM's side waits for a deploy to let go of its lock (KBC-100 BR-7, AC-14).
LOCK_WAIT_S="${KB_CHAT_LOCK_WAIT_S:-600}"

die() { echo "sync-vault: $*" >&2; exit 1; }

ORIG_ARGS=("$@")
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --vault) VAULT="${2:-}"; shift 2 ;;
    --index) INDEX="${2:-}"; shift 2 ;;
    --max-delete) MAX_DELETE="${2:-}"; shift 2 ;;
    --with-models) WITH_MODELS=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --hot) HOT=1; shift ;;
    --final) FINAL=1; shift ;;
    -h | --help) sed -n '2,32p' "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done

[ -n "$HOST" ] || die "--host user@host is required (or KB_CHAT_HOST)"
[[ "$MAX_DELETE" =~ ^[0-9]+$ ]] || die "--max-delete must be a number"
VAULT="${VAULT%/}"
[ -f "$VAULT/kb.toml" ] || die "$VAULT is not a kb vault (no kb.toml)"
topics="$(find "$VAULT" -mindepth 2 -maxdepth 2 -name topic.yaml -not -path '*/_*' | wc -l | tr -d ' ')"
[ "$topics" -gt 0 ] || die "$VAULT has no topic (no */topic.yaml); refusing to sync an empty vault"

# KBC-198 (ADR 0042): once the server holds the original, a sync would overwrite what it wrote.
# Asked before anything else, and asked again by each run (the hold below re-runs this script).
owns=0
# shellcheck disable=SC2029 # the path is meant to expand here, on the Mac
ssh "$HOST" test -e "$REMOTE_ROOT/vault/.server-owns-vault" || owns=$?
case "$owns" in
  0) die "the server holds the vault's original since the migration (KBC-198): nothing is synced from this Mac any more. To work on a copy here: deploy/scripts/pull-vault.sh --host $HOST" ;;
  1) ;;
  *) die "could not ask the VM whether it holds the vault's original (ssh exit $owns); nothing was sent" ;;
esac

# --final (KBC-198): the whole run holds the transcriber's publication lock, so nothing is
# published into this vault after it was sent; a publication under way makes it refuse.
if [ "$FINAL" -eq 1 ] && [ -z "${KB_CHAT_PUBLISH_HELD:-}" ]; then
  KB_CHAT_PUBLISH_HELD=1 exec python3 - "$VAULT/.kb-chat-publish.lock" "$0" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"} <<'PY'
import fcntl, os, sys
lock = open(sys.argv[1], "a+")
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit("sync-vault: --final: a publication is under way in this vault (its lock is taken); nothing was sent. Run it again when it ends")
os.set_inheritable(lock.fileno(), True)
os.execvp("bash", ["bash", *sys.argv[2:]])
PY
fi

# The collection map (KBC-141 FR-3): kb-map runs from this checkout unless KB_MAP says.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ -n "${KB_MAP:-}" ]; then
  KB_MAP_CMD=("$KB_MAP")
else
  KB_MAP_CMD=(uv run --quiet --project "$REPO_ROOT/tools/kb-map" kb-map)
fi
# Collections and sub-collections with a map (`udv/palavra-do-mestre`, two levels as the API
# reads them).
MAP_TOPICS=()
while IFS= read -r topic_yaml; do
  topic_dir="$(dirname "$topic_yaml")"
  [ -d "$topic_dir/map" ] && MAP_TOPICS+=("${topic_dir#"$VAULT"/}")
done < <(find "$VAULT" -mindepth 2 -maxdepth 3 -name topic.yaml \
  -not -path "$VAULT/_*" -not -path "$VAULT/.*" -not -path '*/raw/*' | LC_ALL=C sort)
# The whole sync runs holding those maps' locks (KBC-142), the ones the update and the backfill
# take: a map is pruned, checked and sent while nothing writes it, never a new tree with old
# dossiers. A map whose lock stays taken past MAP_LOCK_WAIT_S (a backfill's long step) is held
# back this round, and the rest is sent.
MAP_LOCK_WAIT_S="${KB_CHAT_MAP_LOCK_WAIT_S:-120}"
if [ "${#MAP_TOPICS[@]}" -gt 0 ] && [ -z "${KB_MAP_SYNC_BUSY:-}" ]; then
  busy_file="$(mktemp)"
  KB_MAP_SYNC_BUSY="$busy_file" exec "${KB_MAP_CMD[@]}" --vault "$VAULT" hold \
    --wait "$MAP_LOCK_WAIT_S" --busy-out "$busy_file" "${MAP_TOPICS[@]}" -- \
    "$0" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}
fi
MAP_BUSY=""
if [ -n "${KB_MAP_SYNC_BUSY:-}" ]; then
  MAP_BUSY="$(cat "$KB_MAP_SYNC_BUSY" 2>/dev/null || true)"
  rm -f "$KB_MAP_SYNC_BUSY"
fi
if [ "$FINAL" -eq 1 ] && [ -n "$MAP_BUSY" ]; then
  die "--final: a map is being written ($(tr '\n' ' ' <<<"$MAP_BUSY")); nothing was sent. Run it again when it ends"
fi
[ -f "$INDEX" ] || die "no QMD index at $INDEX (run qmd update && qmd embed)"
command -v sqlite3 >/dev/null || die "sqlite3 is required for a consistent index snapshot"

# QMD's collection config with the Mac paths moved to the container's /vault. Checked
# before anything is sent: every collection must live inside the vault being sent.
[ -f "$QMD_CONFIG" ] || die "no QMD config at $QMD_CONFIG"
server_config_dir="$(mktemp -d)"
trap 'rm -rf "$server_config_dir"' EXIT
outside="$(awk -v prefix="$VAULT/" '/^ +path: / && index($2, prefix) != 1 { print $2 }' "$QMD_CONFIG")"
[ -z "$outside" ] || die "collections outside $VAULT cannot be served: $outside"
# Literal prefix swap (no regex: the vault path may contain . or #).
awk -v prefix="$VAULT/" '
  /^ +path: / && index($2, prefix) == 1 {
    indent = substr($0, 1, index($0, "path:") - 1)
    print indent "path: /vault/" substr($2, length(prefix) + 1)
    next
  }
  { print }
' "$QMD_CONFIG" >"$server_config_dir/index.yml"

# --hot only to a VM whose install-index.sh swaps hot: an older one (a release before KBC-100)
# ignores --hot and restarts production's API. Asked by reading the script, never running it,
# before anything is sent (review 3).
if [ "$HOT" -eq 1 ]; then
  probe=0
  # shellcheck disable=SC2029 # the path is meant to expand here, on the Mac
  ssh "$HOST" grep -qx KB_CHAT_INSTALL_INDEX_HOT=1 "$REMOTE_ROOT/deploy/scripts/install-index.sh" || probe=$?
  case "$probe" in
    0) ;;
    1) die "the VM's install-index.sh has no hot swap (the release with KBC-100 is not in production yet); nothing was sent and the API was not touched. Deploy that release first, or sync by hand without --hot" ;;
    *) die "could not ask the VM whether install-index.sh swaps hot (exit $probe); nothing was sent" ;;
  esac
fi

# The collection map: a topic whose `kb-map check` fails keeps production's map (KBC-141 FR-3).
MAP_EXCLUDES=()
hold_back() {
  local owned path
  owned="$("${KB_MAP_CMD[@]}" --vault "$VAULT" paths "$1" </dev/null)" ||
    die "could not list the paths kb-map owns in $1; nothing was sent"
  while IFS= read -r path; do
    [ -n "$path" ] && MAP_EXCLUDES+=("--exclude=/$1/$path")
  done <<<"$owned"
}
for topic in ${MAP_TOPICS[@]+"${MAP_TOPICS[@]}"}; do
  if [ "$FINAL" -eq 1 ]; then
    # The server keeps this map from now on, with its own rounds: it goes as it is.
    echo "sync-vault: --final: the map of $topic goes as it is"
    continue
  fi
  if grep -qxF "$topic" <<<"$MAP_BUSY"; then
    echo "sync-vault: the map of $topic is being written (its lock is taken); production keeps the previous one this round" >&2
    hold_back "$topic"
    continue
  fi
  if [ "$DRY_RUN" -eq 0 ]; then
    if ! prune="$("${KB_MAP_CMD[@]}" --vault "$VAULT" update "$topic" --prune </dev/null 2>&1)"; then
      echo "sync-vault: kb-map update --prune failed for $topic (the check decides what is sent):" >&2
      tail -n 5 <<<"$prune" | sed 's/^/  /' >&2
    fi
  fi
  if check="$("${KB_MAP_CMD[@]}" --vault "$VAULT" check "$topic" </dev/null 2>&1)"; then
    echo "sync-vault: kb-map check $topic: ok"
    continue
  fi
  echo "sync-vault: kb-map check failed for $topic; its map is not sent and production keeps the previous one:" >&2
  tail -n 20 <<<"$check" | sed 's/^/  /' >&2
  hold_back "$topic"
done

RSYNC=(rsync -az --human-readable --itemize-changes --partial)
# The VM's rsync runs holding the deploy lock: a deploy and a sync never run together.
LOCKED=(--rsync-path="flock -w $LOCK_WAIT_S $REMOTE_ROOT/deploy/.lock rsync")
# The model cache belongs to the API user (APP_UID: apps/api/Dockerfile, cloud-init), not to the
# SSH user: the remote rsync runs as that user (setpriv: the uid has no passwd entry), so the
# files get its owner (macOS rsync has no --chown). Needs passwordless sudo for the --host user.
APP_UID=10001
MODELS_OWNER=(--rsync-path="sudo setpriv --reuid=$APP_UID --regid=$APP_UID --clear-groups rsync")
VAULT_FILTERS=(--exclude='/_*/' --exclude='/.*' --exclude='/*.sh' --exclude='.DS_Store')
if [ "$FINAL" -eq 1 ]; then
  # kb's work folders go once, for the server's own reconversions; Whisper's models stay here.
  VAULT_FILTERS=(--exclude='/_models/' --exclude='/.*' --exclude='/*.sh' --exclude='.DS_Store')
fi
# Excluded paths are neither sent nor deleted on the VM (no --delete-excluded): the old map stays.
# The expansion guard keeps an empty list working under `set -u` in macOS's bash 3.2.
VAULT_FILTERS+=(${MAP_EXCLUDES[@]+"${MAP_EXCLUDES[@]}"})

# What only its owner reads is not in production at all (KBC-195): the VM's API runs as another
# user, and rsync keeps each file's mode (kb-map once wrote 0600). Every file and folder sent
# gets read access for all, and nothing else changes; macOS's openrsync has no --chmod, so it is
# done here, before sending. What the sync never sends (top-level _* and dot folders) is left.
closed() {
  find "$VAULT" -mindepth 1 \( -path "$VAULT/.*" -o -path "$VAULT/_*" \) -prune -o \
    \( \( -type f ! -perm -044 \) -o \( -type d ! -perm -055 \) \) -print
}
opened="$(closed | wc -l | tr -d ' ')"
if [ "$opened" -gt 0 ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "sync-vault: would make $opened files or folders readable for the API on the VM"
  else
    find "$VAULT" -mindepth 1 \( -path "$VAULT/.*" -o -path "$VAULT/_*" \) -prune -o \
      -type d ! -perm -055 -exec chmod go+rx {} +
    find "$VAULT" -mindepth 1 \( -path "$VAULT/.*" -o -path "$VAULT/_*" \) -prune -o \
      -type f ! -perm -044 -exec chmod go+r {} +
    echo "sync-vault: made $opened files or folders readable for the API on the VM"
  fi
fi

# Count the deletions with a dry run first and refuse before touching the VM: rsync's own
# --max-delete only stops after deleting that many files.
# A failed dry run (SSH down, rsync missing on the VM) aborts: it must never count as 0.
plan="$("${RSYNC[@]}" "${LOCKED[@]}" --dry-run --delete "${VAULT_FILTERS[@]}" "$VAULT/" "$HOST:$REMOTE_ROOT/vault/")" ||
  die "the dry run to count deletions failed; nothing was sent"
deletions="$(grep -c '^\*deleting' <<<"$plan" || true)"
if [ "$deletions" -gt "$MAX_DELETE" ]; then
  die "would delete $deletions files on the VM (limit $MAX_DELETE); nothing was sent. Check the vault, then pass --max-delete $deletions"
fi

echo "sync-vault: $VAULT ($topics topics, $deletions deletions) -> $HOST:$REMOTE_ROOT/vault"
[ "$DRY_RUN" -eq 1 ] && RSYNC+=(--dry-run)
# Only what the API reads: kb.toml and the topic folders. Underscore folders are kb's work
# areas (_convert, _extract, _models) and are skipped by the API too. --max-delete stays as
# a backstop for files deleted on the Mac between the two runs.
"${RSYNC[@]}" "${LOCKED[@]}" --delete --delete-delay --max-delete="$MAX_DELETE" \
  "${VAULT_FILTERS[@]}" "$VAULT/" "$HOST:$REMOTE_ROOT/vault/"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "sync-vault: dry run; would send a snapshot of $INDEX ($(du -h "$INDEX" | cut -f1)) and this QMD config:"
  sed 's/^/  /' "$server_config_dir/index.yml"
  [ "$WITH_MODELS" -eq 1 ] && "${RSYNC[@]}" "${MODELS_OWNER[@]}" "$MODELS/" "$HOST:$REMOTE_ROOT/qmd/cache/models/"
  exit 0
fi

# .backup is consistent even while qmd has the index open (WAL).
sqlite3 "$INDEX" ".backup '$server_config_dir/index.sqlite'"
"${RSYNC[@]}" "${LOCKED[@]}" "$server_config_dir/index.sqlite" "$server_config_dir/index.yml" \
  "$HOST:$REMOTE_ROOT/qmd/incoming/"
if [ "$WITH_MODELS" -eq 1 ]; then
  # rsync only creates the last folder, and as APP_UID it cannot create one under a root folder.
  # shellcheck disable=SC2029 # the path is meant to expand here, on the Mac
  ssh "$HOST" sudo install -d -o "$APP_UID" -g "$APP_UID" "$REMOTE_ROOT/qmd/cache/models"
  "${RSYNC[@]}" "${MODELS_OWNER[@]}" "$MODELS/" "$HOST:$REMOTE_ROOT/qmd/cache/models/"
fi

# Swaps the index in: restarting the API (a few seconds of "degraded" search) or, with --hot,
# only its qmd mcp. install-index.sh takes the deploy lock too.
INSTALL=("$REMOTE_ROOT/deploy/scripts/install-index.sh")
[ "$HOT" -eq 1 ] && INSTALL+=(--hot)
# shellcheck disable=SC2029 # the path is meant to expand here, on the Mac
ssh "$HOST" sudo "${INSTALL[@]}"
if [ "$FINAL" -eq 1 ]; then
  # shellcheck disable=SC2029 # the path is meant to expand here, on the Mac
  ssh "$HOST" sudo "$REMOTE_ROOT/deploy/scripts/server-owns-vault.sh"
  # This Mac's transcriber profiles that synced to that host neither publish nor sync again:
  # their config loses sync_host and vault_path, and their LaunchAgent is written again
  # without KB_CHAT_VAULT (the environment wins over the config, review round 2).
  changed=0
  for config in "$HOME/Library/Application Support/nova-alexandria-transcriber"/config*.json; do
    [ -f "$config" ] || continue
    if python3 - "$config" "$HOST" <<'PY'
import json, sys
path, host = sys.argv[1], sys.argv[2]
with open(path, encoding="utf-8") as f:
    config = json.load(f)
if config.get("sync_host") != host:
    sys.exit(1)
for key in ("sync_host", "vault_path"):
    config.pop(key, None)
with open(path, "w", encoding="utf-8") as f:
    json.dump(config, f, indent=2)
    f.write("\n")
PY
    then
      changed=$((changed + 1))
      name="$(basename "$config" .json)"
      profile_args=()
      label="br.com.nova-alexandria.transcriber"
      if [ "$name" != config ]; then
        profile_args=(--profile "${name#config-}")
        label="$label.${name#config-}"
      fi
      echo "sync-vault: $config: this profile no longer publishes nor syncs"
      if [ -f "$HOME/Library/LaunchAgents/$label.plist" ]; then
        if [ -n "${KB_TRANSCRIBER:-}" ]; then
          TRANSCRIBER_CMD=("$KB_TRANSCRIBER")
        else
          TRANSCRIBER_CMD=(uv run --quiet --project "$REPO_ROOT/tools/transcriber" transcriber)
        fi
        env -u KB_CHAT_VAULT "${TRANSCRIBER_CMD[@]}" ${profile_args[@]+"${profile_args[@]}"} service install ||
          echo "sync-vault: warning: $label could not be written again; run: transcriber ${profile_args[*]} service install" >&2
      fi
    fi
  done
  if [ "$changed" -eq 0 ]; then
    echo "sync-vault: warning: no transcriber profile here synced to $HOST; if one publishes, take its vault_path off by hand (runbook 7d)" >&2
  fi
  echo "sync-vault: the server holds the vault's original now; this Mac syncs no more"
fi
echo "sync-vault: done"
