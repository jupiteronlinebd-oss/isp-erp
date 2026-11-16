#!/usr/bin/env bash
# Verify the encrypted Cloudflare R2 copy on an isolated, authorized recovery host.
# Decrypts only in a pipeline to SHA-256; never restores into live log directories.
# Does not modify BTRC logs or Cloudflare objects.
set -euo pipefail
if [[ "${1:-}" != "--apply" ]]; then
  echo "Dry-run only. Required: BTRC_R2_BUCKET, BTRC_R2_ENDPOINT, BTRC_R2_KEY, AGE_IDENTITY_FILE, bucket-scoped AWS credentials."
  echo "Run --apply only on an isolated restoration workstation that holds the private age key."
  exit 0
fi
: "${BTRC_R2_BUCKET:?Required private R2 bucket}"
: "${BTRC_R2_ENDPOINT:?Required HTTPS R2 S3 endpoint}"
: "${BTRC_R2_KEY:?Required specific backup key}"
: "${AGE_IDENTITY_FILE:?Required local private age key path}"
: "${AWS_ACCESS_KEY_ID:?Required bucket-scoped credential}"
: "${AWS_SECRET_ACCESS_KEY:?Required bucket-scoped secret}"
[[ "$BTRC_R2_ENDPOINT" =~ ^https://[a-zA-Z0-9.-]+\.r2\.cloudflarestorage\.com/?$ ]] || {
  echo "Bad R2 endpoint" >&2; exit 1;
}
[[ "$BTRC_R2_KEY" =~ ^btrc-ha/[a-z0-9_-]{2,48}/[0-9]{4}/[0-9]{2}/[0-9]{2}/jupiter-r5\.cef\.log\.zst\.age$ ]] || {
  echo "Invalid BTRC archive key" >&2; exit 1;
}
[[ -f "$AGE_IDENTITY_FILE" && ! -L "$AGE_IDENTITY_FILE" ]] || {
  echo "The recovery identity file is missing or unsafe" >&2; exit 1;
}
for binary in aws age zstd sha256sum cut mktemp python3; do
  command -v "$binary" >/dev/null || { echo "Missing binary $binary" >&2; exit 1; }
done
metadata="$(aws --endpoint-url "$BTRC_R2_ENDPOINT" s3api head-object \
  --bucket "$BTRC_R2_BUCKET" --key "$BTRC_R2_KEY" --query Metadata --output json)"
read -r cipher_sha raw_sha < <(python3 -c 'import json,sys; x=json.loads(sys.argv[1]); print(x.get("sha256",""),x.get("source-sha256",""))' "$metadata")
[[ "$cipher_sha" =~ ^[0-9a-f]{64}$ && "$raw_sha" =~ ^[0-9a-f]{64}$ ]] || {
  echo "R2 original/ciphertext hash metadata missing; cannot prove restored content" >&2; exit 1;
}
folder="$(mktemp -d)"
trap 'rm -f "$folder/encrypted.age"; rmdir "$folder"' EXIT
aws --endpoint-url "$BTRC_R2_ENDPOINT" s3api get-object \
  --bucket "$BTRC_R2_BUCKET" --key "$BTRC_R2_KEY" \
  "$folder/encrypted.age" --no-cli-pager >/dev/null
actual_cipher="$(sha256sum "$folder/encrypted.age" | cut -d ' ' -f1)"
[[ "$actual_cipher" == "$cipher_sha" ]] || {
  echo "FAIL: downloaded ciphertext SHA-256 mismatch" >&2; exit 1;
}
if ! actual_source="$(age -d -i "$AGE_IDENTITY_FILE" "$folder/encrypted.age" | zstd -d -q -c | sha256sum | cut -d ' ' -f1)"; then
  echo "FAIL: encrypted object could not be decrypted and decompressed" >&2; exit 1
fi
[[ "$actual_source" == "$raw_sha" ]] || {
  echo "FAIL: restored original log SHA-256 mismatch" >&2; exit 1;
}
echo "VERIFIED: encrypted R2 archive decrypts to the exact original log SHA-256."
echo "Archive key: $BTRC_R2_KEY"
