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
# Record bounded advisory evidence for the installed dependency graph. This is
# diagnostic only: an existing moderate warning must not be misrepresented as
# a passed audit, nor trigger a breaking automatic upgrade. No secrets or raw
# registry errors are logged. Keep the original mandatory test/build gates.
audit_report="$(mktemp)"
if timeout 25s npm audit --json --fetch-retries=0 --fetch-timeout=15000 >"$audit_report" 2>/dev/null; then
  audit_exit=0
else
  audit_exit=$?
fi
node --input-type=commonjs - "$audit_report" "$audit_exit" <<'AUDIT_SUMMARY'
const fs = require('node:fs');
const path = require('node:path');
const [file, exitCode] = process.argv.slice(2);
try {
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!report || report.error || !report.vulnerabilities || !report.metadata?.vulnerabilities) throw Error('unavailable');
  const severities = ['info', 'low', 'moderate', 'high', 'critical', 'total'];
  const counts = Object.fromEntries(severities.map(s => [s, Number(report.metadata.vulnerabilities[s]) || 0]));
  const validName = s => typeof s === 'string' && /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(s) && s.length <= 214;
  const cleanRange = s => typeof s === 'string' && /^[0-9A-Za-z.^~<>=|+* -]{1,150}$/.test(s) ? s : null;
  const entries = Object.entries(report.vulnerabilities).filter(([name, v]) => validName(name) && v && typeof v === 'object');
  const packages = entries.slice(0, 100).map(([name, v]) => ({
    name, severity: severities.slice(0, -1).includes(v.severity) ? v.severity : 'unknown',
    range: cleanRange(v.range), direct: v.isDirect === true,
    installedVersions: [...new Set((Array.isArray(v.nodes) ? v.nodes : []).slice(0, 100).flatMap(node => {
      if (typeof node !== 'string' || !/^(?:node_modules\/(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+\/)*node_modules\/(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(node) || node.split('/').some(s => s === '.' || s === '..')) return [];
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(node, 'package.json'), 'utf8'));
        return pkg.name === name && typeof pkg.version === 'string' && /^[0-9A-Za-z.+-]{1,80}$/.test(pkg.version) ? [pkg.version] : [];
      } catch { return []; }
    }))],
    advisories: (Array.isArray(v.via) ? v.via : []).slice(0, 20).flatMap(a => {
      if (validName(a)) return [{ through: a }];
      if (!a || typeof a !== 'object') return [];
      const advisory = typeof a.url === 'string' ? a.url.match(/^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9-]{14})$/i)?.[1] : null;
      return [{ id: Number.isSafeInteger(a.source) ? a.source : null, ghsa: advisory || null, range: cleanRange(a.range) }];
    }),
    fix: v.fixAvailable === true ? 'available' : v.fixAvailable && validName(v.fixAvailable.name) ? {
      name: v.fixAvailable.name, version: cleanRange(v.fixAvailable.version), major: v.fixAvailable.isSemVerMajor === true
    } : 'not_reported'
  }));
  console.log('Dependency audit evidence: ' + JSON.stringify({ status: 'reported', exitCode: Number(exitCode), counts, packages, truncated: entries.length > 100 }));
} catch {
  console.log('Dependency audit evidence: unavailable (no advisory details; exit ' + Number(exitCode) + ')');
}
AUDIT_SUMMARY
rm -f -- "$audit_report"
# Managed Workers Builds cannot sudo/su to install OS packages.
# Download the pinned headless browser as the current user; keep the browser test mandatory.
npx playwright install --only-shell chromium

# Start the independent mobile pipeline while the mandatory ERP/Chromium
# suite runs. Expo writes only apps/mobile/dist; packaging into build/client
# must wait for BOTH the ERP build and a successful mobile export.
# A failed/cancelled gate cannot proceed to Workers version upload.
mobile_pid=""
cleanup_mobile() {
  if [[ -n "$mobile_pid" ]]; then
    # The dedicated session owns only the mobile build subprocess tree.
    kill -TERM -- "-$mobile_pid" 2>/dev/null || true
    wait "$mobile_pid" 2>/dev/null || true
  fi
}
trap cleanup_mobile EXIT
command -v setsid >/dev/null
echo "Starting independent mobile dependency, lint, typecheck and web export: $release_sha"
setsid bash -Eeuo pipefail -c '
  release_sha="$1"
  npm ci --prefix apps/mobile --include=optional --no-audit --no-fund
  export NODE_PATH="$PWD/apps/mobile/node_modules${NODE_PATH:+:$NODE_PATH}"
  node scripts/test-mobile-auth-runtime.mjs
  node scripts/test-mobile-storage-serial.mjs
  node scripts/test-mobile-native-role-navigation.mjs
  npm run lint --prefix apps/mobile
  npm run typecheck --prefix apps/mobile
  # Reuse the existing mobile validation helper exactly once, after npm ci.
  # It includes the Ruby/APK guard, published menu and nonempty Android JS
  # export gates; no signed APK or production activation is implied.
  bash scripts/validate-mobile-cloudflare.sh "$release_sha"
  # Never package a cached/stale Expo export after a failed build.
  rm -rf -- apps/mobile/dist
  npm run build:web --prefix apps/mobile
  test -s apps/mobile/dist/index.html
' _ "$release_sha" &
mobile_pid=$!

npm run test:hrm-weekly-off
npm run test:hrm-attendance-payroll
node --experimental-sqlite scripts/test-wholesale-bandwidth.mjs
node --experimental-sqlite scripts/test-upstream-vendor-directory.mjs
node --experimental-sqlite scripts/test-pop-finance.mjs
node --experimental-sqlite scripts/test-pop-bandwidth-pool.mjs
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
node scripts/test-payment-credential-vault.mjs
node scripts/test-universal-biller.mjs
node scripts/test-payment-mfs-evidence.mjs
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
node --experimental-strip-types scripts/test-billing-mac-lock.mjs
node scripts/test-connection-duration-clock.mjs
node scripts/test-daily-billing-preflight.mjs
node scripts/test-system-health.mjs
# Existing synthetic backup workflow gates; never access production buckets.
node scripts/test-backup-d1-export.mjs
node scripts/test-backup-isolated.mjs
node scripts/test-backup-d1-verify.mjs
node scripts/test-btrc-ha-kit.mjs
node scripts/test-dnsb-collector-policy.mjs
node scripts/test-btrc-accounting-source-status.mjs
python3 scripts/test-client-billing-date-modes.py
node --experimental-sqlite --experimental-strip-types scripts/test-activation-invoices.mjs
python3 scripts/test-nms-onu-pppoe-mapping.py
node --experimental-vm-modules scripts/test-staff-api-scope.mjs
node --experimental-vm-modules scripts/test-dashboard-scope.mjs
node --experimental-vm-modules scripts/test-billing-list-scope.mjs
node scripts/test-sms-preview.mjs
node scripts/test-sms-dispatch.mjs
node scripts/test-geofence-alert-sessions.mjs
node scripts/test-session-location-guard.mjs
node scripts/test-network-inventory-ssr.cjs
node scripts/test-network-location.cjs
node scripts/test-ipam-router-map.cjs
node scripts/test-route-error-boundary.cjs
node scripts/test-erp-search-scope.mjs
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
node scripts/test-invoice-delivery-status.mjs
node scripts/test-invoice-whatsapp.mjs
python3 scripts/test-daily-collection-branch-scope.py
node scripts/test-nms-ingest-body.mjs
python3 scripts/test-nms-runtime-schema.py
python3 scripts/test-mobile-unified-login.py
node scripts/test-tenant-business-boundaries.mjs
node scripts/test-tenant-installation-preflight.mjs
node scripts/test-tenant-stage-config.mjs
node scripts/test-mobile-client-optional-data.mjs
node apps/control-plane/test-entitlements.mjs
python3 apps/control-plane/test_registry.py
node apps/control-plane/test-worker.mjs
node apps/control-plane/test-white-label-android-plan.mjs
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
node scripts/test-mikrotik-discovery-cascade.cjs
node scripts/test-command-center-v3.mjs
node scripts/test-release-sha-header.mjs
node scripts/test-customer-audit-legacy.mjs
node scripts/test-billing-pay-prefill.mjs
node scripts/test-collection-pending-delete.cjs
node scripts/test-bill-advance.mjs
node --experimental-vm-modules scripts/test-staff-list-layout.mjs
node scripts/test-jupiter-reference-ui.mjs
node scripts/test-new-client-reference-fields.mjs
node scripts/test-kyc-document-detection.mjs
node --experimental-strip-types scripts/test-customer-age.mjs
node scripts/test-month-end-inactivity.mjs
# Cloudflare Ubuntu 24.04 has no root access and omits Chromium shared libraries.
# Fetch authenticated Ubuntu packages into a temporary user-owned directory.
# Do not install host packages, relax APT authentication, or skip visual tests.
(
  set -Eeuo pipefail
  . /etc/os-release
  if [[ "$ID" != ubuntu || "$VERSION_ID" != 24.04 || "$(dpkg --print-architecture)" != amd64 ]]; then
    echo "Unsupported Workers Builds browser environment; review rootless dependencies." >&2
    exit 1
  fi
  browser_deps="$(mktemp -d)"
  trap 'rm -rf -- "$browser_deps"' EXIT
  mkdir -p "$browser_deps"/{lists/partial,archives/partial,downloads,root,empty-conf.d,font-cache}
  test -r /usr/share/keyrings/ubuntu-archive-keyring.gpg
  cat > "$browser_deps/sources.list" <<'APT_SOURCES'
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble main universe
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble-updates main universe
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://security.ubuntu.com/ubuntu noble-security main universe
APT_SOURCES
  cat > "$browser_deps/apt.conf" <<APT_CONFIG_EOF
Dir::Etc::main "/dev/null";
Dir::Etc::parts "$browser_deps/empty-conf.d";
Dir::Etc::sourcelist "$browser_deps/sources.list";
Dir::Etc::sourceparts "-";
Dir::State::lists "$browser_deps/lists";
Dir::Cache::archives "$browser_deps/archives";
Dir::Cache::pkgcache "";
Dir::Cache::srcpkgcache "";
Acquire::Languages "none";
Acquire::Retries "2";
APT::Update::Error-Mode "any";
Debug::NoLocking "true";
APT_CONFIG_EOF
  export APT_CONFIG="$browser_deps/apt.conf"
  export LC_ALL=C
  echo "Resolving rootless Chromium runtime libraries from signed Ubuntu repositories"
  apt-get update
  chromium_packages=(
    libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64
    libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64
    libnspr4 libnss3 libpango-1.0-0 libx11-6 libx11-xcb1 libxcb1
    libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2
    libfontconfig1 libfreetype6 fonts-liberation fonts-noto-core fonts-noto-color-emoji
  )
  apt-get -s --no-install-recommends install "${chromium_packages[@]}" > "$browser_deps/plan"
  if grep -q '^Remv ' "$browser_deps/plan"; then
    echo "Refusing a Chromium dependency plan that requires package removal" >&2
    exit 1
  fi
  # Use the resolved dependency closure and exact versions from signed APT indexes.
  mapfile -t browser_packages < <(awk '/^Inst / { for (i=3;i<=NF;i++) if (substr($i,1,1)=="(") { print $2 "=" substr($i,2); break } }' "$browser_deps/plan")
  for package in "${browser_packages[@]}"; do
    if [[ ! "$package" =~ ^[a-z0-9][a-z0-9+.-]*(:amd64)?=[a-zA-Z0-9.+:~_-]+$ ]]; then
      echo "Invalid APT package selection; refusing to proceed" >&2; exit 1
    fi
    case "${package%%=*}" in
      libc6|libc6:*|libc-bin|libc-bin:*|libgcc-s1|libgcc-s1:*|libstdc++6|libstdc++6:*)
        echo "Refusing to overlay a core system runtime library" >&2; exit 1 ;;
    esac
  done
  if ((${#browser_packages[@]})); then
    (cd "$browser_deps/downloads" && apt-get download "${browser_packages[@]}")
    for package_file in "$browser_deps"/downloads/*.deb; do
      dpkg-deb -x "$package_file" "$browser_deps/root"
    done
  fi
  # Only the synthetic browser test receives these local libraries and fonts.
  export LD_LIBRARY_PATH="$browser_deps/root/usr/lib/x86_64-linux-gnu:$browser_deps/root/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  cat > "$browser_deps/fonts.conf" <<FONTCONFIG_EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>/usr/share/fonts</dir>
  <dir>$browser_deps/root/usr/share/fonts</dir>
  <cachedir>$browser_deps/font-cache</cachedir>
</fontconfig>
FONTCONFIG_EOF
  export FONTCONFIG_FILE="$browser_deps/fonts.conf"
  echo "Running mandatory Chromium visual regression with user-space libraries"
  node scripts/test-client-roster-browser.cjs
  node scripts/test-mobile-roster-dialog-layout.cjs
)
echo "Checking full ERP TypeScript compilation for $release_sha"
npx --no-install react-router typegen
npx --no-install tsc --noEmit
npm run build
node scripts/test-worker-navigation.mjs
echo "Waiting for successful exact-release mobile lint/typecheck/export: $release_sha"
if wait "$mobile_pid"; then
  mobile_pid=""
else
  mobile_status=$?
  mobile_pid=""
  echo "Mobile pipeline failed (exit $mobile_status); refusing version upload." >&2
  exit "$mobile_status"
fi
# Only copy the freshly built mobile web export after Vite finished writing
# build/client. Keep all original build:mobile gates and packaging order.
node scripts/package-mobile-app.mjs
test -s build/client/mobile-app/index.html
npx --no-install wrangler deploy --dry-run
echo "All configured release checks and ERP/mobile builds passed: $release_sha"
# Workers Builds performs a separate version upload. Do not add wrangler deploy,
# D1 migrations, secret rotation or device/collector operations here.
