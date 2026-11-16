#!/usr/bin/env bash
# Encrypt and archive COMPLETED daily CEF files from one BTRC receiver to R2.
# Requires: aws CLI v2, age, zstd, sha256sum. No deletions anywhere.
# Apply only on a separately provisioned Ubuntu local/Oracle log receiver.
set -euo pipefail
if [[ "${1:-}" != "--apply" ]]; then
  echo "Dry-run only. To apply: supply BTRC_RECEIVER_ID, BTRC_R2_BUCKET, BTRC_R2_ENDPOINT, BTRC_AGE_RECIPIENT, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and --apply."
  exit 0
fi
: "${BTRC_RECEIVER_ID:?Set unique receiver label: local-a or oracle-b}"
: "${BTRC_R2_BUCKET:?Set a separate private Cloudflare R2 backup bucket}"
: "${BTRC_R2_ENDPOINT:?Set HTTPS Cloudflare R2 S3 endpoint}"
: "${BTRC_AGE_RECIPIENT:?Set your offline-stored age public encryption recipient}"
: "${AWS_ACCESS_KEY_ID:?Use a bucket-scoped R2 token}"
: "${AWS_SECRET_ACCESS_KEY:?Use a bucket-scoped R2 secret}"
[[ "$BTRC_RECEIVER_ID" =~ ^[a-z0-9_-]{2,48}$ ]] || { echo "Bad receiver ID" >&2; exit 1; }
[[ "$BTRC_R2_ENDPOINT" =~ ^https://[a-zA-Z0-9.-]+\.r2\.cloudflarestorage\.com/?$ ]] || { echo "Invalid R2 endpoint" >&2; exit 1; }
[[ "$BTRC_AGE_RECIPIENT" =~ ^age1[a-z0-9]{50,}$ ]] || { echo "Invalid age recipient" >&2; exit 1; }
for cmd in aws age zstd sha256sum find flock; do command -v "$cmd" >/dev/null || { echo "Missing $cmd" >&2; exit 1; }; done
ROOT="${BTRC_LOG_ROOT:-/var/log/jupiterbd-btrc}"
SPOOL="${BTRC_ARCHIVE_SPOOL:-/var/lib/jupiterbd-btrc-r2-spool}"
[[ -d "$ROOT" && ! -L "$ROOT" ]] || { echo "Missing or unsafe log directory" >&2; exit 1; }
mkdir -p -m 0700 "$SPOOL"; chmod 0700 "$SPOOL"
# Avoid overlapping timer/manual runs that could race on the same spool files.
exec 9>"$SPOOL/.upload.lock"
flock -n 9 || { echo "Another BTRC backup attempt is active; retry at the next timer tick" >&2; exit 75; }
TODAY="$(TZ=Asia/Dhaka date +%Y/%m/%d)"
ok=0; failed=0
while IFS= read -r -d '' source; do
  rel="${source#"$ROOT"/}"
  day="${rel%/jupiter-r5.cef.log}"
  [[ "$rel" != "$source" && "$day" =~ ^[0-9]{4}/[0-9]{2}/[0-9]{2}$ && "$day" < "$TODAY" && ! -L "$source" ]] || continue
  mkdir -p -m 0700 "$SPOOL/$day"
  encrypted="$SPOOL/$day/jupiter-r5.cef.log.zst.age"
  if [[ ! -e "$encrypted" ]]; then
    tmp="$(mktemp "$SPOOL/$day/.encrypted.XXXXXXXX")"
    if ! (set -o pipefail; zstd -q -T1 -6 -c "$source" | age -r "$BTRC_AGE_RECIPIENT" > "$tmp"); then
      rm -f "$tmp"; echo "Archive failed: $source" >&2; failed=$((failed+1)); continue
    fi
    chmod 0600 "$tmp"; mv -n "$tmp" "$encrypted"; rm -f "$tmp"
  fi
  sha="$(sha256sum "$encrypted" | cut -d ' ' -f1)"
  # The original plaintext SHA-256 is stored as metadata for independent
  # restore tests. Never upload a transient or missing source file.
  source_sha="$(sha256sum "$source" | cut -d ' ' -f1)"
  key="btrc-ha/$BTRC_RECEIVER_ID/$day/jupiter-r5.cef.log.zst.age"
  # Distinguish a missing object (404) from authorization/network failures.
  # A failed HEAD must never be interpreted as permission to overwrite.
  head_error="$(mktemp "$SPOOL/.head-error.XXXXXXXX")"
  if existing="$(aws --endpoint-url "$BTRC_R2_ENDPOINT" s3api head-object --bucket "$BTRC_R2_BUCKET" --key "$key" --query Metadata.sha256 --output text 2>"$head_error")"; then
    rm -f "$head_error"
    if [[ "$existing" != "$sha" ]]; then
      echo "R2 existing object SHA-256 metadata mismatch: $key" >&2
      failed=$((failed+1)); continue
    fi
  else
    if ! grep -Eqi '[(]404[)]|NoSuchKey|Not Found' "$head_error"; then
      echo "R2 read failed (not a verified 404): $key; refusing to upload" >&2
      rm -f "$head_error"; failed=$((failed+1)); continue
    fi
    rm -f "$head_error"
    # Atomic create-once write. Never replace an existing backup, even during
    # a network retry or simultaneous upload. Existing objects get verified below.
    if ! aws --endpoint-url "$BTRC_R2_ENDPOINT" s3api put-object \
      --bucket "$BTRC_R2_BUCKET" --key "$key" --body "$encrypted" \
      --metadata "sha256=$sha,source-sha256=$source_sha" \
      --if-none-match "*" --no-cli-pager >/dev/null; then
      echo "R2 conditional upload returned an error; verifying remote state: $key" >&2
    fi
  fi
  verified="$(aws --endpoint-url "$BTRC_R2_ENDPOINT" s3api head-object --bucket "$BTRC_R2_BUCKET" --key "$key" --query Metadata.sha256 --output text 2>/dev/null || true)"
  restored_expected_sha="$(aws --endpoint-url "$BTRC_R2_ENDPOINT" s3api head-object --bucket "$BTRC_R2_BUCKET" --key "$key" --query 'Metadata."source-sha256"' --output text 2>/dev/null || true)"
  if [[ "$sha" != "$verified" || "$source_sha" != "$restored_expected_sha" ]]; then
    echo "R2 ciphertext/original SHA-256 metadata verification failed: $key" >&2; failed=$((failed+1)); continue
  fi
  printf '%s  %s\n' "$sha" "$key" > "$encrypted.verified"
  echo "VERIFIED: $key"; ok=$((ok+1))
done < <(find "$ROOT" -type f -name jupiter-r5.cef.log -print0)
echo "R2 archive: verified=$ok failed=$failed (zero deletions)"
((failed == 0))
