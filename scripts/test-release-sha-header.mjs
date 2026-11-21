// Release-evidence regression: no production request, no secrets, no D1 writes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync("workers/app.ts", "utf8");
const workflow = readFileSync(".github/workflows/github-ubuntu-deploy.yml", "utf8");

assert.ok(worker.includes("import.meta.env.VITE_JUPITERBD_RELEASE_SHA"), "Worker must use build-time release SHA");
assert.ok(worker.includes('headers.set("X-Jupiter-Release-SHA", releaseSha)'), "Every secured Worker response must expose exact build SHA");
assert.ok(worker.includes('if (/^[0-9a-f]{40}$/i.test(releaseSha))'), "Never emit an unknown or malformed release identifier");
assert.ok(workflow.includes('VITE_JUPITERBD_RELEASE_SHA: ${{ github.sha }}'), "GitHub Ubuntu build must embed triggering main commit SHA");
assert.match(workflow, /Deploy Cloudflare Worker \(no D1 migrations\)/, "Release evidence must not enable production database migrations");
console.log("PASS: immutable Worker release header is configured without database or token changes");
