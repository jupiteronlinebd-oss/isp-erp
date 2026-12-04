#!/usr/bin/env bash
# Source-only mirror. No production deploy, data access or candidate execution.
set -Eeuo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0 GIT_NO_REPLACE_OBJECTS=1 GIT_CONFIG_NOSYSTEM=1
state=${STATE_DIRECTORY:?}
origin=${JUPITER_RELEASE_ORIGIN:?}
endpoint=${JUPITER_RELEASE_R2_ENDPOINT:?}
bucket=${JUPITER_RELEASE_R2_BUCKET:?}
limit=${JUPITER_RELEASE_R2_MAX_BYTES:?}
baseline=$(cat "${JUPITER_RELEASE_BASELINE_FILE:-/usr/local/lib/jupiter-oracle-deploy/baseline}")
[[ "$origin" =~ ^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.git$ ]]
[[ "$endpoint" =~ ^https://[0-9a-f]{32}\.r2\.cloudflarestorage\.com$ && "$bucket" =~ ^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$ ]]
[[ "$limit" =~ ^[1-9][0-9]{0,8}$ && "$limit" -le 268435456 && "$baseline" =~ ^[0-9a-f]{40}$ ]]
{ IFS= read -r access && IFS= read -r secret; } < "${CREDENTIALS_DIRECTORY:?}/release-r2-write"
[[ "$access" =~ ^[A-Za-z0-9]+$ && "$secret" =~ ^[A-Za-z0-9]+$ ]]
exec 9>"$state/mirror.lock"
flock -n 9 || exit 0
scratch=$(mktemp -d "$state/stage.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
s3() {
  printf 'user = "%s:%s"\n' "$access" "$secret" | curl -q --config - --aws-sigv4 'aws:amz:auto:s3' \
    --proto '=https' --silent --show-error --fail --connect-timeout 10 --max-time 300 "$@"
}
remote_head() {
  git -c credential.helper= ls-remote --exit-code "$origin" refs/heads/main | awk '$2=="refs/heads/main"{print $1}'
}
sha=$(remote_head)
[[ "$sha" =~ ^[0-9a-f]{40}$ ]]
# A successful verified mirror on this host needs no duplicate upload.
if [[ -s "$state/last-verified" && $(cat "$state/last-verified") == "$sha" ]] &&
    s3 --head --output /dev/null "$endpoint/$bucket/releases/$sha.bundle"; then
  echo "Source mirror already verified: $sha"
  exit 0
fi
# Use an independent bare checkout with no working tree, hooks or other repo credentials.
[[ -d "$state/source.git" ]] || git init --bare --initial-branch=main "$state/source.git" >/dev/null
cd "$state/source.git"
git -c credential.helper= -c fetch.fsckObjects=true fetch --no-tags "$origin" refs/heads/main
[[ $(git rev-parse FETCH_HEAD) == "$sha" && $(remote_head) == "$sha" ]]
git merge-base --is-ancestor "$baseline" "$sha"
git update-ref refs/heads/main "$sha"
git fsck --full --no-dangling "$sha"
# The bucket is dedicated to this single mirror writer. Hard cap: at most four
# bundles, each no more than 256 MiB. Keep three after a verified new upload.
base_url="$endpoint/$bucket"
key="releases/$sha.bundle"
s3 --max-filesize 1048576 --output "$scratch/list.xml" "$base_url?list-type=2&prefix=releases%2F&max-keys=5"
python3 -I - "$scratch/list.xml" "$limit" > "$scratch/keys" <<'PY'
import re, sys, xml.etree.ElementTree as ET
root = ET.parse(sys.argv[1]).getroot()
ns = {'s': 'http://s3.amazonaws.com/doc/2006-03-01/'}
assert root.findtext('s:IsTruncated', namespaces=ns) == 'false', 'incomplete listing'
rows = []
for item in root.findall('s:Contents', ns):
    key = item.findtext('s:Key', namespaces=ns)
    size = int(item.findtext('s:Size', namespaces=ns))
    date = item.findtext('s:LastModified', namespaces=ns)
    assert re.fullmatch(r'releases/[0-9a-f]{40}\.bundle', key) and 0 < size <= int(sys.argv[2])
    assert re.fullmatch(r'[0-9TZ:.-]+', date)
    rows.append((date, key))
assert len(rows) <= 4 and len({key for _, key in rows}) == len(rows), 'mirror capacity exceeded'
for _, key in sorted(rows):
    print(key)
PY
mapfile -t keys < "$scratch/keys"
exists=false
for existing in "${keys[@]}"; do [[ "$existing" != "$key" ]] || exists=true; done
if [[ "$exists" == false ]]; then
  ((${#keys[@]} < 4)) || { echo 'Mirror capacity held; no upload' >&2; exit 1; }
  git bundle create "$scratch/source.bundle" HEAD
  [[ $(stat -c %s "$scratch/source.bundle") -le "$limit" ]]
  [[ $(git bundle list-heads "$scratch/source.bundle" HEAD) == "$sha HEAD" ]]
  git bundle verify "$scratch/source.bundle" >/dev/null
  [[ $(remote_head) == "$sha" ]]
  # Do not overwrite an existing exact-SHA object. A lost PUT response is
  # reconciled by the mandatory readback, not by an unconditional overwrite.
  s3 --header 'If-None-Match: *' --upload-file "$scratch/source.bundle" --output /dev/null "$base_url/$key" || true
fi
s3 --max-filesize "$limit" --output "$scratch/readback.bundle" "$base_url/$key"
[[ $(stat -c %s "$scratch/readback.bundle") -le "$limit" ]]
[[ $(git bundle list-heads "$scratch/readback.bundle" HEAD) == "$sha HEAD" ]]
# Verify in a fresh bare repository to prove the stored bundle is self-contained.
git init --bare "$scratch/verify.git" >/dev/null
( cd "$scratch/verify.git"; git bundle verify "$scratch/readback.bundle" >/dev/null; git -c fetch.fsckObjects=true fetch --no-tags "$scratch/readback.bundle" HEAD; [[ $(git rev-parse FETCH_HEAD) == "$sha" ]]; git fsck --full --no-dangling "$sha"; git merge-base --is-ancestor "$baseline" "$sha" )
# Rotate only dedicated source objects after a verified new/recovered mirror.
# Keep the new object and the two newest older objects. No other prefix touched.
older=()
for existing in "${keys[@]}"; do [[ "$existing" == "$key" ]] || older+=("$existing"); done
for ((i=0; i<${#older[@]}-2; i++)); do
  s3 --request DELETE --output /dev/null "$base_url/${older[i]}"
done
printf '%s\n' "$sha" > "$state/last-verified.new"
mv -fT "$state/last-verified.new" "$state/last-verified"
echo "Source mirror verified: $sha"
