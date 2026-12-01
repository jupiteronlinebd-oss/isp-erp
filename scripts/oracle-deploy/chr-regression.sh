#!/usr/bin/env bash
# Reuse the official workflow's synthetic TLS/upgrade fixture with a disposable guest.
set -Eeuo pipefail
umask 077
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
clean=/usr/local/share/mikrotik-chr/chr-arm64-clean.qcow2
python3 - "$clean" <<'PY'
import hashlib,json,pathlib,sys
image=pathlib.Path(sys.argv[1])
manifest=image.with_suffix(".json")
for p in (image, manifest):
    if p.is_symlink() or not p.is_file() or p.stat().st_uid or p.stat().st_mode & 0o222:
        raise SystemExit("A root-owned read-only factory image and manifest are required")
info=json.loads(manifest.read_text())
if info["version"]!="7.24.5" or info["guest_arch"]!="x86_64":
    raise SystemExit("Unexpected CHR factory image")
with image.open("rb") as stream:
    if hashlib.file_digest(stream,"sha256").hexdigest()!=info["sha256"]:
        raise SystemExit("Factory image checksum mismatch")
PY
qemu-img convert -f qcow2 -O raw "$clean" "$d/chr.img"
if ! git cat-file -e 403317b0d8bc16de87162b4f32111bac76409674^{commit} 2>/dev/null; then
  git -c credential.helper= fetch --no-tags origin 403317b0d8bc16de87162b4f32111bac76409674
fi
git show 403317b0d8bc16de87162b4f32111bac76409674:public/downloads/JOS-R5-monitor-update.rsc > "$d/previous.rsc"
printf '%s  %s\n' 1ba7e0d26fa74992aadae08e4327deaaec4b73c41c26847a92970798d8ec748c "$d/previous.rsc" | sha256sum -c -
openssl req -x509 -newkey rsa:2048 -nodes -days 3 -subj '/CN=Isolated CHR test CA' -keyout "$d/ca.key" -out "$d/ca.crt" -addext 'basicConstraints=critical,CA:TRUE'
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=10.0.2.100' -keyout "$d/server.key" -out "$d/server.csr"
echo 'subjectAltName=IP:10.0.2.100' > "$d/server.ext"
openssl x509 -req -in "$d/server.csr" -CA "$d/ca.crt" -CAkey "$d/ca.key" -CAcreateserial -out "$d/server.crt" -days 2 -extfile "$d/server.ext"
node --experimental-strip-types --input-type=module -e '
import {buildMikrotikTelemetrySource} from "./app/lib/mikrotik-telemetry-source.ts";
process.stdout.write(buildMikrotikTelemetrySource("https://erp.jupiterbd.net/api/network-ingest/1","LOCAL_TEST_ONLY","7"));' > "$d/fixture.txt"
/usr/bin/python3 scripts/test-r5-monitor-import.py "$d"
