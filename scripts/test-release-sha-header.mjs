// Release-evidence regression: no production request, no secrets, no D1 writes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync("workers/app.ts", "utf8");
const workflow = readFileSync(".github/workflows/github-ubuntu-deploy.yml", "utf8");

const headerStart = worker.search(/^function securityHeaders\(response: Response(?:, privateReferrer\s*=\s*false)?\): Response \{/m);
const headerEnd = worker.indexOf("function requiredPermission(", headerStart);
assert.ok(headerStart >= 0 && headerEnd > headerStart, "Release evidence must remain inside existing response-header middleware");
const middleware = worker.slice(headerStart, headerEnd);
assert.ok(middleware.includes('X-Jupiter-Release-SHA'), "Header must cover normal protected Worker responses");
assert.ok(middleware.includes("import.meta.env.VITE_JUPITERBD_RELEASE_SHA"), "Worker must use build-time release SHA");
assert.ok(middleware.includes('headers.set("X-Jupiter-Release-SHA", releaseSha)'), "Every secured Worker response must expose exact build SHA");
assert.ok(middleware.includes('if (/^[0-9a-f]{40}$/i.test(releaseSha))'), "Never emit an unknown or malformed release identifier");
assert.ok(workflow.includes('VITE_JUPITERBD_RELEASE_SHA: ${{ github.sha }}'), "GitHub Ubuntu build must embed triggering main commit SHA");
assert.match(workflow, /Deploy Cloudflare Worker \(no D1 migrations\)/, "Release evidence must not enable production database migrations");
assert.ok(workflow.includes("Verify custom-domain release SHA after deploy"), "Production deployment must verify the custom domain");
assert.ok(workflow.includes("EXPECTED_RELEASE_SHA: ${{ github.sha }}"), "Release verifier must compare against the exact commit");
assert.ok(workflow.includes("https://erp.jupiterbd.net/api/dashboard"), "Release verifier must request the custom domain");
assert.ok(workflow.includes("x-jupiter-release-sha:"), "Release verifier must check the response header");
assert.ok(workflow.includes("exit 1"), "Release verifier must fail closed on mismatches");
const triggerBlock = workflow.slice(workflow.indexOf("\non:\n"),workflow.indexOf("\npermissions:"));
assert.match(triggerBlock,/\n  workflow_dispatch:/,"Emergency workflow must remain manually callable");
assert.doesNotMatch(triggerBlock,/\n  (?:push|pull_request|schedule|workflow_run):/,"No automatic competing deploy trigger");
assert.match(workflow,/  deploy:\s*\n    if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/,"Deploy job must be explicitly dispatched on main");
console.log("PASS: immutable Worker release header and manual-only emergency deployment policy");

// The production build may overlap independent gates, but every gate must
// still pass for this exact checkout before the version upload step.
const build = readFileSync("scripts/cloudflare-workers-build.sh", "utf8");
const stages = [
  'export VITE_JUPITERBD_RELEASE_SHA="$release_sha"',
  "setsid bash -Eeuo pipefail -c",
  "npm ci --prefix apps/mobile --include=optional --no-audit --no-fund",
  "npm run lint --prefix apps/mobile",
  "npm run typecheck --prefix apps/mobile",
  "npm run build:web --prefix apps/mobile",
  "npm run test:hrm-weekly-off",
  "node scripts/test-client-roster-browser.cjs",
  "npm run build\n",
  "node scripts/test-worker-navigation.mjs",
  'if wait "$mobile_pid"; then',
  "exit \"$mobile_status\"",
  "node scripts/package-mobile-app.mjs",
  "test -s build/client/mobile-app/index.html",
  "All configured release checks and ERP/mobile builds passed:"
];
let previous = -1;
for (const stage of stages) {
  const at = build.indexOf(stage, previous + 1);
  assert.ok(at > previous, "Release build stage missing/out of order: " + stage);
  previous = at;
}
assert.ok(build.includes("trap cleanup_mobile EXIT"), "Abandoned mobile build must be cleaned up");
assert.ok(build.includes("rm -rf -- apps/mobile/dist\n  npm run build:web"), "Mobile export must be fresh, not a cached build result");
console.log("PASS: parallel mobile build preserves mandatory ERP/browser/mobile gates and packages only after both complete");

// Audit warnings must remain diagnosable without disabling any release checks.
assert.ok(build.includes("timeout 25s npm audit --json --fetch-retries=0 --fetch-timeout=15000"), "Dependency audit request is bounded");
assert.ok(build.includes("Dependency audit evidence: "), "Emit sanitized advisory evidence, not a false pass");
assert.ok(!/^[^#\n]*npm audit fix/m.test(build), "Never automatically force dependency upgrades");
