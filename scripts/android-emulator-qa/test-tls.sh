#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
d="$(mktemp -d)"; pid=
trap 'if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi; rm -rf "$d"' EXIT
openssl req -newkey rsa:2048 -x509 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout "$d/key.pem" -out "$d/cert.pem" >/dev/null 2>&1
python3 fixture.py --key "$d/key.pem" --cert "$d/cert.pem" > "$d/results" 2>&1 &
pid=$!
for (( i=0; i<20; i++ )); do
  if grep -q -E '.' "$d/results"; then cat "$d/results" >&2; exit 1; fi
  if curl --noproxy '*' --cacert "$d/cert.pem" --max-time 2 -fs https://localhost:8443/api/mobile/display-copy >/dev/null; then break; fi
  sleep .25
done
kill -0 "$pid"
python3 - "$d/cert.pem" <<'PY'
import http.client,json,ssl,sys
ctx=ssl.create_default_context(cafile=sys.argv[1])
c=http.client.HTTPSConnection('localhost',8443,context=ctx,timeout=5)
data=json.dumps(dict(identifier='QA-CUSTOMER',password='Synthetic-only-pass!',latitude=23,longitude=90,accuracy=15))
headers={'Origin':'https://localhost:8443','Content-Type':'application/json'}
c.request('POST','/api/mobile/unified-login',data,headers)
r=c.getresponse(); assert r.status==200; token=json.load(r)['mobileToken']
c.request('GET','/api/client/me',headers={'Authorization':'Bearer '+token})
r=c.getresponse(); assert r.status==200; assert json.load(r)['customer']['customerCode']=='QA-CUSTOMER'
c.request('GET','/api/mobile/session',headers={'Authorization':'Bearer '+token})
r=c.getresponse(); assert r.status==401; r.read()
PY
