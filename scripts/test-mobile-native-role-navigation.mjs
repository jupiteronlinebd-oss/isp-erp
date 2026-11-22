// Regression guard: keep unified native sign-in and permission-gated module access.
// Static checks only: no credentials, network calls, or production database writes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("apps/mobile/src/app/index.tsx", "utf8");
assert.match(source, /login\(\{identifier:\s*identifier\.trim\(\),password\}\)/, "Unified login must send a trimmed ID and the unchanged password to server-side role resolution");
assert.doesNotMatch(source, /setKind\(|setActorKind\(/, "Do not restore a staff/customer role selector");
assert.match(source, /identity\.permissions|permissions\.some|permissions\.includes/, "ERP modules must use assigned permissions");
assert.match(source, /key: 'olt'/, "OLT navigation must remain discoverable");
assert.match(source, /key: 'btrc'/, "BTRC reports navigation must remain discoverable");
assert.match(source, /key: 'reports'/, "Reports navigation must remain discoverable");
assert.match(source, /router\.push\('\/attendance'\)/, "Attendance should remain a native route");
console.log("Mobile native role/navigation guards passed");
