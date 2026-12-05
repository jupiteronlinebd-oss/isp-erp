#!/usr/bin/env bash
# Temporary isolated QA branch only. No Worker upload and no production changes.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
echo "JUPITER_BILLING_GEOMETRY_ONLY $(git rev-parse HEAD)"
npm install --include=optional --no-audit --no-fund
npm install --no-save --package-lock=false --ignore-scripts playwright@1.62.1
npx playwright install --only-shell chromium
node scripts/test-billing-grid-diagnostic.cjs
echo "GEOMETRY_COMPLETE_NO_DEPLOY"
exit 1
