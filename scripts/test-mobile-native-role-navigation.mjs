// Regression guard: keep unified native sign-in and permission-gated module access.
// Static checks only: no credentials, network calls, or production database writes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("apps/mobile/src/app/index.tsx", "utf8");
const customer = readFileSync("apps/mobile/src/app/client.tsx", "utf8");
assert.match(source, /login\(\{identifier:\s*identifier\.trim\(\),password\}\)/, "Unified login must send a trimmed ID and the unchanged password to server-side role resolution");
assert.doesNotMatch(source, /setKind\(|setActorKind\(/, "Do not restore a staff/customer role selector");
assert.match(source, /identity\.permissions|permissions\.some|permissions\.includes/, "ERP modules must use assigned permissions");
assert.match(source, /key: 'olt'/, "OLT navigation must remain discoverable");
assert.match(source, /key: 'btrc'/, "BTRC reports navigation must remain discoverable");
assert.match(source, /key: 'reports'/, "Reports navigation must remain discoverable");
assert.match(source, /router\.push\('\/attendance'\)/, "Attendance should remain a native route");
assert.match(source, /<Text style=\{styles\.moduleTitle\}>\{t\(item\.label\)\}<\/Text>/, "Staff module labels must respect the selected language");
assert.match(source, /<Text style=\{styles\.sectionTitle\}>\{t\('Quick actions'\)\}<\/Text>/, "Staff dashboard heading must be translated");
assert.match(source, /'BTRC Reports':'বিটিআরসি রিপোর্ট'/, "Bangla BTRC module translation must remain available");
assert.match(source, /accessibilityRole="button" accessibilityLabel=\{t\(item\.label\)\} accessibilityHint=\{t\(item\.key===\x27hrm\x27/, "Staff module cards must have localized accessible labels and hints");
assert.match(source, /<Text style=\{styles\.featureLabel\}>\{t\(label\)\}<\/Text>/, "Login feature bar labels must follow selected language");
assert.match(source, /'Network':'নেটওয়ার্ক'/, "Bangla network feature label must remain available");
assert.match(source, /if \(identity\?\.kind === 'client'\) router\.replace\('\/client'\)/, "Verified customer sessions must enter the native dashboard directly");
assert.match(customer, /const \{identity,logout\}=useAuth\(\)/, "Native customer dashboard must retain a direct sign-out action");
assert.match(customer, /onPress=\{\(\)=>void signOut\(\)\}/, "Customer sign-out must remain accessible after direct routing");
assert.match(customer, /await logout\(\);router\.replace\('\/'\)/, "Sign-out must clear native session before returning to login");
console.log("Mobile native role/navigation guards passed");
