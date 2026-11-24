import datetime as dt
import importlib.util
from pathlib import Path
import tempfile
import unittest
spec=importlib.util.spec_from_file_location("forwarder",Path(__file__).with_name("cloud-ip-log-forwarder.py"))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
class TestForwarder(unittest.TestCase):
    def test_spool_retry_and_validation(self):
        stamp=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
        row={"private_ip":"10.0.0.1","private_port":0,"public_ip":"203.0.113.1","public_port":60000,"protocol":"tcp","mapping_started_at":stamp}
        batch={"source_id":"immutable-1","event_type":"nat_mapping_batch","timestamp":stamp,"records":[row,row]}
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"spool.db"
            db=f.open_spool(path,1,"fixture")
            self.assertTrue(f.enqueue(db,batch,"fixture"))
            self.assertFalse(f.enqueue(db,batch,"fixture"))
            with self.assertRaises(ValueError):f.enqueue(db,{**batch,"records":[row]},"fixture")
            with self.assertRaises(ValueError):f.normalize({**batch,"records":[{**row,"pppoe_username":"unverified"}]},"fixture")
            with self.assertRaises(ValueError):f.normalize({**batch,"records":[{**row,"public_port":65536}]},"fixture")
            token="a"*64
            self.assertEqual(f.drain(db,1,token,send=lambda *a:(503,{}),pause=lambda _:None),0)
            self.assertEqual(f.drain(db,1,token,send=lambda *a:(200,{"success":True,"accepted":1,"event_type":"nat_mapping_batch"}),pause=lambda _:None),0)
            db.close();db=f.open_spool(path,1,"fixture")
            self.assertEqual(f.drain(db,1,token,send=lambda *a:(200,{"success":True,"accepted":0,"duplicate":True}),pause=lambda _:None),1)
            self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("acked",""))
            self.assertFalse(f.enqueue(db,batch,"fixture"))
            self.assertTrue(f.enqueue(db,{**batch,"source_id":"immutable-2"},"fixture"))
            self.assertEqual(f.drain(db,1,token,send=lambda *a:(200,{"success":True,"accepted":2,"event_type":"nat_mapping_batch"}),pause=lambda _:None),1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM spool WHERE state='acked'").fetchone()[0],2)
            db.close()
            with self.assertRaises(ValueError):f.open_spool(path,2,"fixture")
if __name__=="__main__":unittest.main()
