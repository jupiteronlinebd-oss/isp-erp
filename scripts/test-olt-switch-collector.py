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

if __name__=="__main__":
    unittest.main()
