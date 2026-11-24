"""Overlay only a disposable exact-source candidate copy. Never run against release tree."""
import argparse
import re
from pathlib import Path
import sys

p=argparse.ArgumentParser()
p.add_argument('disposable_copy', type=Path)
p.add_argument('--confirm-disposable-copy',action='store_true',required=True)
a=p.parse_args()
base=a.disposable_copy.resolve()
if (base/'.git').exists():
    sys.exit('Refusing to edit a Git checkout; use a disposable export')
target=base/'apps/mobile/src/lib/api.ts'
if target.resolve()!=target:
    sys.exit('Refusing symlinked API file')
old=target.read_text()
pat=r"^export const ERP_ORIGIN = [^\n]+$"
new,count=re.subn(pat,"export const ERP_ORIGIN = 'https://localhost:8443'; // SYNTHETIC-QA-NOT-FOR-RELEASE",old,flags=re.M)
if count!=1 or new==old or 'erp.jupiterbd.net' in new or 'EXPO_PUBLIC_ERP_ORIGIN' in new:
    sys.exit('Origin contract changed; refusing to create QA overlay')
target.write_text(new)
print('QA-only origin pinned. Do not sign or publish this overlay.')

# Fixed phase markers on the disposable copy only. No location, token, body,
# account identifiers or error strings are ever logged. Do not change auth flow.
auth = base/'apps/mobile/src/auth/auth-context.tsx'
if auth.resolve() != auth:
    sys.exit('Refusing symlinked auth file')
source = auth.read_text()
if 'JUPITER_QA_AUTH ' in source:
    sys.exit('Unexpected existing QA auth markers')
edits = [
    [
        "  const existing = await Location.getForegroundPermissionsAsync();",
        "  console.info('JUPITER_QA_AUTH permission-start');\n  const existing = await Location.getForegroundPermissionsAsync();"
    ],
    [
        "  const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });\n  return { latitude: position.coords.latitude",
        "  console.info('JUPITER_QA_AUTH gps-start');\n  const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });\n  console.info('JUPITER_QA_AUTH gps-returned');\n  return { latitude: position.coords.latitude"
    ],
    [
        "      const location = await locationPayload();",
        "      console.info('JUPITER_QA_AUTH login-start');\n      const location = await locationPayload();"
    ],
    [
        "      await clearMobileSession();\n      if (revision !== sessionRevision.current) return;\n      const response = await apiRequest('/api/mobile/unified-login', {",
        "      console.info('JUPITER_QA_AUTH storage-clear-start');\n      await clearMobileSession();\n      if (revision !== sessionRevision.current) return;\n      console.info('JUPITER_QA_AUTH request-start');\n      const response = await apiRequest('/api/mobile/unified-login', {"
    ],
    [
        "        body: JSON.stringify({ identifier: identifier.trim(), password, ...location }),\n      });",
        "        body: JSON.stringify({ identifier: identifier.trim(), password, ...location }),\n      });\n      console.info('JUPITER_QA_AUTH request-returned');"
    ],
    [
        "      await saveMobileSession(kind, body.mobileToken);",
        "      console.info('JUPITER_QA_AUTH storage-save-start');\n      await saveMobileSession(kind, body.mobileToken);"
    ],
    [
        "        const verifiedIdentity = await loadIdentity(kind);",
        "        console.info('JUPITER_QA_AUTH identity-start');\n        const verifiedIdentity = await loadIdentity(kind);\n        console.info('JUPITER_QA_AUTH identity-returned');"
    ],
    [
        "      // Neither an obsolete failed request nor its UI error may overwrite a",
        "      console.info('JUPITER_QA_AUTH login-failed');\n      // Neither an obsolete failed request nor its UI error may overwrite a"
    ]
]
for before, after in edits:
    if source.count(before) != 1:
        sys.exit('Auth contract changed; refusing to create QA overlay')
    source = source.replace(before, after, 1)
auth.write_text(source)
print('QA-only fixed auth stage markers installed.')
