"""Commission a NEW isolated image over its serial console, before enabling any public listeners."""
import functools
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading

import pexpect

root = Path(sys.argv[1]).resolve()
version = sys.argv[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import runpy
machine = runpy.run_path(str(Path(__file__).with_name("chr-arm64.py")))["machine"]
cfg = json.loads((root/"settings.json").read_text())
secrets_dir = root/"credentials"
secrets_dir.mkdir(mode=0o700)
def secret():
    return secrets.token_urlsafe(28)
creds = {name:secret() for name in ("admin","api","snmp","psk","vpn_password","subscriber")}
private = subprocess.check_output(["wg","genkey"],text=True).strip()
public = subprocess.check_output(["wg","pubkey"],input=private+"\n",text=True).strip()
public_files = root/"share"
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass
server = http.server.ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Quiet,directory=public_files))
threading.Thread(target=server.serve_forever,daemon=True).start()
nic = "user,id=wan,restrict=on,ipv6=off,guestfwd=tcp:10.0.2.100:80-cmd:/usr/bin/nc 127.0.0.1 "+str(server.server_port)
argv = machine(root/"chr-arm64.qcow2",root/"guest/uefi.fd",nic)+["-serial","stdio","-no-reboot"]
prompt = r"\[admin@[^\]\r\n]+\]\s*(?:/[^>\r\n]*)?>\s*"
ansi = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
def boot(password):
    vm=pexpect.spawn(argv[0],argv[1:],encoding="utf-8",codec_errors="replace",echo=False,timeout=180)
    vm.expect(r"(?i)login:"); vm.send("admin+ct\r")
    vm.expect(r"(?i)password:"); vm.send(password+"\r")
    changed=False
    for _ in range(12):
        i=vm.expect([prompt,r"(?i)\[y/n\]",r"(?i)(?:new|repeat)[^\r\n]*password\s*[:>]",r"(?i)press enter"])
        if i==0: return vm,changed
        if i==2: changed=True
        vm.send(("n" if i==1 else creds["admin"] if i==2 else "")+"\r")
    raise RuntimeError("Initial setup failed")
def command(cmd):
    # Never log console buffers: commands may contain installation secrets.
    guest.send(cmd+"\r"); guest.expect(prompt)
    output=ansi.sub("",guest.before).replace("\r","")
    if re.search(r"(?im)^\s*(failure:|syntax error|expected end of command|bad command name|input does not match|invalid value|error:|no such item)",output):
        raise RuntimeError("Guest rejected "+cmd.split(" ")[0]+" operation")
    return output
def power(verb):
    guest.send("/system "+verb+"\r"); guest.expect(r"(?i)\[y/n\]"); guest.send("y\r")
    guest.expect(pexpect.EOF,timeout=100); guest.close()
def value(expr, rx):
    s=command(':put ("VALUE-" . '+expr+')')
    m=re.search(r"(?m)^VALUE-("+rx+r")\s*$",s)
    if not m: raise RuntimeError("Guest result validation failed")
    return m[1]
guest=None
try:
    guest,changed=boot("")
    if not changed: command('/user set admin password="'+creds["admin"]+'"')
    value('[/system resource get version]',re.escape(version)+r'(?: \([^)]+\))?')
    value('[/system resource get architecture-name]',r'aarch64|arm64')
    value('[/interface ethernet print count-only]',r'16')
    for n in range(1,17):
        command(f'/interface ethernet set [find where mac-address="02:52:01:00:00:{n:02X}"] name=labtmp{n}')
    for n in range(1,17): command(f'/interface ethernet set labtmp{n} name=ether{n}')
    command(':if ([:len [/ip dhcp-client find where interface=ether1]]=0) do={/ip dhcp-client add interface=ether1 disabled=no}')
    if (public_files/"zerotier.npk").is_file():
        command('/tool fetch url=http://10.0.2.100/zerotier.npk dst-path=zerotier.npk')
        power("reboot");guest,_=boot(creds["admin"])
    # Fail on an absent package instead of reporting ZeroTier ready.
    value('[/system package print count-only where name="zerotier" and disabled=no]',r'1')
    command('/system identity set name="'+cfg["name"]+'"')
    command('/certificate add name=lab-ca common-name=CHR-Lab-CA key-usage=key-cert-sign,crl-sign days-valid=3650')
    command('/certificate sign lab-ca')
    sans=','.join(dict.fromkeys(['IP:127.0.0.1',cfg["san"]]))
    command('/certificate add name=lab-server common-name='+cfg["endpoint"]+' subject-alt-name='+sans+' key-usage=digital-signature,key-encipherment,tls-server days-valid=825')
    command('/certificate sign lab-server ca=lab-ca')
    command('/certificate export-certificate lab-ca type=pem file-name=chr-lab-ca')
    cert=re.search(r'-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----',command(':put [/file get chr-lab-ca.crt contents]'))
    if not cert: raise RuntimeError("Missing public trust anchor")
    (secrets_dir/"lab-ca.crt").write_text(cert[0]+"\n")
    command('/user group add name=erp-lab-read policy=read,api')
    command('/user add name=erp-lab-read group=erp-lab-read password="'+creds["api"]+'"')
    command('/ip service disable [find where name~"^(ftp|telnet|www|www-ssl|api)$"]')
    command('/tool mac-server set allowed-interface-list=none')
    command('/tool mac-server mac-winbox set allowed-interface-list=none')
    for name in ("api-ssl","ssh","winbox"):
        cert_opt=' certificate=lab-server' if name=='api-ssl' else ''
        command(f'/ip service set [find where name="{name}"] address=10.0.2.2/32 disabled=no'+cert_opt)
    command('/snmp community set [find where name="public"] read-access=no write-access=no')
    command('/snmp community add name="'+creds["snmp"]+'" addresses=10.0.2.2/32 read-access=yes write-access=no')
    command('/snmp set enabled=yes')
    command('/interface wireguard add name=lab-wg listen-port=13231')
    command('/ip address add address=172.16.88.1/24 interface=lab-wg')
    command('/interface wireguard peers add interface=lab-wg public-key="'+public+'" allowed-address=172.16.88.2/32')
    wg=value('[/interface wireguard get lab-wg public-key]',r'[A-Za-z0-9+/]{43}=')
    command('/ip pool add name=lab-pool ranges=172.16.89.10-172.16.89.99')
    command('/ppp profile add name=lab-ppp local-address=172.16.89.1 remote-address=lab-pool')
    for service in ('sstp','l2tp'):
        command('/ppp secret add name=lab-'+service+' service='+service+' profile=lab-ppp password="'+creds["vpn_password"]+'"')
    command('/interface l2tp-server server set enabled=yes use-ipsec=required ipsec-secret="'+creds["psk"]+'" authentication=mschap2 default-profile=lab-ppp')
    command('/interface sstp-server server set enabled=yes port=443 certificate=lab-server authentication=mschap2 default-profile=lab-ppp tls-version=only-1.2')
    for n in (1,2):
        command('/ppp secret add name=lab-sub'+str(n)+' service=pppoe profile=lab-ppp password="'+creds["subscriber"]+'"')
    command('/interface pppoe-server server add interface=ether2 service-name=lab-pppoe authentication=pap default-profile=lab-ppp disabled=no')
    command('/system logging action add name=labremote target=remote remote='+cfg["syslog_host"]+' remote-port='+str(cfg["syslog_port"]))
    command('/system logging add topics=info action=labremote')
    if cfg["zt_network"]:
        command('/zerotier enable [find where name="zt1"]')
        command('/zerotier interface add instance=zt1 name=lab-zt network='+cfg["zt_network"]+' allow-default=no allow-managed=yes disabled=no')
    # Do not let VPN/overlay clients reach host administration, LANs or the Oracle metadata service.
    command('/ip firewall filter add chain=input protocol=udp dst-port=1701 ipsec-policy=in,none action=drop')
    command('/ip firewall filter add chain=input protocol=tcp dst-port=22,8291,8729 src-address=!10.0.2.2 action=drop')
    command('/ip firewall filter add chain=input protocol=udp dst-port=161 src-address=!10.0.2.2 action=drop')
    command('/ip firewall filter add chain=forward action=drop comment=lab-isolation')
    command('/ipv6 settings set disable-ipv6=yes')
    # No /system script, scheduler, production credential or ERP write grant is installed.
    (secrets_dir/"wireguard-client.conf").write_text("[Interface]\nPrivateKey = "+private+"\nAddress = 172.16.88.2/32\n[Peer]\nPublicKey = "+wg+"\nAllowedIPs = 172.16.88.0/24\nEndpoint = "+cfg["endpoint"]+":13231\nPersistentKeepalive = 25\n")
    (secrets_dir/"access.json").write_text(json.dumps(creds))
    (secrets_dir/"registration.json").write_text(json.dumps({k:creds[k] for k in ("api","snmp")}))
    (secrets_dir/"subscribers.json").write_text(json.dumps({"password":creds["subscriber"]}))
    power("shutdown")
except pexpect.ExceptionPexpect as exc:
    raise SystemExit("Isolated guest console timed out or closed: "+type(exc).__name__) from None
finally:
    if guest and guest.isalive():guest.close(force=True)
    server.shutdown()
