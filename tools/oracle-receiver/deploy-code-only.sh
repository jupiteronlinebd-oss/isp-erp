#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

ROOT=/opt/jupiterbd-collector
STAGE="${1:?Pass absolute staging directory}"
APP="$ROOT/app"
LOCK=/tmp/jupiterbd-oracle-receiver-deploy.lock
exec 9>"$LOCK"
flock -n 9 || { echo "Another receiver deploy is running"; exit 1; }

[[ "$STAGE" == /tmp/jupiterbd-receiver-stage-* ]] || { echo "Unexpected staging directory"; exit 1; }
[[ -f "$STAGE/receiver.py" && -f "$STAGE/backup.py" ]] || { echo "Missing staged source"; exit 1; }
[[ -f "$APP/receiver.py" && -f "$APP/backup.py" ]] || { echo "Existing receiver source missing"; exit 1; }
[[ -f "$ROOT/config/receiver.env" && -f "$ROOT/data/receiver.db" ]] || { echo "Runtime config or database missing"; exit 1; }
[[ -f "$ROOT/compose.yaml" ]] || { echo "Existing compose file missing"; exit 1; }

python3 -m py_compile "$STAGE/receiver.py" "$STAGE/backup.py"
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:18080/health | grep -q '"status": "ok"'

BACKUP_DIR="$ROOT/backups/code"
sudo -n mkdir -p "$BACKUP_DIR"
BACKUP="$BACKUP_DIR/receiver-deploy-$(date -u +%Y%m%dT%H%M%SZ)-$$.tar.gz"
sudo -n tar -C "$ROOT" -czf "$BACKUP" app/receiver.py app/backup.py
sudo -n chmod 600 "$BACKUP"
echo "Code-only rollback archive: $BACKUP"

rollback() {
  local result=$?
  trap - ERR
  echo "Deployment failed (exit $result); restoring previous source"
  sudo -n tar -C "$ROOT" -xzf "$BACKUP"
  sudo -n docker compose -f "$ROOT/compose.yaml" --project-directory "$ROOT" up -d --no-deps --force-recreate receiver || true
  curl --fail --silent --show-error --max-time 15 http://127.0.0.1:18080/health || true
  exit "$result"
}
trap rollback ERR

sudo -n install -m 0644 "$STAGE/receiver.py" "$APP/receiver.py"
sudo -n install -m 0644 "$STAGE/backup.py" "$APP/backup.py"
sudo -n docker compose -f "$ROOT/compose.yaml" --project-directory "$ROOT" up -d --no-deps --force-recreate receiver
ok=0
for i in $(seq 1 20); do
  if curl --fail --silent --show-error --max-time 3 http://127.0.0.1:18080/health | grep -q '"status": "ok"'; then ok=1; break; fi
  sleep 2
done
[[ "$ok" == 1 ]] || { echo "Receiver health check failed"; false; }
trap - ERR
echo "Oracle receiver deploy successful; database, env, compose, and backups preserved"
