#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

ROOT=/opt/jupiterbd-collector
STAGE="${1:?Pass absolute staging directory}"
APP="$ROOT/app"
LOCK=/tmp/jupiterbd-oracle-receiver-deploy.lock
exec 9>"$LOCK"
flock -n 9 || { echo "Another receiver deploy is running"; exit 1; }

[[ "$STAGE" =~ ^/tmp/jupiterbd-receiver-stage-[A-Za-z0-9._-]+$ ]] || { echo "Unexpected staging directory"; exit 1; }
[[ -d "$STAGE" && ! -L "$STAGE" && -d "$STAGE/recovery" && ! -L "$STAGE/recovery" ]] || { echo "Invalid staged source directory"; exit 1; }
[[ -d "$APP" && ! -L "$APP" ]] || { echo "Existing receiver app directory missing"; exit 1; }
SOURCES=(receiver.py backup.py history.py history_series.py history_live.py recovery/module_stage.py recovery/module_reconcile.py recovery/module_plan.py recovery/snapshot.py)
for source in "${SOURCES[@]}"; do
  [[ -f "$STAGE/$source" && ! -L "$STAGE/$source" ]] || { echo "Missing or invalid staged source: $source"; exit 1; }
  if [[ -e "$APP/$source" || -L "$APP/$source" ]]; then
    [[ -f "$APP/$source" && ! -L "$APP/$source" ]] || { echo "Invalid existing source: $source"; exit 1; }
  fi
done
if [[ -e "$APP/recovery" || -L "$APP/recovery" ]]; then
  [[ -d "$APP/recovery" && ! -L "$APP/recovery" ]] || { echo "Invalid existing recovery directory"; exit 1; }
fi
[[ -f "$APP/receiver.py" && -f "$APP/backup.py" ]] || { echo "Existing receiver source missing"; exit 1; }
[[ -f "$ROOT/config/receiver.env" && -f "$ROOT/data/receiver.db" ]] || { echo "Runtime config or database missing"; exit 1; }
[[ -f "$ROOT/compose.yaml" ]] || { echo "Existing compose file missing"; exit 1; }

# Compile without importing application code or leaving __pycache__ in staging.
python3 - "$STAGE" "${SOURCES[@]}" <<'PY'
import pathlib, sys
stage = pathlib.Path(sys.argv[1])
if stage.resolve(strict=True) != stage:
    raise SystemExit('Expected canonical source staging directory')
for name in sys.argv[2:]:
    source = stage / name
    compile(source.read_bytes(), str(source), 'exec')
PY
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:18080/health | grep -q '"status": "ok"'

exchange_dirs() {
  # Linux RENAME_EXCHANGE replaces the complete code generation atomically.
  # Probe this on the same filesystem before touching the active app directory.
  sudo -n python3 - "$1" "$2" <<'PY'
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
exchange = getattr(libc, 'renameat2', None)
if exchange is None:
    raise SystemExit('Atomic directory exchange is unavailable')
exchange.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
exchange.restype = ctypes.c_int
if exchange(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2):
    error = ctypes.get_errno()
    raise OSError(error, os.strerror(error))
PY
}

ORIGINAL_APP_ID="$(stat -c '%d:%i' "$APP")"
CANDIDATE_APP_ID=""
COMMITTED=0
WORK="$(sudo -n mktemp -d "$ROOT/.receiver-code.XXXXXXXX")"
finish() {
  local result=$? current previous keep=0
  trap - EXIT HUP INT TERM
  set +e
  if [[ "$COMMITTED" != 1 && -n "$CANDIDATE_APP_ID" ]]; then
    current="$(stat -c '%d:%i' "$APP")"
    if [[ "$current" == "$CANDIDATE_APP_ID" ]]; then
      previous="$(sudo -n stat -c '%d:%i' "$WORK/app")"
      if [[ "$previous" != "$ORIGINAL_APP_ID" ]] || ! exchange_dirs "$APP" "$WORK/app"; then
        echo "Automatic code rollback failed; preserved recovery directory: $WORK"
        keep=1
        result=1
      else
        echo "Restored complete previous receiver code generation"
        if ! sudo -n docker compose -f "$ROOT/compose.yaml" --project-directory "$ROOT" up -d --no-deps --force-recreate receiver; then
          # A surviving container may still bind-mount the candidate directory.
          # Never remove its code until recovery of the service is confirmed.
          echo "Receiver recreation failed during rollback; preserved code generation: $WORK"
          keep=1
          result=1
        fi
        if ! curl --fail --silent --show-error --max-time 15 http://127.0.0.1:18080/health | grep -q '"status": "ok"'; then
          echo "Receiver health failed during rollback; preserved code generation: $WORK"
          keep=1
          result=1
        fi
      fi
    elif [[ "$current" != "$ORIGINAL_APP_ID" ]]; then
      echo "Unexpected active code directory; preserved recovery directory: $WORK"
      keep=1
      result=1
    fi
  fi
  if [[ "$keep" == 0 ]]; then
    case "$WORK" in
      "$ROOT"/.receiver-code.*) sudo -n rm -rf -- "$WORK" || result=1 ;;
      *) echo "Refusing cleanup outside private code staging"; result=1 ;;
    esac
  fi
  exit "$result"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

sudo -n mkdir "$WORK/probe-a" "$WORK/probe-b"
exchange_dirs "$WORK/probe-a" "$WORK/probe-b"
sudo -n rmdir "$WORK/probe-a" "$WORK/probe-b"

# Preserve other installed app files and the original directory permissions.
sudo -n cp -a -- "$APP" "$WORK/app"
if ! sudo -n test -d "$WORK/app/recovery"; then
  sudo -n mkdir -m 0755 "$WORK/app/recovery"
fi
for source in "${SOURCES[@]}"; do
  sudo -n install -m 0644 "$STAGE/$source" "$WORK/app/$source"
  sudo -n cmp -- "$STAGE/$source" "$WORK/app/$source"
done
# A cloned timestamp-based .pyc must not substitute a previous helper version.
sudo -n python3 - "$WORK/app" "${SOURCES[@]}" <<'PY'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
for name in sys.argv[2:]:
    source = root / name
    compile(source.read_bytes(), str(source), 'exec')
    cache = source.parent / '__pycache__'
    if cache.is_symlink() or (cache.exists() and not cache.is_dir()):
        raise SystemExit('Invalid existing code cache directory')
    stale = [source.with_suffix('.pyc'), source.with_suffix('.pyo')]
    if cache.is_dir():
        stale.extend(cache.glob(source.stem + '.*.pyc'))
    for path in stale:
        if path.exists() or path.is_symlink():
            if path.is_dir():
                raise SystemExit('Invalid existing compiled code path')
            path.unlink()
PY
CANDIDATE_APP_ID="$(sudo -n stat -c '%d:%i' "$WORK/app")"

BACKUP_DIR="$ROOT/backups/code"
sudo -n mkdir -p "$BACKUP_DIR"
BACKUP="$(sudo -n mktemp "$BACKUP_DIR/receiver-deploy-$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX.tar.gz")"
sudo -n tar -C "$ROOT" -czf "$BACKUP" app
sudo -n chmod 600 "$BACKUP"
sudo -n tar -tzf "$BACKUP" > /dev/null
echo "Code-only rollback archive: $BACKUP"

exchange_dirs "$APP" "$WORK/app"
sudo -n docker compose -f "$ROOT/compose.yaml" --project-directory "$ROOT" up -d --no-deps --force-recreate receiver
ok=0
for i in $(seq 1 20); do
  if curl --fail --silent --show-error --max-time 3 http://127.0.0.1:18080/health | grep -q '"status": "ok"'; then ok=1; break; fi
  sleep 2
done
[[ "$ok" == 1 ]] || { echo "Receiver health check failed"; false; }
COMMITTED=1
echo "Oracle receiver deploy successful; database, env, compose, and backups preserved"
