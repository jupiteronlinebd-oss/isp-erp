#!/usr/bin/env bash
# Run from a complete checkout. The committed tests and their sampling intervals are reused.
set -euo pipefail
umask 077
cd "$(dirname -- "$0")/../.."
export CI=1 WRANGLER_SEND_METRICS=false CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false
export PYTHONDONTWRITEBYTECODE=1 CHR_QA_ARM64=1
temp=$(mktemp -d); trap 'rm -rf -- "$temp"' EXIT
export XDG_CONFIG_HOME="$temp/config" WRANGLER_LOG_PATH="$temp/wrangler.log"
d=$temp/r5-chr; mkdir "$d"
if [[ -n ${CHR_PREVIOUS_RSC:-} ]]; then cp -- "$CHR_PREVIOUS_RSC" "$d/previous.rsc"; else
  git show 403317b0d8bc16de87162b4f32111bac76409674:public/downloads/JOS-R5-monitor-update.rsc > "$d/previous.rsc"
fi
printf '%s  %s\n' 1ba7e0d26fa74992aadae08e4327deaaec4b73c41c26847a92970798d8ec748c "$d/previous.rsc" | sha256sum -c -
node --experimental-strip-types --input-type=module -e '
 import {buildMikrotikTelemetrySource} from "./app/lib/mikrotik-telemetry-source.ts";
 process.stdout.write(buildMikrotikTelemetrySource("https://erp.jupiterbd.net/api/network-ingest/1","LOCAL_TEST_ONLY","7"));
' > "$d/fixture.txt"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Isolated CHR test CA' -keyout "$d/ca.key" -out "$d/ca.crt" -addext 'basicConstraints=critical,CA:TRUE' 2>"$temp/openssl.log"
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=10.0.2.100' -keyout "$d/server.key" -out "$d/server.csr" 2>>"$temp/openssl.log"
echo 'subjectAltName=IP:10.0.2.100' > "$d/extensions"
openssl x509 -req -in "$d/server.csr" -CA "$d/ca.crt" -CAkey "$d/ca.key" -CAcreateserial -days 2 -out "$d/server.crt" -extfile "$d/extensions" 2>>"$temp/openssl.log"
python3 scripts/test-cloud-ip-log-forwarder.py
python3 scripts/test-oracle-host.py
python3 scripts/test-oracle-log-readonly-adapter.py
python3 scripts/mikrotik/oracle-host-controller.py --self-test
node scripts/test-portable-runtime.mjs
/usr/bin/python3 scripts/test-r5-monitor-import.py "$d"
echo "ALL 6 TESTS PASSED (native ARM64 CHR)"
