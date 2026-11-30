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

    def test_legacy_write_jobs_never_touch_transport_or_ack(self):
        for operation in ("admin", "description", "unknown", None):
            p = {**self.policy, "job": {**self.policy["job"], "operation": operation}}
            with patch.object(worker, "private_session") as session, patch.object(worker, "run_snmp") as transport, patch.object(worker, "post") as post:
                self.assertFalse(worker.execute(p, self.cfg, self.secrets))
                session.assert_not_called()
                transport.assert_not_called()
                post.assert_not_called()

    def test_transport_denies_mutation_even_if_called_directly(self):
        with patch.object(worker.subprocess, "run") as transport:
            for mode, extra in (("set", ("i", "1")), ("set", ()), ("unknown", ()), ("get", ("-c", "fixture"))):
                with self.assertRaisesRegex(ValueError, "read-only"):
                    worker.run_snmp(mode, "1.3.6.1.2.1.1.5.0", self.policy, self.cfg, {}, extra)
            transport.assert_not_called()

    def test_read_only_probe_uses_read_credential_and_exact_ack(self):
        p = {**self.policy, "job": {**self.policy["job"], "operation": "probe"},
             "profile": {"health.description": {"oid": "1.3.6.1.2.1.1.1.0"},
                         "health.uptime": {"oid": "1.3.6.1.2.1.1.3.0"}}}
        secrets = {"ro": self.secrets["rw"], "rw": None}
        for values, status in [(["Fixture OLT", "12 days"], "verified"), ([None, "12 days"], "failed")]:
            with patch.object(worker, "read_oid", side_effect=values), patch.object(worker, "post") as post:
                self.assertTrue(worker.execute(p, self.cfg, secrets))
                post.assert_called_once()
                self.assertEqual(post.call_args.args[1], "ack")
                self.assertEqual(post.call_args.kwargs["status"], status)
                self.assertEqual(post.call_args.kwargs["id"], "j")
                self.assertEqual(post.call_args.kwargs["lease"], "l")
                self.assertEqual(post.call_args.kwargs["revision"], 9)

    def test_foreign_device(self):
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

    def test_post_rejects_unaccepted_receipt(self):
        cfg = {**self.cfg, "telemetry_url": "https://erp.example/collector", "device_id": "fixture", "token": "fixture-token"}
        for op in ("ack", "telemetry"):
            for reply in ({"accepted": False}, {}, {"accepted": 1}, []):
                with self.subTest(op=op, reply=reply):
                    with patch.object(worker.urllib.request, "build_opener") as opener:
                        response = opener.return_value.open.return_value.__enter__.return_value
                        response.read.return_value = worker.json.dumps(reply).encode()
                        with self.assertRaises((ValueError, RuntimeError)):
                            worker.post(cfg, op, revision=9)
            with patch.object(worker.urllib.request, "build_opener") as opener:
                response = opener.return_value.open.return_value.__enter__.return_value
                response.read.return_value = b'{"accepted":true}'
                self.assertEqual(worker.post(cfg, op, revision=9), {"accepted": True})
        with patch.object(worker.urllib.request, "build_opener") as opener:
            response = opener.return_value.open.return_value.__enter__.return_value
            response.read.return_value = b'{"revision":9}'
            self.assertEqual(worker.post(cfg, "poll"), {"revision": 9})

if __name__=="__main__":
    unittest.main()
