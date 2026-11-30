#!/usr/bin/env bash
# Makes the VM's vault the original (KBC-198, ADR 0042). Runs on the VM as root, once: by
# `sync-vault.sh --final` from the Mac, right after the last sync, or by hand. Idempotent.
#   sudo /srv/kb-chat/deploy/scripts/server-owns-vault.sh [--no-start]
# What it does, under the deploy lock:
#   - the vault becomes the app's (uid 10001): only the `vault-worker` service writes it;
#   - the worker's folders: vault-worker/ (state, caches, work files) and qmd/work/ (its index);
#   - KB_CHAT_VAULT_WORKER_TOKEN in .env, generated here when missing, never shown;
#   - `vault` joins COMPOSE_PROFILES, so every deploy runs the worker;
#   - vault/.server-owns-vault (root's): sync-vault.sh refuses from then on;
#   - with a release running, the API (new token) and the worker are started (--no-start skips).
# kb's keys for the worker (KB_WORKER_OPENROUTER_API_KEY, ...) go in .env with push-kb-keys.sh.
set -euo pipefail

ROOT="${KB_CHAT_ROOT:-/srv/kb-chat}"
DEPLOY_DIR="$ROOT/deploy"
ENV_FILE="$DEPLOY_DIR/.env"
APP_UID=10001
MARKER="$ROOT/vault/.server-owns-vault"
START=1
[ "${1:-}" = "--no-start" ] && START=0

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

env_value() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }

chown -R "$APP_UID:$APP_UID" "$ROOT/vault"
install -d -o "$APP_UID" -g "$APP_UID" -m 0700 "$ROOT/vault-worker"
install -d -o "$APP_UID" -g "$APP_UID" -m 0755 "$ROOT/qmd/work" "$ROOT/qmd/work/cache" \
  "$ROOT/qmd/work/config"
log "the vault and the worker's folders are the app's (uid $APP_UID)"

if [ "$(env_value KB_CHAT_VAULT_WORKER_TOKEN | tr -d '[:space:]' | wc -c)" -lt 32 ]; then
  command -v openssl >/dev/null || die "openssl is needed to make the worker's token"
  (umask 077 && printf 'KB_CHAT_VAULT_WORKER_TOKEN=%s\n' "$(openssl rand -base64 32 | tr -d '\n')" >>"$ENV_FILE")
  log "KB_CHAT_VAULT_WORKER_TOKEN made in $ENV_FILE (not shown)"
fi
profiles="$(env_value COMPOSE_PROFILES)"
case ",$profiles," in
  *,vault,*) ;;
  *)
    printf 'COMPOSE_PROFILES=%s\n' "${profiles:+$profiles,}vault" >>"$ENV_FILE"
    log "COMPOSE_PROFILES=${profiles:+$profiles,}vault"
    ;;
esac
if [ -z "$(env_value KB_WORKER_OPENROUTER_API_KEY)" ]; then
  log "warning: no KB_WORKER_OPENROUTER_API_KEY in $ENV_FILE: the worker publishes nothing until it is there (push-kb-keys.sh)"
fi

date -u +"%Y-%m-%dT%H:%M:%SZ" >"$MARKER"
chown root:root "$MARKER"
chmod 0644 "$MARKER"
log "the vault on this server is the original now ($MARKER)"

if [ "$START" -eq 1 ] && [ -f "$DEPLOY_DIR/release.env" ]; then
  docker compose --project-directory "$DEPLOY_DIR" -f "$DEPLOY_DIR/compose.yml" \
    --env-file "$ENV_FILE" --env-file "$DEPLOY_DIR/release.env" \
    up -d --wait --wait-timeout 180 api vault-worker
  log "the API and the vault's worker are running"
fi
