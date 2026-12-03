"""Real generated tunnel imports and handshakes on two disposable RouterOS CHRs.

Reuses the existing bounded serial/factory-image harness. All fixture keys,
certificates, addresses and traffic are isolated and temporary. This proves the
RouterOS client generator and exact one-line HTTPS trust bootstrap. The default
client is the verified v7 factory image; --client-image-v6 explicitly adds a
pristine v6.49 client run. Neither path installs a production VPN provisioner.
"""
import argparse
import functools
import hashlib
import hmac
import http.server
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import subprocess
import tempfile
import threading
import time

spec=importlib.util.spec_from_file_location("native_fixture",Path(__file__).with_name("test-mikrotik-native-chr.py"))
native=importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


def marker(guest,expression):
    result=guest.command(':put ("VALUE:" . '+expression+')')
    found=re.search(r"(?m)^VALUE:([^\n]+)$",result)
    assert found,"Missing native fixture value"
    return found.group(1).strip()


def certificate(directory,name,usage,*,ca="ca",hostname=None):
    hostname=hostname or ("vpn.fixture.invalid" if name=="server" else "Tunnel fixture client")
    native.run("openssl","req","-new","-newkey","rsa:2048","-nodes","-keyout",str(directory/(name+".key")),
               "-out",str(directory/(name+".csr")),"-subj","/CN="+hostname)
    (directory/(name+".ext")).write_text("basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage="+usage+"\n"+
        ("subjectAltName=DNS:"+hostname+"\n" if usage=="serverAuth" else ""))
    native.run("openssl","x509","-req","-in",str(directory/(name+".csr")),"-CA",str(directory/(ca+".crt")),"-CAkey",str(directory/(ca+".key")),
               "-CAcreateserial","-out",str(directory/(name+".crt")),"-days","2","-sha256","-extfile",str(directory/(name+".ext")))


def public_trust(path):
    pem=path.read_text()
    der=ssl.PEM_cert_to_DER_cert(pem)
    return {"certificates":[{"pem":pem,"sha256":hashlib.sha256(der).hexdigest()}]}


class BootstrapGuest(native.Guest):
    """Keep the original bounded transport; permit only the requested test major."""
    def login(self,password,major=7):
        guest=self.process;guest.expect(r"(?i)login:");guest.send("admin+ct\r");guest.expect(r"(?i)password:");guest.send("\r")
        for _ in range(10):
            step=guest.expect([self.prompt,r"(?i)\[y/n\]",r"(?i)(?:new|repeat)[^\r\n]*password\s*[:>]",r"(?i)press enter"])
            if step==0:
                break
            guest.send(("n" if step==1 else password if step==2 else "")+"\r")
        else:
            raise AssertionError("Disposable CHR did not finish initial setup")
        self.command('/user set [find where name="admin"] password="'+password+'"',sensitive=True)
        version=self.command(':put [/system resource get version]')
        found=re.search(r"(?m)^([67]\.[0-9.]+)(?:\s|$)",version)
        assert found and (found.group(1)=="7.24.5" if major==7 else found.group(1).startswith("6.49.")),"Unexpected pristine CHR client version"
        self.version=found.group(1)


class TicketFiles(http.server.BaseHTTPRequestHandler):
    """Isolated verified HTTPS single-use download; never logs bearer tickets."""
    def log_message(self,*_args):
        pass

    def do_GET(self):
        if self.headers.get("Host") not in ("erp.fixture.invalid","erp.fixture.invalid:443"):
            self.send_error(404);return
        authorization=self.headers.get("Authorization","")
        with self.server.ticket_lock:
            found=next((item for item in self.server.tickets if item["path"]==self.path and hmac.compare_digest(authorization,"Bearer "+item["token"])),None)
            if not found or found.get("used"):
                self.send_error(401);return
            found["used"]=True
            data=(self.server.directory/found["body"]).read_bytes()
            self.server.redeemed.append(self.path)
        self.send_response(200);self.send_header("Content-Type","text/plain; charset=utf-8");self.send_header("Cache-Control","private, no-store")
        self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)


def exact_command(guest,path,expect_failure=False):
    """Stage the exact copied line out-of-band, avoiding the UART paste limit.

    No HTTP download obtains this command or its CA. Importing the identical
    single line tests the real RouterOS parser and its first verified HTTPS
    request; it does not claim interactive terminal paste-length validation.
    """
    source=path.read_text().rstrip("\n")
    assert source.isascii() and "\n" not in source and "\r" not in source and len(source)<=24576
    name="qa-command.txt"
    assert marker(guest,'[:len [/file find where name="'+name+'"]]')=='0'
    guest.command('/file print file='+name);guest.command(':delay 2s')
    try:
        guest.command('/file set [find where name="'+name+'"] contents=""')
        for offset in range(0,len(source),48):
            chunk=source[offset:offset+48].replace('\\','\\\\').replace('"','\\"').replace('$','\\$')
            guest.command('/file set [find where name="'+name+'"] contents=([/file get [find where name="'+name+'"] contents] . "'+chunk+'")',sensitive=True)
        assert marker(guest,'[:len [/file get [find where name="'+name+'"] contents]]')==str(len(source)),"Exact copied command was truncated by the native file API"
        try:
            result=guest.command('/import file-name='+name,sensitive=True)
        except AssertionError:
            if expect_failure:
                return
            raise AssertionError("Exact trust-bootstrap command was rejected; no command or bearer data is logged") from None
        assert not expect_failure,"A mismatched or replayed command must fail"
        assert "configuration applied" in result.lower(),"Exact command did not apply its authenticated installer"
    finally:
        guest.command('/file remove [find where name="'+name+'"]')


def run_import(guest,name,expect_failure=False):
    guest.fetch(name)
    try:
        result=guest.command('/import file-name='+name,sensitive=True)
    except AssertionError:
        if expect_failure:
            return
        raw=guest.ansi.sub("",guest.process.before).replace("\r","")
        # A RouterOS import may echo the offending source. Print only a bounded
        # diagnostic category/position, never the configuration or credentials.
        detail=re.findall(r"(?im)^(?:script error:|syntax error|failure:|expected end of command|bad command name|input does not match|error:).*$",raw)
        safe=" ".join(detail)[-200:]
        safe=re.sub(r'"[^"\n]*"', '"[redacted]"',safe)
        raise AssertionError("Generated "+name+" rejected: "+safe) from None
    assert not expect_failure,"Mismatched hardware/version installer must be rejected"
    assert "configuration applied" in result.lower(),"RouterOS did not confirm the configuration import"


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",type=Path)
    parser.add_argument("--client-image-v6",type=Path,help="Explicit pristine v6.49 client image; the VPN gateway remains the verified v7 image")
    parser.add_argument("--qemu",default="qemu-system-x86_64")
    parser.add_argument("--qemu-img",default="qemu-img")
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    repository=Path(__file__).resolve().parents[1]
    guests=[]
    with tempfile.TemporaryDirectory(prefix="jos-tunnel-chr-") as temporary:
        directory=Path(temporary);os.chmod(directory,0o700)
        image=native.isolated_image(directory,args.image,args.qemu_img)
        client_image=image;client_major=6 if args.client_image_v6 else 7
        if args.client_image_v6:
            client_directory=directory/'v6';client_directory.mkdir(mode=0o700)
            client_image=native.isolated_image(client_directory,args.client_image_v6,args.qemu_img)
        for ca,label in (("ca","Isolated tunnel fixture CA"),("erp-ca","Isolated ERP bootstrap CA")):
            native.run("openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","2","-sha256","-keyout",str(directory/(ca+".key")),
                       "-out",str(directory/(ca+".crt")),"-subj","/CN="+label)
        certificate(directory,"server","serverAuth");certificate(directory,"client","clientAuth")
        certificate(directory,"erp-server","serverAuth",ca="erp-ca",hostname="erp.fixture.invalid")
        server=http.server.ThreadingHTTPServer(("127.0.0.1",0),functools.partial(native.Files,directory=str(directory)))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        https=http.server.ThreadingHTTPServer(("127.0.0.1",0),TicketFiles)
        https.directory=directory;https.tickets=[];https.redeemed=[];https.ticket_lock=threading.Lock()
        context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.minimum_version=ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(str(directory/'erp-server.crt'),str(directory/'erp-server.key'))
        https.socket=context.wrap_socket(https.socket,server_side=True)
        threading.Thread(target=https.serve_forever,daemon=True).start()
        link=native.free_port()
        nic="user,id=management,restrict=on,guestfwd=tcp:10.0.2.100:80-cmd:/usr/bin/nc 127.0.0.1 "+str(server.server_port)
        nic+=",guestfwd=tcp:10.0.2.100:443-cmd:/usr/bin/nc 127.0.0.1 "+str(https.server_port)
        password=secrets.token_urlsafe(18);ipsec=secrets.token_urlsafe(24)
        try:
            print("START disposable RouterOS v7 gateway and v"+str(client_major)+" client for tunnel verification",flush=True)
            gateway=native.Guest(args.qemu,image,nic,f"socket,id=pppoe,listen=127.0.0.1:{link}","11");guests.append(gateway);gateway.login(secrets.token_urlsafe(18))
            client=BootstrapGuest(args.qemu,client_image,nic,f"socket,id=pppoe,connect=127.0.0.1:{link}","12");guests.append(client);client.login(secrets.token_urlsafe(18),client_major)
            for guest,label,private in ((gateway,"Tunnel-Gateway-Fixture","198.18.7.1"),(client,"Tunnel-Client-Fixture","198.18.7.2")):
                guest.command('/system identity set name='+label)
                guest.command('/ip address add address=10.0.2.19/24 interface=ether1')
                guest.command('/ip address add address='+private+'/24 interface=ether2')
            gateway.fetch('ca.crt');gateway.command('/certificate import file-name=ca.crt passphrase=""')
            gateway.command('/certificate set [find where common-name="Isolated tunnel fixture CA"] trusted=yes')
            for extension in ('crt','key'):
                gateway.fetch('server.'+extension);gateway.command('/certificate import file-name=server.'+extension+' passphrase=""')
            gateway.command('/certificate set [find where common-name="vpn.fixture.invalid"] name=fixture-server trusted=yes')
            client.command('/ip dns static add name=vpn.fixture.invalid address=198.18.7.1')
            client.command('/ip dns static add name=erp.fixture.invalid address=10.0.2.100')
            assert marker(client,'[:len [/certificate find]]')=='0',"Clean-router bootstrap requires an empty user certificate store"
            for name in ('jos-erp-router-agent','jos-erp-telemetry-heartbeat'):
                client.command('/system script add name='+name+' source=":return" policy=read')
                client.command('/system scheduler add name='+name+' on-event="/system script run '+name+'" interval=1d disabled=yes')
            gateway.command('/interface wireguard add name=fixture-server-wg listen-port=51820')
            gateway.command('/ip address add address=10.77.20.1/24 interface=fixture-server-wg')
            server_public=marker(gateway,'[/interface wireguard get [find where name="fixture-server-wg"] public-key]')
            system_id=marker(client,'[/system license get system-id]')
            fixture={"endpoint":"vpn.fixture.invalid","origin":"https://erp.fixture.invalid","pool":{"cidr":"10.77.20.0/24","gateway":"10.77.20.1"},"serverPublicKey":server_public,
                     "clientMajor":client_major,"password":password,"ipsecSecret":ipsec,"identity":{"kind":"system-id","value":system_id,"version":client.version},
                     "installerTrust":public_trust(directory/'erp-ca.crt'),"serverTrust":public_trust(directory/'ca.crt')}
            config=directory/'generator.json';config.write_text(json.dumps(fixture));os.chmod(config,0o600)
            subprocess.run(['node',str(repository/'scripts/fixtures/mikrotik-tunnel-chr.cjs'),str(config),str(directory)],cwd=repository,check=True,timeout=30)
            https.tickets=json.loads((directory/'tickets.json').read_text())
            public=(directory/'wg-public.txt').read_text()
            gateway.command('/interface wireguard peers add interface=fixture-server-wg public-key="'+public+'" allowed-address=10.77.20.2/32')
            gateway.command('/ppp profile add name=fixture-tunnel-profile local-address=10.77.20.1 use-encryption=required')
            for offset,protocol in enumerate(('l2tp','sstp','openvpn')):
                service='ovpn' if protocol=='openvpn' else protocol
                gateway.command('/ppp secret add name=fixture-'+protocol+' password="'+password+'" service='+service+' profile=fixture-tunnel-profile remote-address=10.77.20.'+str(offset+3),sensitive=True)
            gateway.command('/interface l2tp-server server set enabled=yes default-profile=fixture-tunnel-profile authentication=mschap2')
            gateway.command('/interface l2tp-server server set use-ipsec=required ipsec-secret="'+ipsec+'"',sensitive=True)
            gateway.command('/interface sstp-server server set enabled=yes certificate=fixture-server default-profile=fixture-tunnel-profile authentication=mschap2')
            gateway.command('/interface sstp-server server set verify-client-certificate=no tls-version=only-1.2')
            gateway.command('/interface ovpn-server server add name=fixture-ovpn disabled=no certificate=fixture-server default-profile=fixture-tunnel-profile protocol=tcp')
            auth='sha1' if client_major==6 else 'sha256'
            gateway.command('/interface ovpn-server server set [find where name=fixture-ovpn] require-client-certificate=no auth='+auth+' cipher=aes256-cbc tls-version=only-1.2')
            print("READY isolated VPN servers; executing exact one-line bootstrap with an empty certificate store",flush=True)
            # Hardware mismatch must abort before creating any interface.
            run_import(client,'foreign.rsc',expect_failure=True)
            assert marker(client,'[:len [/interface find where name="fixture-wireguard"]]')=='0'
            exact_command(client,directory/'foreign-command.rsc',expect_failure=True)
            if client_major==6:
                exact_command(client,directory/'bootstrap-wireguard-command.rsc',expect_failure=True)
                exact_command(client,directory/'bootstrap-modern-only-command.rsc',expect_failure=True)
            assert not https.redeemed and marker(client,'[:len [/certificate find]]')=='0',"Identity/version rejection must precede CA writes and HTTPS fetch"
            exact_command(client,directory/'bootstrap-sstp-command.rsc')
            assert https.redeemed==['/api/mikrotik/tunnel-install/3']
            assert marker(client,'[:len [/certificate find]]')=='2',"Exact command must import the separate ERP and VPN CAs itself"
            preserved=[]
            for bundle in (fixture['installerTrust'],fixture['serverTrust']):
                fingerprint=bundle['certificates'][0]['sha256']
                preserved.append((fingerprint,marker(client,'[/certificate get [find where fingerprint="'+fingerprint+'"] name]')))
                assert marker(client,'[/certificate get [find where fingerprint="'+fingerprint+'"] trusted]')=='true'
            exact_command(client,directory/'bootstrap-sstp-command.rsc',expect_failure=True)
            assert len(https.redeemed)==1,"The exact one-line's HTTPS bearer is single use"
            exact_command(client,directory/'bootstrap-openvpn-command.rsc')
            assert marker(client,'[/interface ovpn-client get [find where name="fixture-openvpn"] certificate]')=='none'
            bootstrap_verified=False;deadline=time.monotonic()+90
            while time.monotonic()<deadline:
                if all(marker(client,'[/interface get [find where name="fixture-'+protocol+'"] running]')=='true' and
                       marker(client,'[/ping address=10.77.20.1 interface=fixture-'+protocol+' count=1]')=='1' for protocol in ('sstp','openvpn')):
                    bootstrap_verified=True;break
                time.sleep(1)
            assert bootstrap_verified,"Clean-router exact commands did not establish real SSTP and password-TLS OpenVPN tunnels"
            print('VERIFIED clean certificate store -> exact command -> verified HTTPS -> strict SSTP/OpenVPN private tunnel ping',flush=True)
            if client_major==7:
                exact_command(client,directory/'bootstrap-wireguard-command.rsc')
                assert marker(client,'[:len [/interface find where name="fixture-wireguard"]]')=='1'
            # The selected-certificate regression is a separate later case. It
            # cannot supply any trust prerequisite to the clean-router tests.
            for extension in ('crt','key'):
                client.fetch('client.'+extension);client.command('/certificate import file-name=client.'+extension+' passphrase=""')
            client.command('/certificate set [find where common-name="Tunnel fixture client"] name=fixture-client trusted=yes')
            gateway.command('/interface ovpn-server server set [find where name=fixture-ovpn] require-client-certificate=yes')
            protocols=('wireguard','l2tp','sstp','openvpn') if client_major==7 else ('l2tp','sstp','openvpn')
            for protocol in protocols:
                print('IMPORT '+protocol,flush=True);run_import(client,protocol+'.rsc');run_import(client,protocol+'.rsc')
                assert marker(client,'[:len [/interface find where name="fixture-'+protocol+'"]]')=='1',"Reinstall must not duplicate interfaces"
            verified=[];deadline=time.monotonic()+120
            while time.monotonic()<deadline:
                for protocol in protocols:
                    if protocol in verified:
                        continue
                    if protocol!='wireguard' and marker(client,'[/interface get [find where name="fixture-'+protocol+'"] running]')!='true':
                        continue
                    answer=marker(client,'[/ping address=10.77.20.1 interface=fixture-'+protocol+' count=1]')
                    if answer=='1':
                        verified.append(protocol);print('VERIFIED '+protocol+' actual private tunnel ping',flush=True)
                if len(verified)==len(protocols):
                    break
                time.sleep(1)
            assert len(verified)==len(protocols),'Native tunnel handshakes missing: '+','.join(p for p in protocols if p not in verified)
            # Exercise the exact unknown-identity/password-TLS generated script
            # after proving the selected-certificate path. Explicit legacy SHA1
            # must actually connect from either the v6 or the v7 client.
            gateway.command('/interface ovpn-server server set [find where name=fixture-ovpn] require-client-certificate=no auth=sha1')
            client.command('/interface ovpn-client disable [find where name="fixture-openvpn"]')
            exact_command(client,directory/'bootstrap-openvpn-legacy-command.rsc');run_import(client,'bootstrap-openvpn-legacy.rsc')
            assert marker(client,'[/interface ovpn-client get [find where name="fixture-openvpn"] certificate]')=='none',"Password-TLS bootstrap must clear the previous client certificate"
            assert marker(client,'[/interface ovpn-client get [find where name="fixture-openvpn"] verify-server-certificate]')=='true',"Password authentication must retain server certificate verification"
            assert marker(client,'[:len [/interface find where name="fixture-openvpn"]]')=='1'
            bootstrap_verified=False;deadline=time.monotonic()+60
            while time.monotonic()<deadline:
                if marker(client,'[/interface get [find where name="fixture-openvpn"] running]')=='true' and marker(client,'[/ping address=10.77.20.1 interface=fixture-openvpn count=1]')=='1':
                    bootstrap_verified=True;break
                time.sleep(1)
            assert bootstrap_verified,"Unknown-hardware OpenVPN password-over-verified-TLS bootstrap did not establish a real private tunnel"
            for fingerprint,name in preserved:
                assert marker(client,'[/certificate get [find where fingerprint="'+fingerprint+'"] name]')==name,"Reimport must preserve existing matching certificate names"
            print('VERIFIED explicit legacy OpenVPN SHA1 profile on actual RouterOS '+client.version,flush=True)
            assert marker(client,'[:len [/system script find]]')=='2',"No ERP scheduled script may be added"
            assert marker(client,'[:len [/system scheduler find]]')=='2',"No ERP scheduler may be added"
            for name in ('jos-erp-router-agent','jos-erp-telemetry-heartbeat'):
                assert marker(client,'[/system script get [find where name="'+name+'"] source]')==':return',"Existing sentinel scripts must remain unchanged"
            receipt={"result":"passed","routeros":client.version,"gateway_routeros":"7.24.5","environment":"two disposable restricted QEMU CHRs","verified":verified,
                     "checks":["actual generated imports","real private tunnel ping","strict certificate verification","idempotent reimport","foreign hardware rejection before CA/fetch","empty user certificate store","exact one-line executed via out-of-band serial file staging","ERP CA before first verified HTTPS fetch","separate VPN CA imported before TLS clients","single-use HTTPS replay refused","unknown-hardware password-over-verified-TLS OpenVPN","explicit SHA1 legacy profile on actual client","existing matching certificate names preserved","existing script/scheduler sentinels preserved"],
                     "routeros_v6_native_tested":client_major==6,"interactive_terminal_paste_limit_tested":False,"production_provisioner_installed":False,"production_router_calls":0,
                     "completed_at":time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
            if args.output:
                args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_text(json.dumps(receipt,indent=2)+'\n')
            print('PASS native tunnel receipt: '+json.dumps(receipt),flush=True)
        finally:
            for guest in reversed(guests):
                guest.close()
            server.shutdown();server.server_close()
            https.shutdown();https.server_close()


if __name__=='__main__':
    main()
