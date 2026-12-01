"""Exercise actual collector dispatch and normalization with a synthetic SNMP transport."""
import importlib.util
import pathlib
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("olt_worker",pathlib.Path("collector/olt_snmp_worker.py"))
worker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.cfg={"allowed_host":"olt.example","allowed_port":5161,"operation_timeout_sec":4,"request_timeout_sec":2,"identity_oid":"1.3.6.1.2.1.1.5.0","expected_identity":"fixture olt"}
        self.policy={"host":"olt.example","port":5161,"version":"3","revision":9,"job":{"id":"j","lease":"l","target_kind":"onu","target_key":"1.2","operation":"admin","desired":"up"},
                     "profile":{"onu.admin":{"oid":"1.3.6.1.4.1.99.1","values":{"1":"up","2":"down"}}}}
        self.secrets={"rw":{"user":"agent","authProtocol":"SHA-256","privProtocol":"AES","auth":"fixture-auth","priv":"fixture-priv"}}

    def test_identity_and_readback(self):
        for observed,expected in [("up","failed"),("1","verified")]:
            with patch.object(worker,"read_oid",side_effect=["fixture olt",observed]),patch.object(worker,"run_snmp") as transport,patch.object(worker,"post") as post:
                worker.execute(self.policy,self.cfg,self.secrets)
                self.assertEqual([x.args[1] for x in post.call_args_list],["authorize","ack"])
                self.assertEqual(post.call_args.kwargs["status"],expected)
                self.assertEqual(transport.call_args.args[-1],("i","1"))

    def test_foreign_device(self):
        with patch.object(worker,"read_oid",return_value="another olt"),patch.object(worker,"run_snmp") as transport,patch.object(worker,"post") as post:
            worker.execute(self.policy,self.cfg,self.secrets)
            transport.assert_not_called()
            self.assertEqual(post.call_args.kwargs["status"],"failed")
        with self.assertRaises(ValueError):
            worker.target({**self.policy,"host":"another.invalid"},self.cfg)

    def test_optics_and_vendor_mapping(self):
        p={**self.policy,"profile":{"onu.rx":{"oid":"1.3.6.1.4.1.42","scale":0.1},"onu.oper":{"oid":"1.3.6.1.4.1.43","values":{"7":"los"}}}}
        with patch.object(worker,"run_snmp",side_effect=[{"1.3.6.1.4.1.42.7.1":"-294"},{"1.3.6.1.4.1.43.7.1":"7"}]):
            health,ports,onus=worker.observation(p,self.cfg,{})
            self.assertEqual(health["oper_status"],"online")
            self.assertEqual(ports,[])
            self.assertEqual(onus[0]["oper_status"],"los")
            self.assertAlmostEqual(onus[0]["rx_power_dbm"],-29.4)

class OracleContinuousRead(unittest.TestCase):
    def test_usm_only_reads_fixed_scalars_and_hides_credentials(self):
        from types import SimpleNamespace
        spec=importlib.util.spec_from_file_location("isp_snmp",pathlib.Path("scripts/mikrotik/oracle-inspector-snmp.py"))
        snmp=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(snmp)
        task={"host":"10.1.2.3","port":18161,"sysName":"fixture","sysObject":"1.3.6.1.4.1.22","version":"3","usm":{
            "user":"reader","authProtocol":"SHA-256","privProtocol":"AES","auth":"fixture-auth","priv":"fixture-priv"}}
        def run(argv,**opts):
            self.assertEqual(argv[0],"/usr/bin/snmpget")
            self.assertNotIn("fixture-auth",str(argv))
            self.assertNotIn("fixture-priv",str(opts["env"]))
            conf=pathlib.Path(opts["env"]["SNMPCONFPATH"])/"snmp.conf"
            self.assertIn('defAuthPassphrase "fixture-auth"',conf.read_text())
            self.assertIn("udp:10.1.2.3:18161",argv)
            return SimpleNamespace(returncode=0,stdout=b'.1.3.6.1.2.1.1.5.0 "fixture"\n.1.3.6.1.2.1.1.2.0 .1.3.6.1.4.1.22\n.1.3.6.1.2.1.1.3.0 4200\n',stderr=b"")
        with patch.object(snmp.subprocess,"run",side_effect=run):
            self.assertEqual(snmp.observe(task,["10.0.0.0/8"])["ticks"],4200)
            self.assertEqual(snmp.observe({**task,"sysName":"wrong"},["10.0.0.0/8"])["result"],"identity_mismatch")
        with patch.object(snmp.subprocess,"run",return_value=SimpleNamespace(returncode=1,stderr=b"Authentication failure")):
            self.assertEqual(snmp.observe(task,["10.0.0.0/8"])["result"],"authentication")
        public = {**task, "host":"11.12.13.14", "access":"dst_nat", "usm":{**task["usm"], "authProtocol":"MD5", "privProtocol":"DES"}}
        with patch.object(snmp.subprocess,"run",return_value=SimpleNamespace(returncode=1,stderr=b"Timeout: No Response")) as client:
            for invalid, enabled in [(public,False),({**public,"version":"2c"},True),({**public,"community":"unused"},True),({**public,"host":"127.0.0.1"},True),({**public,"host":"224.0.0.1"},True)]:
                self.assertEqual(snmp.observe(invalid,[],enabled)["result"],"host_policy")
            client.assert_not_called()
            self.assertEqual(snmp.observe(public,[],True)["result"],"timeout")
            args=client.call_args.args[0]
            self.assertIn("udp:11.12.13.14:18161",args)
            self.assertIn("MD5",args); self.assertIn("DES",args)
        with patch.object(snmp.subprocess,"run",side_effect=FileNotFoundError):
            self.assertEqual(snmp.observe(task,["10.0.0.0/8"])["result"],"v3_unavailable")

    def test_private_get_and_matching_receipt(self):
        import importlib.util
        from unittest.mock import MagicMock, patch
        spec = importlib.util.spec_from_file_location("oracle_snmp", pathlib.Path("scripts/mikrotik/oracle-inspector-snmp.py"))
        agent = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(agent)
        f = agent.field
        community = b"synthetic-read"
        oid = bytes([43, 6, 1, 4, 1, 99])
        task = dict(host="10.2.3.4", port=5161, sysName="test", sysObject="1.3.6.1.4.1.99", community=community.decode())
        bindings = b"".join(f(48, f(6, k) + f(tag, v)) for k, tag, v in zip(agent.SCALARS, (4, 6, 67), (b"test", oid, bytes([100]))))
        reply = f(48, f(2, bytes([1])) + f(4, community) + f(162, f(2, bytes([1])) + f(2, bytes([0])) * 2 + f(48, bindings)))
        sock = MagicMock()
        sock.__enter__.return_value = sock
        sock.recv.return_value = reply
        with patch.object(agent.socket, "socket", return_value=sock) as opened, patch.object(agent.secrets, "randbelow", return_value=0):
            self.assertEqual(agent.observe(task, ["192.168.0.0/16"]), {"result":"host_policy"})
            opened.assert_not_called()
            self.assertEqual(agent.observe(task, ["10.0.0.0/8"])["ticks"], 100)
            sock.connect.assert_called_with(("10.2.3.4",5161))
            self.assertEqual(agent.observe(dict(task,sysName="different"), ["10.0.0.0/8"])["result"], "identity_mismatch")
            sock.recv.return_value=reply[:-1]
            self.assertEqual(agent.observe(task, ["10.0.0.0/8"])["result"], "invalid_reply")
            sock.recv.side_effect=TimeoutError
            self.assertEqual(agent.observe(task, ["10.0.0.0/8"])["result"], "timeout")

    def test_get_round_trip(self):
        import concurrent.futures
        import socket
        spec = importlib.util.spec_from_file_location("oracle_snmp", pathlib.Path("scripts/mikrotik/oracle-inspector-snmp.py"))
        agent = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(agent)
        f = agent.field
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as peer, concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            peer.bind(("127.0.0.1",0))
            peer.settimeout(5)
            def respond():
                raw, sender = peer.recvfrom(4096)
                outer = agent.Reader(agent.Reader(raw).take(48))
                self.assertEqual(outer.take(2), bytes([1]))
                community = outer.take(4)
                pdu = agent.Reader(outer.take(160))
                outer.end()
                rid = pdu.take(2)
                self.assertEqual(pdu.take(2)+pdu.take(2), bytes(2))
                bindings = agent.Reader(pdu.take(48))
                for oid in agent.SCALARS:
                    part = agent.Reader(bindings.take(48))
                    self.assertEqual(part.take(6),oid)
                    self.assertEqual(part.take(5),b"")
                    part.end()
                bindings.end()
                pdu.end()
                reply = b"".join(f(48,f(6,k)+f(tag,v)) for k,tag,v in zip(agent.SCALARS,(4,6,67),(b"test",bytes([43,6,1,4,1,99]),bytes([99]))))
                peer.sendto(f(48,f(2,bytes([1]))+f(4,community)+f(162,f(2,rid)+f(2,bytes([0]))*2+f(48,reply))),sender)
            responding = pool.submit(respond)
            task = dict(host="127.0.0.1",port=peer.getsockname()[1],community="fixture read",sysName="test",sysObject="1.3.6.1.4.1.99")
            result = agent.observe(task,["127.0.0.0/8"])
            responding.result(timeout=5)
            self.assertEqual(result["ticks"],99)

if __name__=="__main__":
    unittest.main()
