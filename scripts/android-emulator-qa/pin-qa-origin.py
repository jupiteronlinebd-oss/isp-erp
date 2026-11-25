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
        "  console.info('JUPITER_QA_AUTH gps-start');\n  // Record only fixed provider flags and known error categories. No coordinates or messages.\n  void Location.getProviderStatusAsync().then(status => {\n    console.info(status.locationServicesEnabled ? 'JUPITER_QA_AUTH location-services-on' : 'JUPITER_QA_AUTH location-services-off');\n    console.info(status.gpsAvailable === true ? 'JUPITER_QA_AUTH gps-provider-on' : status.gpsAvailable === false ? 'JUPITER_QA_AUTH gps-provider-off' : 'JUPITER_QA_AUTH gps-provider-unknown');\n    console.info(status.networkAvailable === true ? 'JUPITER_QA_AUTH network-provider-on' : status.networkAvailable === false ? 'JUPITER_QA_AUTH network-provider-off' : 'JUPITER_QA_AUTH network-provider-unknown');\n  }).catch(() => console.info('JUPITER_QA_AUTH provider-status-failed'));\n  // QA experiment: the offline guest has a synthetic GNSS fix, not network positioning.\n  const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch((failure: unknown) => {\n    const code = typeof failure === 'object' && failure !== null && 'code' in failure ? failure.code : null;\n    const category = code === 'ERR_LOCATION_SETTINGS_UNSATISFIED' ? 'gps-settings-unsatisfied'\n      : code === 'ERR_LOCATION_UNAVAILABLE' || code === 'ERR_CURRENT_LOCATION_IS_UNAVAILABLE' ? 'gps-location-unavailable'\n      : code === 'ERR_LOCATION_REQUEST_REJECTED' ? 'gps-native-request-rejected'\n      : code === 'ERR_LOCATION_REQUEST_CANCELLED' ? 'gps-native-request-cancelled'\n      : code === 'ERR_LOCATION_UNAUTHORIZED' ? 'gps-native-unauthorized'\n      : code === 'ERR_LOCATION_UNKNOWN' ? 'gps-native-unknown'\n      : code === 'ERR_LOCATION_TIMEOUT' ? 'gps-timeout'\n      : code === 'ERR_LOCATION_REQUEST_DENIED' ? 'gps-request-denied'\n      : code === 'ERR_LOCATION_SERVICES_DISABLED' ? 'gps-services-disabled'\n      : 'gps-rejected-other';\n    console.info('JUPITER_QA_AUTH ' + category);\n    throw failure;\n  });\n  console.info('JUPITER_QA_AUTH gps-returned');\n  return { latitude: position.coords.latitude"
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
print('QA-only fixed auth stage markers installed; login accuracy experiment: High (release source unchanged).')
