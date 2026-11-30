"""Read-only native host acceptance, including two actual PPPoE sessions and authenticated SNMP GET."""
from pathlib import Path
import json
import os
import runpy
import socket
import ssl
import subprocess
import time

def read_api():
    store=Path("/var/lib/mikrotik-chr/credentials")
    cred=json.loads((store/"registration.json").read_text())
    codec=runpy.run_path(str(Path(__file__).with_name("oracle-api-ssl-probe.py")))
    ctx=ssl.create_default_context(cafile=str(store/"lab-ca.crt"))
    with socket.create_connection(("127.0.0.1",18729),timeout=5) as tcp,ctx.wrap_socket(tcp,server_hostname="127.0.0.1") as tls,tls.makefile("rb") as stream:
        reader=codec['Reader'](stream)
        def query(path,fields):
            tls.sendall(codec['sentence']([path,"=.proplist="+fields]))
            return reader.response()
        tls.sendall(codec['sentence'](["/login","=name=erp-lab-read","=password="+cred["api"]]))
        reader.response(login=True)
        interfaces=query("/interface/ethernet/print","name,mac-address")
        expected={f"ether{n}":f"02:52:01:00:00:{n:02X}" for n in range(1,17)}
        if {i["name"]:i["mac-address"].upper() for i in interfaces}!=expected:raise ValueError("16-port layout mismatch")
        wg=query("/interface/wireguard/print","name,listen-port,disabled")
        if not any(r.get("name")=="lab-wg" and r.get("listen-port")=="13231" and r.get("disabled")=="false" for r in wg):
            raise ValueError("WireGuard configuration missing")
        if not any(r.get("name")=="zerotier" and r.get("disabled")!="true" for r in query("/system/package/print","name,disabled")):
            raise ValueError("ZeroTier package unavailable")
        for path,expected in (("/interface/l2tp-server/server/print",{"enabled":"true","use-ipsec":"required"}),
                              ("/interface/sstp-server/server/print",{"enabled":"true","port":"443","certificate":"lab-server"})):
            if not any(all(row.get(k)==v for k,v in expected.items()) for row in query(path,",".join(expected))):
                raise ValueError("VPN service configuration mismatch")
        active={p.get("name") for p in query("/ppp/active/print","name,service") if p.get("service")=="pppoe"}
        if not {"lab-sub1","lab-sub2"}.issubset(active):raise ValueError("Waiting for PPPoE sessions")
    # Net-SNMP's client configuration keeps the private community out of argv and journal.
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        cfg=Path(td)/"snmp.conf"
        cfg.write_text("defVersion 2c\ndefCommunity "+cred["snmp"]+"\n");cfg.chmod(0o600)
        subprocess.run(["snmpget","-v2c","-t","2","-r","0","-On","127.0.0.1:18161","1.3.6.1.2.1.1.3.0"],
                       env={**os.environ,"SNMPCONFPATH":td,"MIBS":""},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)

if __name__=="__main__":
    for service in ("mikrotik-chr","mikrotik-chr-peers","mikrotik-chr-syslog"):
        subprocess.run(["systemctl","is-active","--quiet",service],check=True)
    for attempt in range(30):
        try:
            read_api()
            break
        except (OSError,ValueError,EOFError,subprocess.CalledProcessError):
            if attempt==29:raise SystemExit("Local CHR API-SSL, interface mapping, PPPoE sessions or SNMP check failed.")
            time.sleep(5)
    for flag,ports in (("-ltn",{18729,18291,18022}),("-lun",{18161})):
        lines=subprocess.check_output(["ss","-H",flag],text=True).splitlines()
        for port in ports:
            addresses=[l.split()[3] for l in lines if l.split()[3].endswith(":"+str(port))]
            if addresses!=["127.0.0.1:"+str(port)]:raise SystemExit("Unexpected management socket binding")
    invocation=subprocess.check_output(["systemctl","show","-p","InvocationID","--value","mikrotik-chr-syslog.service"],text=True).strip()
    for _ in range(10):
        messages=subprocess.check_output(["journalctl","--quiet","--no-pager","-o","cat","-n","30","_SYSTEMD_INVOCATION_ID="+invocation],text=True)
        if any(line.startswith('"') for line in messages.splitlines()):break
        time.sleep(1)
    else:raise SystemExit("Lab syslog receipt has not been observed")
    print("PASS loopback management sockets, guest VPN configuration and remote syslog receipt.")
    print("PASS verified API-SSL CA, 16 mapped interfaces, two active synthetic PPPoE sessions and read-only SNMP GET.")
