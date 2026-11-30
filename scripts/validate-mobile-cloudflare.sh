#!/usr/bin/env bash
# Additional native-mobile gates for the coordinated Cloudflare upload-only build.
# Call after the existing ERP + mobile dependency/lint/typecheck/web gates.
# No credentials, native signing, APK publication, migrations or deployment.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
sha="$(git rev-parse HEAD)"
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ || "${1:-}" != "$sha" ]]; then
  echo 'Expected full integrated release SHA required; refusing mobile validation.' >&2
  exit 1
fi
if [[ -n "${WORKERS_CI_COMMIT_SHA:-}" && "$WORKERS_CI_COMMIT_SHA" != "$sha" ]]; then
  echo 'Workers Builds SHA mismatch; refusing mobile validation.' >&2
  exit 1
fi
command -v ruby >/dev/null || { echo 'Ruby is required for the manual APK workflow regression.' >&2; exit 1; }
test -x apps/mobile/node_modules/.bin/expo
export NODE_PATH="$root/apps/mobile/node_modules${NODE_PATH:+:$NODE_PATH}"
export CI=1 EXPO_NO_TELEMETRY=1
# These are the additional gates from Validate Mobile App; do not replace
# the existing Cloudflare ERP or native role/customer authorization tests.
ruby scripts/test-mobile-release-workflow.rb
node scripts/test-mobile-published-menu.cjs
node scripts/test-mobile-apk-artifact.mjs
output="$(mktemp -d "$root/apps/mobile/.android-validation.XXXXXXXX")"
trap 'rm -rf -- "$output"' EXIT
(
  cd apps/mobile
  ./node_modules/.bin/expo export --platform android --output-dir "$output"
)
test -n "$(find "$output" -type f -print -quit)"
echo "Additional native mobile validation passed for $sha (JS/assets only, NOT a signed APK)."
