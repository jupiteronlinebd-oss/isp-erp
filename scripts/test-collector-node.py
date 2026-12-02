#!/usr/bin/env python3
"""Offline Linux policy, host sensor and restore drills. No production sockets or services."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from collections import namedtuple

ROOT = Path(__file__).resolve().parent/"mikrotik"
def load(name):
    spec=importlib.util.spec_from_file_location(name,ROOT/(name+".py"))
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

# Platform-specific file locks are only needed by install/run. Fixtures below never call those entrypoints.
if sys.platform=="win32":
    with patch.dict(sys.modules,{"fcntl":types.SimpleNamespace()}):
        node=load("collector-node")
        vault=load("collector-vault")
else:
    node=load("collector-node")
    vault=load("collector-vault")
sensors=load("oracle-host-health")

class HostTests(unittest.TestCase):
    def test_port_check_uses_registered_address_and_port(self):
        local={"diagnostic_networks":["10.12.0.0/24"]}
        job={"operation":"port-check","target":"1","address":"10.12.0.7","port":8443}
        with patch.object(node.socket,"create_connection") as tcp:
            self.assertTrue(node.execute(job,local,Path("."))[0])
            tcp.assert_called_once_with(("10.12.0.7",8443),timeout=3)
            for invalid in ({"port":0},{"port":True},{"port":65536},{"address":"10.13.0.7"}):
                with self.assertRaises(ValueError):
                    node.execute({**job,**invalid},local,Path("."))
            self.assertEqual(tcp.call_count,1)

    def test_measurement_and_missing_counters(self):
        usage=namedtuple("Usage","total used")
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/"stat").write_text("cpu 10 0 0 90 0 0 0 0 0 0\n")
            (root/"meminfo").write_text("MemTotal: 1000 kB\nMemAvailable: 600 kB\n")
            (root/"uptime").write_text("400.71 2.55")
            def advance(_):
                (root/"stat").write_text("cpu 12 0 0 98 0 0 0 0 1000 500\n")
            result=sensors.host_health(root,pause=advance,disk=lambda _:usage(100,0))
            self.assertEqual(result,{"cpu_percent":20.0,"disk_percent":0.0,"ram_percent":40.0,"uptime_seconds":400})
            for p in root.iterdir():p.unlink()
            self.assertEqual(sensors.host_health(root,disk=lambda _:usage(0,0)),{})

    def test_diagnostic_targets_and_systemd(self):
        local={"diagnostic_networks":["10.12.0.0/24"]}
        self.assertEqual(node.approved_address("10.12.0.5",local),"10.12.0.5")
        for address in ("10.12.1.5","127.0.0.1","169.254.169.254","::1","host.example","--help"):
            with self.assertRaises(ValueError):node.approved_address(address,local)
        self.assertNotIn("docker.service",node.rules())
        self.assertNotIn("ssh.service",node.rules())
        self.assertNotIn("rsyslog.service",node.rules())
        self.assertNotIn(node.UNIT,node.rules())
        def result(argv,**_):
            self.assertNotIn("shell",_)
            self.assertEqual(argv[-1],"mikrotik-chr.service")
            return types.SimpleNamespace(returncode=0,stdout="loaded" if argv[1]=="show" else "active")
        with patch.object(node,"command",side_effect=result) as call:
            self.assertEqual(node.execute({"operation":"restart","target":"chr"},{},Path(".")),(True,"service state active"))
            self.assertEqual(call.call_args_list[1].kwargs,{"timeout":35})
            with self.assertRaises(ValueError):node.execute({"operation":"restart","target":"ssh"},{},Path("."))
            self.assertEqual(call.call_count,3)

    def test_restore_after_view_and_no_live_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            sql=root/"fixture.sql"
            schema="".join("CREATE TABLE "+table+"(id INTEGER PRIMARY KEY);\n" for table in ("customers","invoices","payments","staff","d1_migrations"))
            sql.write_text(schema+"INSERT INTO customers VALUES(1);\nCREATE TRIGGER defer_me INSTEAD OF INSERT ON public_customers BEGIN SELECT 1; END;\nCREATE VIEW public_customers AS SELECT id FROM customers;\n")
            proof=vault.restore_sql(sql,root/"isolated.db")
            self.assertEqual(proof["tables"]["customers"],1)
            with self.assertRaises(ValueError):vault.restore_sql(sql,root/"isolated.db")
            self.assertEqual(proof,vault.restore_sql(sql,root/"again.db"))
            sql.write_text("ATTACH DATABASE 'outside' AS external;\n")
            with self.assertRaises(Exception):vault.restore_sql(sql,root/"bad.db")

    def test_genieacs_is_an_installed_service_not_an_arbitrary_container(self):
        unit="jupiter-genieacs.service"
        rules=node.rules()
        grants=json.loads(rules.split("var allowed = ",1)[1].split(";\n",1)[0])
        self.assertEqual(grants[unit],["start","stop","restart"])
        self.assertNotIn("genieacs",node.PROFILES)
        with patch.object(node,"command") as runner:
            with self.assertRaises(ValueError):node.docker_slot("genieacs","create")
            runner.assert_not_called()

        def absent(argv,**_):
            return types.SimpleNamespace(returncode=0,stdout="not-found")
        with patch.object(node,"command",side_effect=absent) as runner:
            self.assertNotIn("genieacs",node.installed_targets({}))
            runner.reset_mock()
            with self.assertRaisesRegex(ValueError,"not installed"):
                node.execute({"operation":"start","target":"genieacs"},{},Path("."))
            self.assertEqual(runner.call_count,1)
            self.assertEqual(runner.call_args.args[0],[node.SYSTEMCTL,"show","-p","LoadState","--value",unit])

        def loaded(argv,**_):
            return types.SimpleNamespace(returncode=0,stdout="loaded" if argv[-1]==unit else "not-found")
        with patch.object(node,"command",side_effect=loaded):
            self.assertEqual(node.installed_targets({}),["genieacs"])

        for op in ("start","stop","restart"):
            active="inactive" if op=="stop" else "active"
            def result(argv,**_):
                self.assertEqual(argv[-1],unit)
                return types.SimpleNamespace(returncode=0,stdout="loaded" if argv[1]=="show" else active)
            with self.subTest(operation=op),patch.object(node,"command",side_effect=result) as runner:
                self.assertEqual(node.execute({"operation":op,"target":"genieacs"},{},Path(".")),(True,"service state "+active))
                self.assertEqual(runner.call_args_list[1].args[0],[node.SYSTEMCTL,"--no-ask-password",op,unit])
                self.assertEqual(runner.call_args_list[1].kwargs,{"timeout":{"start":450,"stop":180,"restart":600}[op]})

        with patch.object(node,"command",side_effect=[
                types.SimpleNamespace(returncode=0,stdout="loaded"),
                types.SimpleNamespace(returncode=1,stdout=""),
                types.SimpleNamespace(returncode=3,stdout="failed")]):
            self.assertEqual(node.execute({"operation":"start","target":"genieacs"},{},Path(".")),(False,"service state failed"))

    def test_long_genieacs_lifecycle_reuses_heartbeat_without_extending_other_jobs(self):
        submit=lambda _:None
        jobs=[({"operation":op,"target":"genieacs"},True) for op in ("start","stop","restart")]
        jobs.extend([({"operation":"vault-sync","target":"host"},True),
                     ({"operation":"vault-restore-drill","target":"host"},True),
                     ({"operation":"restart","target":"chr"},False),
                     ({"operation":"start","target":"collector"},False),
                     ({"operation":"start","target":"messaging-bridge"},False),
                     ({"operation":"instance-create","target":"genieacs"},False),
                     ({"operation":"deploy-now","target":"genieacs"},False)])
        for job,long_running in jobs:
            with self.subTest(job=job),patch.object(node,"execute",return_value=(True,"fixture")) as execute,\
                    patch.object(node,"with_host_heartbeat",side_effect=lambda action,_submit:action()) as heartbeat:
                self.assertEqual(node.run_claim(job,{},Path("."),submit),(True,"fixture"))
                execute.assert_called_once_with(job,{},Path("."))
                self.assertEqual(heartbeat.call_count,int(long_running))
                if long_running:self.assertIs(heartbeat.call_args.args[1],submit)

    def test_slot_ownership_and_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            etc=Path(tmp)
            cfg={"radius":{"image":"example/radius@sha256:"+"a"*64,"network":"internal-test"}}
            (etc/"containers.json").write_text(json.dumps(cfg))
            def result(argv,**_):
                if "container" in argv:
                    return types.SimpleNamespace(returncode=1,stderr="no such container")
                if "network" in argv:
                    return types.SimpleNamespace(returncode=0,stdout='[{"Internal":true,"Driver":"bridge"}]')
                return types.SimpleNamespace(returncode=0)
            with patch.object(node,"ETC",etc),patch.object(node,"command",side_effect=result) as runner:
                node.docker_slot("radius","create")
                args=runner.call_args.args[0]
                self.assertIn("--pull=never",args);self.assertIn("--cap-drop=ALL",args)
                self.assertNotIn("--privileged",args);self.assertNotIn("-v",args)
                with self.assertRaises(ValueError):node.docker_slot("unknown","create")
            with patch.object(node,"ETC",etc),patch.object(node,"command",return_value=types.SimpleNamespace(returncode=0,stdout='[{"Config":{"Labels":{},"Image":"foreign"}}]')):
                with self.assertRaises(ValueError):node.docker_slot("radius","remove")

if __name__=="__main__":
    unittest.main()
