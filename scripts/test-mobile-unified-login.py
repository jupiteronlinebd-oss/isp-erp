#!/usr/bin/env python3
"""Static regression checks for the mobile role-neutral sign-in contract."""
from pathlib import Path

routes = Path("app/routes.ts").read_text()
handler = Path("app/routes/api.mobile.unified-login.tsx").read_text()
auth = Path("apps/mobile/src/auth/auth-context.tsx").read_text()
home = Path("apps/mobile/src/app/index.tsx").read_text()
api = Path("apps/mobile/src/lib/api.ts").read_text()

assert 'route("api/mobile/unified-login", "routes/api.mobile.unified-login.tsx")' in routes
assert 'if (staff && client)' in handler, "Ambiguous identifiers must not select a role"
assert 'staffLogin' in handler and 'clientLogin' in handler, "Reuse existing audited login handlers"
assert "apiRequest('/api/mobile/unified-login'" in auth
assert "body.kind !== 'staff' && body.kind !== 'client'" in auth
assert 'const verifiedIdentity = await loadIdentity(kind)' in auth
assert 'await clearMobileSession();' in auth.split('const verifiedIdentity = await loadIdentity(kind)', 1)[1].split('throw error;', 1)[0], "Failed identity verification must clear stored token"
assert "value?.kind === 'staff' || value?.kind === 'client'" in api, 'Stored mobile sessions must reject unknown actor kinds'
assert "if (kind !== 'staff' && kind !== 'client')" in api, 'Session writes must validate actor kind'
assert 'await SecureStore.deleteItemAsync(SESSION_KEY); return null;' in api, 'Invalid stored sessions must be removed'
assert 'login({identifier:identifier.trim(),password})' in home, 'Unified login must normalize ID whitespace without modifying password'
assert 'setAccountType(' not in home and 'setLoginType(' not in home
assert 'setRememberMe' not in home and 'Remember me?' not in home, 'Do not advertise a remember-me option without secure persistence semantics'
recovery_modal = Path("apps/mobile/src/components/password-recovery.tsx").read_text()
recovery_transport = Path("apps/mobile/src/lib/staff-recovery.ts").read_text()
assert 'setRecoveryOpen(true)' in home and '<PasswordRecovery language={language}' in home, 'Password recovery must open inside the app'
assert '/api/password-reset/request' in recovery_transport and "channel: 'email'" in recovery_transport, 'Reuse existing staff-only email reset route'
assert "actor !== 'staff'" in recovery_modal and 'Staff recovery does not reset customer accounts.' in recovery_modal and 'সাপোর্টে যোগাযোগ করুন' in recovery_modal, 'Gate staff requests and explain authorized customer support without promising an OTP'
geo_route = Path("app/routes/api.session-location.tsx").read_text()
auth_server = Path("app/lib/auth.server.ts").read_text()
assert 'export function readSessionToken(request:Request)' in auth_server, 'Reuse the same authenticated staff bearer/cookie token parser'
assert 'const verifiedToken=readSessionToken(request);' in geo_route, 'Reuse the authenticated bearer/cookie token parser'
assert 'if(!verifiedToken)return json(' in geo_route, 'Absent token must fail closed before sampling'
assert 'digestHex(verifiedToken)' in geo_route, 'Audit cache key must hash the actual verified session token'
assert 'digestHex(request.headers.get("Cookie")||"")' not in geo_route, 'Cookie-only sampling incorrectly coalesces bearer-token mobile staff'
import subprocess
subprocess.run(["node", "scripts/test-mobile-geofence-audit.mjs"], check=True)
subprocess.run(["node", "--experimental-vm-modules", "scripts/test-mobile-unified-login-runtime.mjs"], check=True)
print("Mobile unified-login and geofence contract checks passed")
