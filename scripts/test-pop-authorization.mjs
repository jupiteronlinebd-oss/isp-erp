import assert from "node:assert/strict";
import { canAccessPopSection } from "../app/lib/pop-authorization.server.mjs";

const actor = (role, permissions) => ({ staffId: 1, role, permissions });

assert.equal(canAccessPopSection(null, "list"), false, "unauthenticated request is denied");
assert.equal(canAccessPopSection(undefined, "payments"), false, "missing session is denied");
assert.equal(canAccessPopSection(actor("staff", []), "list"), false, "staff without branch permission is denied");
assert.equal(canAccessPopSection(actor("staff", ["payments.manage"]), "payments"), false,
  "finance permission alone cannot access the POP module");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage"]), "list"), true,
  "branch manager can use non-financial POP sections");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage"]), "funding"), false,
  "branch manager without finance permission cannot use funding");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage", "payments.manage"]), "payments"), true,
  "branch and payment permissions allow payment register access");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage", "billing.manage"]), "settlement"), true,
  "branch and billing permissions allow finance access");
assert.equal(canAccessPopSection(actor("admin", []), "settlement"), true, "admin can use financial sections");
assert.equal(canAccessPopSection(actor("super_admin", []), "payments"), true,
  "super admin can use financial sections");
assert.equal(canAccessPopSection(actor("staff", ["*"]), "funding"), true,
  "explicit wildcard permission is honored");

console.log("PASS: POP authentication and section permission policy");
