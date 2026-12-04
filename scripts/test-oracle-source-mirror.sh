#!/usr/bin/env bash
set -Eeuo pipefail
mirror=$(realpath "${1:-$(dirname "$0")/oracle-deploy/source-mirror.sh}")
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export HOME="$root/home" STATE_DIRECTORY="$root/state" CREDENTIALS_DIRECTORY="$root/credentials" MOCK_R2="$root/r2"
mkdir -p "$HOME" "$STATE_DIRECTORY" "$CREDENTIALS_DIRECTORY" "$MOCK_R2/releases" "$root/bin"
git config --global user.name QA
git config --global user.email qa@example.invalid
git init -q -b main "$root/upstream"
git -C "$root/upstream" commit -q --allow-empty -m baseline
git -C "$root/upstream" rev-parse HEAD > "$root/baseline"
export JUPITER_RELEASE_BASELINE_FILE="$root/baseline" JUPITER_RELEASE_ORIGIN=https://github.com/synthetic/repo.git
export JUPITER_RELEASE_R2_ENDPOINT=https://00000000000000000000000000000000.r2.cloudflarestorage.com JUPITER_RELEASE_R2_BUCKET=synthetic-source JUPITER_RELEASE_R2_MAX_BYTES=1000000
git config --global "url.$root/upstream.insteadOf" "$JUPITER_RELEASE_ORIGIN"
printf 'fakeAccess\nfakeSecret\n' > "$CREDENTIALS_DIRECTORY/release-r2-write"
cat > "$root/bin/curl" <<'MOCK'
#!/usr/bin/env python3
import os, sys, pathlib, shutil, datetime, urllib.parse, xml.etree.ElementTree as ET
args=sys.argv[1:]; sys.stdin.read(); root=pathlib.Path(os.environ['MOCK_R2']); url=urllib.parse.urlsplit(args[-1]); target=root/url.path.split('/',2)[-1]; out=args[args.index('--output')+1]
if url.query:
    ns='http://s3.amazonaws.com/doc/2006-03-01/'; ET.register_namespace('',ns); r=ET.Element('{'+ns+'}ListBucketResult'); ET.SubElement(r,'{'+ns+'}IsTruncated').text='false'
    for p in sorted((root/'releases').glob('*.bundle')):
        e=ET.SubElement(r,'{'+ns+'}Contents'); ET.SubElement(e,'{'+ns+'}Key').text='releases/'+p.name; ET.SubElement(e,'{'+ns+'}Size').text=str(p.stat().st_size); ET.SubElement(e,'{'+ns+'}LastModified').text=datetime.datetime.fromtimestamp(p.stat().st_mtime,datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ')
    ET.ElementTree(r).write(out); sys.exit(0)
if '--upload-file' in args:
    assert 'If-None-Match: *' in args
    if target.exists(): sys.exit(22)
    shutil.copyfile(args[args.index('--upload-file')+1],target)
    with (root/'puts').open('a') as f: f.write(target.name+'\n')
elif '--request' in args and args[args.index('--request')+1]=='DELETE': target.unlink(missing_ok=True)
elif not target.is_file(): sys.exit(22)
elif '--head' not in args:
    if os.environ.get('MOCK_BAD_READBACK')=='1': pathlib.Path(out).write_text('corrupt bundle')
    else: shutil.copyfile(target,out)
MOCK
chmod +x "$root/bin/curl"
export PATH="$root/bin:$PATH"
run() { bash "$mirror"; }
run
sha=$(git -C "$root/upstream" rev-parse HEAD)
[[ $(cat "$STATE_DIRECTORY/last-verified") == "$sha" && -s "$MOCK_R2/releases/$sha.bundle" ]]
run
[[ $(wc -l < "$MOCK_R2/puts") == 1 ]]
for n in 1 2 3; do git -C "$root/upstream" commit -q --allow-empty -m "release $n"; run; done
[[ $(find "$MOCK_R2/releases" -type f | wc -l) == 3 && ! -e "$MOCK_R2/releases/$sha.bundle" ]]
# Readback corruption must not mark success or delete previous verified backups.
previous=$(cat "$STATE_DIRECTORY/last-verified")
git -C "$root/upstream" commit -q --allow-empty -m bad-readback
if MOCK_BAD_READBACK=1 run; then exit 1; fi
[[ $(cat "$STATE_DIRECTORY/last-verified") == "$previous" && $(find "$MOCK_R2/releases" -type f | wc -l) == 4 ]]
run
[[ $(find "$MOCK_R2/releases" -type f | wc -l) == 3 ]]
# A deleted object is re-created only after another exact upstream verification.
latest=$(cat "$STATE_DIRECTORY/last-verified"); rm "$MOCK_R2/releases/$latest.bundle"; run
[[ -s "$MOCK_R2/releases/$latest.bundle" ]]
# Size-cap failure does not upload or remove a previously verified object.
git -C "$root/upstream" commit -q --allow-empty -m oversized
before=$(wc -l < "$MOCK_R2/puts")
if JUPITER_RELEASE_R2_MAX_BYTES=1 run; then exit 1; fi
[[ $(wc -l < "$MOCK_R2/puts") == "$before" && $(find "$MOCK_R2/releases" -type f | wc -l) == 3 ]]
printf 'PASS: upload/readback, duplicate suppression, bounded rotation, corrupt readback hold, reconciliation, missing-object recovery, size cap.\n'
