#!/usr/bin/env bash
# Makes the VM's vault the original (KBC-198, ADR 0042). Runs on the VM as root, once: by
# `sync-vault.sh --final` from the Mac, right after the last sync, or by hand. Idempotent.
#   sudo /srv/kb-chat/deploy/scripts/server-owns-vault.sh [--no-start]
#   sudo /srv/kb-chat/deploy/scripts/server-owns-vault.sh --undo     # going back (runbook 7d)
# What it does, under the deploy lock, after checking what it needs (nothing changes when a
# check fails):
#   - .env is kept as .env.before-vault (each run, as it was then), and put back if anything
#     below fails;
#   - the vault becomes the app's (uid 10001): only the `vault-worker` service writes it;
#   - the worker's folders: vault-worker/ (state, caches, tmp) and qmd/work/ (its index);
#   - KB_CHAT_VAULT_WORKER_TOKEN in .env, generated here when missing, never shown;
#   - `vault` joins COMPOSE_PROFILES (the line is replaced), so every deploy runs the worker;
#   - with a release running, the API (new token) and the worker are started and waited for;
#   - last, vault/.server-owns-vault (root's): sync-vault.sh refuses from then on.
# kb's keys for the worker (KB_WORKER_OPENROUTER_API_KEY, ...) go in .env with push-kb-keys.sh.
# --undo: the token and the profile leave .env, the worker stops, the API starts without the
# token (its transcriber is revoked), the vault goes back to the SSH user (KB_CHAT_SSH_USER,
# ubuntu: the Mac's sync writes as it) and the marker goes; a master marks a Mac "Publica no
# acervo" again, after `pull-vault.sh` gave that Mac what the server wrote.
set -euo pipefail

ROOT="${KB_CHAT_ROOT:-/srv/kb-chat}"
DEPLOY_DIR="$ROOT/deploy"
ENV_FILE="$DEPLOY_DIR/.env"
KEPT="$DEPLOY_DIR/.env.before-vault"
APP_UID=10001
MARKER="$ROOT/vault/.server-owns-vault"
START=1
UNDO=0
for arg in "$@"; do
  case "$arg" in
    --no-start) START=0 ;;
    --undo) UNDO=1 ;;
    -h | --help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "server-owns-vault: unknown option $arg" >&2; exit 1 ;;
  esac
done

die() { echo "server-owns-vault: $*" >&2; exit 1; }
log() { echo "server-owns-vault: $*"; }

[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
[ -f "$ROOT/vault/kb.toml" ] || die "$ROOT/vault is not a kb vault (no kb.toml)"
[ -f "$ENV_FILE" ] || die "missing $ENV_FILE"

if [ -z "${KB_CHAT_LOCKED:-}" ] && command -v flock >/dev/null; then
  exec 9>"$DEPLOY_DIR/.lock"
  flock -w 600 9 || die "another deploy holds $DEPLOY_DIR/.lock"
  export KB_CHAT_LOCKED=1
fi

# The last NAME= line, as compose reads it, without the quotes around it.
env_value() {
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed -e "s/^\"\(.*\)\"$/\1/" -e "s/^'\(.*\)'$/\1/"
}
# NAME=value as the only line of NAME, in place (0600, root's).
set_env() {
  local next="$ENV_FILE.next"
  (umask 077 && { grep -v "^$1=" "$ENV_FILE" || [ $? -eq 1 ]; } >"$next")
  printf '%s=%s\n' "$1" "$2" >>"$next"
  mv -f "$next" "$ENV_FILE"
}
drop_env() {
  local next="$ENV_FILE.next"
  (umask 077 && { grep -v "^$1=" "$ENV_FILE" || [ $? -eq 1 ]; } >"$next")
  mv -f "$next" "$ENV_FILE"
}
compose() {
  docker compose --project-directory "$DEPLOY_DIR" -f "$DEPLOY_DIR/compose.yml" \
    --env-file "$ENV_FILE" --env-file "$DEPLOY_DIR/release.env" "$@"
}
without_vault() { tr ',' '\n' <<<"$1" | grep -vx 'vault' | grep -v '^$' | paste -sd, - || true; }

if [ "$UNDO" -eq 1 ]; then
  set -E
  trap 'echo "server-owns-vault: --undo stopped half way (exit $?): the marker is still there; fix what failed above and run --undo again" >&2' ERR
  profiles="$(without_vault "$(env_value COMPOSE_PROFILES)")"
  if [ -f "$DEPLOY_DIR/release.env" ]; then compose stop vault-worker || true; fi
  drop_env KB_CHAT_VAULT_WORKER_TOKEN
  set_env COMPOSE_PROFILES "$profiles"
  if [ -f "$DEPLOY_DIR/release.env" ]; then
    compose rm -f vault-worker || true
    compose up -d --wait --wait-timeout 180 api
  fi
  chown -R "${KB_CHAT_SSH_USER:-ubuntu}:${KB_CHAT_SSH_USER:-ubuntu}" "$ROOT/vault"
  rm -f "$MARKER"
  log "the vault's original is no longer the server's: mark a Mac \"Publica no acervo\" after pull-vault.sh"
  exit 0
fi

# ---- checks: nothing changes when one fails ----
[ "$(env_value KB_CHAT_MEDIA)" = "on" ] || die "KB_CHAT_MEDIA=on is needed (the worker leases from the media library); nothing changed"
command -v openssl >/dev/null || die "openssl is needed to make the worker's token; nothing changed"
if [ "$START" -eq 1 ] && [ -f "$DEPLOY_DIR/release.env" ]; then
  compose --profile vault config --services | grep -qx vault-worker ||
    die "the running release has no vault-worker service (deploy the release with KBC-198 first); nothing changed"
fi

# ---- the move: .env comes back if anything fails before the marker ----
# This run's .env: a failure goes back to it, never to an older one (review round 2).
install -m 0600 "$ENV_FILE" "$KEPT"
moved=0
restore() {
  [ "$moved" -eq 1 ] && return 0
  echo "server-owns-vault: failed; .env goes back as it was (the vault keeps its new owner)" >&2
  install -m 0600 "$KEPT" "$ENV_FILE"
  if [ "$START" -eq 1 ] && [ -f "$DEPLOY_DIR/release.env" ]; then
    compose stop vault-worker >/dev/null 2>&1 || true
    compose up -d api >/dev/null 2>&1 || true
  fi
}
trap restore EXIT

chown -R "$APP_UID:$APP_UID" "$ROOT/vault"
install -d -o "$APP_UID" -g "$APP_UID" -m 0700 "$ROOT/vault-worker" "$ROOT/vault-worker/tmp"
install -d -o "$APP_UID" -g "$APP_UID" -m 0755 "$ROOT/qmd/work" "$ROOT/qmd/work/cache" \
  "$ROOT/qmd/work/config"
log "the vault and the worker's folders are the app's (uid $APP_UID)"

if [ "$(env_value KB_CHAT_VAULT_WORKER_TOKEN | tr -d '[:space:]' | wc -c | tr -d ' ')" -lt 32 ]; then
  set_env KB_CHAT_VAULT_WORKER_TOKEN "$(openssl rand -base64 32 | tr -d '\n')"
  log "KB_CHAT_VAULT_WORKER_TOKEN made in $ENV_FILE (not shown)"
fi
profiles="$(env_value COMPOSE_PROFILES)"
case ",$profiles," in
  *,vault,*) ;;
  *)
    set_env COMPOSE_PROFILES "${profiles:+$profiles,}vault"
    log "COMPOSE_PROFILES=${profiles:+$profiles,}vault"
    ;;
esac
if [ -z "$(env_value KB_WORKER_OPENROUTER_API_KEY)" ]; then
  log "warning: no KB_WORKER_OPENROUTER_API_KEY in $ENV_FILE: the worker publishes nothing until it is there (push-kb-keys.sh)"
fi

if [ "$START" -eq 1 ] && [ -f "$DEPLOY_DIR/release.env" ]; then
  compose up -d --wait --wait-timeout 180 api vault-worker
  log "the API and the vault's worker are running"
fi

date -u +"%Y-%m-%dT%H:%M:%SZ" >"$MARKER"
chown root:root "$MARKER"
chmod 0644 "$MARKER"
moved=1
log "the vault on this server is the original now ($MARKER)"
