"""Loopback-only HTTPS fixture. Static synthetic identities, no upstream client."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import ssl
from urllib.parse import urlsplit

ORIGIN = 'https://localhost:8443'
PASSWORD = 'Synthetic-only-pass!'
TOKENS = {'staff': '1'*64, 'client': '2'*64}
USERS = {'qa-staff@example.invalid':'staff','QA-CUSTOMER':'client'}
PERMS = ['customers.view','customers.list','network.nms.view','billing.view']
OK = {'success':True}

def dispatch(method, path, headers, data):
    if headers.get('host') != 'localhost:8443':
        return 400, {'error':'Fixture host required'}
    if method == 'POST' and headers.get('origin') != ORIGIN:
        return 403, {'error':'Fixture origin required'}
    if not path.startswith('/') or path.startswith('//'):
        return 400, {'error':'Origin-relative path required'}
    path = urlsplit(path).path
    actor = next((kind for kind, token in TOKENS.items()
                  if headers.get('authorization') == 'Bearer '+token), None)
    if method == 'POST' and path == '/api/mobile/unified-login':
        kind = USERS.get(data.get('identifier')) if isinstance(data.get('identifier'),str) else None
        values = [data.get(key) for key in ('longitude','latitude','accuracy')]
        gps = all(type(v) in (int,float) and math.isfinite(v) for v in values)
        if not kind or data.get('password') != PASSWORD or not gps:
            return 401, {'success':False,'error':'Synthetic login rejected'}
        return 200, dict(OK,kind=kind,mobileToken=TOKENS[kind])
    if method == 'GET' and path == '/api/mobile/display-copy':
        return 200, {'published':{'revision':'','copy':{}}}
    staff = {
      ('GET','/api/mobile/session'):dict(OK,user=dict(staffId=1,name='Synthetic Staff',role='staff'),permissions=PERMS),
      ('GET','/api/session-location'):dict(OK,enforced=False),
      ('POST','/api/session-heartbeat'):OK, ('POST','/api/logout'):OK,
      ('GET','/api/customers'):dict(OK,data=[dict(id=1,name='Synthetic Client',client_code='QA-CUSTOMER')],total=1,page=1,pages=1),
      ('GET','/api/mobile/online-clients'):dict(OK,data=[dict(id=1,name='Synthetic Client',client_code='QA-CUSTOMER',live_status='unknown')],options={},stats={'total':1,'unknown':1},pagination={'page':1,'total':1,'totalPages':1}),
      ('GET','/api/tickets'):dict(OK,data=[]),
      ('GET','/api/invoices'):dict(OK,data=[],total=0,page=1,pages=1),
      ('GET','/api/nms'):dict(OK,devices=[],onus=[],alerts=[]),
    }
    client = {
      ('GET','/api/client/me'):dict(OK,customer=dict(name='Synthetic Client',customerCode='QA-CUSTOMER')),
      ('POST','/api/client/session-heartbeat'):OK, ('POST','/api/client/logout'):OK,
      ('GET','/api/mobile/client'):dict(OK,customer=dict(name='Synthetic Client',customerCode='QA-CUSTOMER'),invoices=[],tickets=[],usage=[],sessions=[],availability=dict(invoices=True,tickets=True,usage=True,sessions=True)),
    }
    key = method,path
    if key in staff or key in client:
        authorized = (actor=='staff' and key in staff) or (actor=='client' and key in client)
        return (200,(staff if actor=='staff' else client)[key]) if authorized else (401,{'error':'Wrong fixture account'})
    return 404, {'error':'Unsupported fixture route'}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def handle_request(self):
        headers={k.lower():v for k,v in self.headers.items()}
        raw_size=headers.get('content-length','0')
        try:
            size=int(raw_size)
            if not 0<=size<=16384 or 'transfer-encoding' in headers: raise ValueError()
            body=json.loads(self.rfile.read(size)) if size else {}
            if not isinstance(body,dict): raise ValueError()
            status,result=dispatch(self.command,self.path,headers,body)
        except (ValueError,OverflowError):
            status,result=400,{'error':'Invalid fixture input'}
        # Fixed synthetic route labels only; never log credentials, bodies,
        # authorization, URLs or GPS values. Distinguish UI/GPS from HTTP failure.
        stage = {
            ('POST','/api/mobile/unified-login'): 'unified-login',
            ('GET','/api/mobile/session'): 'staff-identity',
            ('GET','/api/client/me'): 'customer-identity',
        }.get((self.command,self.path))
        if stage:
            print(f'QA fixture stage={stage} status={status}', flush=True)
        encoded=json.dumps(result).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)
    do_GET=do_POST=handle_request

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--cert',required=True); p.add_argument('--key',required=True)
    a=p.parse_args()
    tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version=ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(a.cert,a.key)
    server=ThreadingHTTPServer(('127.0.0.1',8443),Handler)
    server.socket=tls.wrap_socket(server.socket,server_side=True)
    server.serve_forever()
