"""Offline checks for the permanent lab. No router, sudo or Cloudflare credentials required."""
import json
import os
from pathlib import Path
import runpy
import sqlite3
import struct
import subprocess
import tempfile
import unittest

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
vm=runpy.run_path(str(HERE/"chr-arm64.py"))
net=runpy.run_path(str(HERE/"chr-lab-network.py"))


class LabTests(unittest.TestCase):
    def test_sixteen_distinct_ports_and_one_port_fixture(self):
        args=vm["machine"]("disk","vars","user,id=wan,ipv6=off",permanent=True)
        nics=[a for a in args if a.startswith("virtio-net-pci,")]
        self.assertEqual(len(nics),16);self.assertEqual(len(set(nics)),16)
        for n in range(2,17):
            self.assertIn(f"hubport,id=peer{n},hubid={n},netdev=link{n}",args)
        self.assertEqual(len([a for a in vm["machine"]("disk","vars","user,id=wan,restrict=on",ports=1) if a.startswith("virtio-net-pci,")]),1)
        self.assertEqual({x[1] for x in vm["MANAGEMENT"]},{18729,18161,18291,18022})

    def test_subscriber_discovery_authentication_and_session(self):
        p=net["Subscriber"](1,b"fixture")
        other=net["Subscriber"](2,b"fixture")
        ac=b"\x02\xab\xab\xab\xab\xab"
        frame=lambda eth,code,sid,body:net["frame"](ac,p.mac,eth,code,sid,body)
        packet=frame(net["DISC"],7,0,net["tag"](0x103,p.mac)+net["tag"](0x101,b"lab-pppoe"))
        self.assertEqual(other.receive(packet),[])
        self.assertEqual(p.receive(packet)[0][15],0x19)
        self.assertEqual(len(p.receive(frame(net["DISC"],0x65,10,b""))),1)
        ctrl=lambda proto,op,ident,data:frame(net["DATA"],0,10,net["control"](proto,op,ident,data))
        self.assertEqual(len(p.receive(ctrl(net["LCP"],1,5,b"\x03\x04\xc0\x23"))),1)
        self.assertIn(b"fixture",p.receive(ctrl(net["LCP"],2,1,b""))[0])
        self.assertEqual(len(p.receive(ctrl(net["PAP"],2,2,b"\0"))),1)
        ip=b"\x03\x06\xac\x10\x59\x0a"
        p.receive(ctrl(net["IPCP"],3,3,ip))
        p.receive(ctrl(net["IPCP"],2,3,ip))
        self.assertEqual(p.state,"up")
        p.receive(frame(net["DISC"],0xa7,10,b""))
        self.assertEqual(p.state,"discover")

    def test_local_registration_is_scoped_repeatable_and_refuses_drift(self):
        with tempfile.TemporaryDirectory() as td:
            base=Path(td);guest=base/"guest";(guest/"credentials").mkdir(parents=True)
            (guest/"ready").touch()
            (guest/"settings.json").write_text('{"name":"JONS-Oracle-CHR-Lab"}')
            (guest/"credentials/registration.json").write_text('{"api":"syntheticAPI","snmp":"syntheticSNMP"}')
            dest=base/"lab"
            def register(ok=True,env_add=None):
                env={**os.environ,"CHR_STATE_DIR":str(guest)}
                env.pop("CHR_STAGING_MANIFEST",None);env.update(env_add or {})
                r=subprocess.run(["node","--experimental-strip-types",str(HERE/"register-chr-in-erp.mjs"),str(dest)],capture_output=True,text=True,env=env)
                self.assertEqual(r.returncode==0,ok,r.stderr[-300:])
                return json.loads(r.stdout) if ok else None
            first=register();self.assertEqual(register(),first)
            db=sqlite3.connect(first["database"])
            try:
                self.assertEqual(db.execute("select count(*) from erp_mikrotik_routers").fetchone()[0],1)
                self.assertEqual(db.execute("select count(*) from erp_audit_logs").fetchone()[0],1)
                saved=db.execute("select endpoints_json from mikrotik_managed_routers").fetchone()[0]
                self.assertNotIn("synthetic",saved);self.assertTrue(json.loads(saved)["api_ssl"]["tlsVerify"])
                policy=json.loads(db.execute("select config_json from mikrotik_sync_policy").fetchone()[0])
                self.assertFalse(policy["push"])
                manifest=base/"staging.json"
                manifest.write_text(json.dumps(dict(environment="local-staging",database=first["database"],key_file=str(dest/"vault.key"),tenant="other")))
                manifest.chmod(0o600)
                register(False,{"CHR_STAGING_MANIFEST":str(manifest)})
                policy["push"]=True
                db.execute("update mikrotik_sync_policy set config_json=?",(json.dumps(policy),));db.commit()
                register(False)
            finally:db.close()

if __name__=="__main__":unittest.main()
