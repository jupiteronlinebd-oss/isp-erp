#!/usr/bin/env bash
# Cloudflare Workers Builds: offline test/build only. No deployment or migrations.
# Initial connected Workers Builds validation; version upload only (not production activation).
# Test entrypoints reused from the reviewed github-ubuntu-deploy and fast-erp-checks workflows.
# Keep this list aligned with the existing workflow gates.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
release_sha="$(git rev-parse HEAD)"
if [[ ! "$release_sha" =~ ^[0-9a-f]{40}$ ]] || [[ -n "${WORKERS_CI_COMMIT_SHA:-}" && "$WORKERS_CI_COMMIT_SHA" != "$release_sha" ]]; then
  echo "Release SHA missing or mismatched; refusing to build."
  exit 1
fi
export VITE_JUPITERBD_RELEASE_SHA="$release_sha"
echo "Checking ERP release $release_sha"
node --version
python3 --version
node -e 'if(Number(process.versions.node.split(".")[0])!==22)throw Error("Node 22 required")'
npm install --include=optional --no-audit --no-fund
npm install --no-save --package-lock=false --ignore-scripts playwright@1.62.1
# Managed Workers Builds cannot sudo/su to install OS packages.
# Download the pinned headless browser as the current user; keep the browser test mandatory.
npx playwright install --only-shell chromium

npm run test:hrm-weekly-off
npm run test:hrm-login-geofence
npm run test:hrm-staff-audit
python3 scripts/test-customer-connection-queue.py
python3 scripts/test-pppoe-control-bridge.py
python3 scripts/test-jos-r5-pppoe-control.py
python3 scripts/test-mikrotik-pppoe-agent-migration.py
node --experimental-vm-modules scripts/test-customer-scheduler.mjs
python3 scripts/test-storage-kyc-preservation.py
python3 scripts/test-manual-invoice-inactive.py
python3 scripts/test-olt-router-discovery.py
python3 scripts/test-olt-four-vendor-profiles.py
python3 scripts/test-payment-settlement.py
python3 scripts/test-network-discovery-switch-fifo.py
node scripts/test-router-agent-schema-compat.mjs
node scripts/test-customer-monitoring-freshness.mjs
node scripts/test-traffic-graph-gaps.cjs
node scripts/test-pppoe-agent-online-duration.mjs
node scripts/test-pppoe-accounting-customer-scope.mjs
node scripts/test-online-clients-monitoring.mjs
node scripts/test-monitoring-source-diagnostics.mjs
node --experimental-strip-types scripts/test-packet-loss-custom-targets.mjs
node scripts/test-client-presence-cards.mjs
node scripts/test-customer-connection-polling.mjs
node scripts/test-client-roster-ui.cjs
node scripts/test-billing-status-action.mjs
node scripts/test-connection-duration-clock.mjs
node scripts/test-daily-billing-preflight.mjs
node scripts/test-btrc-ha-kit.mjs
node scripts/test-btrc-accounting-source-status.mjs
python3 scripts/test-client-billing-date-modes.py
python3 scripts/test-nms-onu-pppoe-mapping.py
node --experimental-vm-modules scripts/test-staff-api-scope.mjs
node --experimental-vm-modules scripts/test-dashboard-scope.mjs
node --experimental-vm-modules scripts/test-billing-list-scope.mjs
node scripts/test-sms-preview.mjs
node scripts/test-geofence-alert-sessions.mjs
node scripts/test-session-location-guard.mjs
node scripts/test-network-inventory-ssr.cjs
node scripts/test-network-location.cjs
node scripts/test-ipam-router-map.cjs
node scripts/test-route-error-boundary.cjs
node --experimental-vm-modules scripts/test-record-archive-scope.mjs
node --experimental-vm-modules scripts/test-customer-nid-documents.mjs
node --experimental-vm-modules scripts/test-customer-nid-form-actions.mjs
node scripts/test-pop-authorization.mjs
python3 scripts/test-pop-security.py
python3 scripts/test-pop-financial-scope.py
python3 scripts/test-customer-due-kpi.py
node --experimental-vm-modules scripts/test-customer-billing-settings.mjs
node scripts/test-invoice-editor.mjs
node scripts/test-pay-linked-invoice-scope.mjs
node scripts/test-approved-payment-receipt.mjs
python3 scripts/test-daily-collection-branch-scope.py
node scripts/test-nms-ingest-body.mjs
python3 scripts/test-nms-runtime-schema.py
python3 scripts/test-mobile-unified-login.py
node scripts/test-tenant-business-boundaries.mjs
node scripts/test-mobile-client-optional-data.mjs
node scripts/test-mobile-native-role-navigation.mjs
python3 scripts/test-mikrotik-service-state-schema.py
node --experimental-strip-types scripts/test-cloud-ip-log-report.mjs
node --experimental-strip-types scripts/test-cloud-ip-log-export.mjs
python3 scripts/test-cloud-ip-log-forwarder.py
python3 scripts/test-oracle-log-readonly-adapter.py
python3 scripts/test-oracle-mikrotik-api-config.py
python3 scripts/test-oracle-host.py
node scripts/test-oracle-host-installer.mjs
node scripts/test-oracle-setup-ui.cjs
python3 scripts/test-olt-collector-contract.py
node scripts/test-router-agent-upgrade.mjs
node scripts/test-command-center-v3.mjs
node scripts/test-release-sha-header.mjs
node scripts/test-customer-audit-legacy.mjs
node scripts/test-billing-pay-prefill.mjs
node scripts/test-bill-advance.mjs
node --experimental-vm-modules scripts/test-staff-list-layout.mjs
node scripts/test-jupiter-reference-ui.mjs
node scripts/test-new-client-reference-fields.mjs
node scripts/test-kyc-document-detection.mjs
node scripts/test-month-end-inactivity.mjs
node scripts/test-client-roster-browser.cjs
npm run build
node scripts/test-worker-navigation.mjs
npm ci --prefix apps/mobile --include=optional --no-audit --no-fund
npm run build:mobile
echo "All configured release checks and ERP/mobile builds passed: $release_sha"
# Workers Builds performs a separate version upload. Do not add wrangler deploy,
# D1 migrations, secret rotation or device/collector operations here.
