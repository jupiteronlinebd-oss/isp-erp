import json
import datetime as dt
import importlib.util
import http.client
import io
import urllib.error
from unittest.mock import patch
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
    def test_bounded_retry_integrity_and_binding(self):
        stamp=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
        record={"private_ip":"10.0.0.1","private_port":12345,"public_ip":"203.0.113.1","public_port":60000,"protocol":"tcp","mapping_started_at":stamp}
        batch={"source_id":"retry-1","event_type":"nat_mapping_batch","timestamp":stamp,"records":[record]}
        token="a"*64
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"spool.db"
            db=f.open_spool(path,1,"fixture")
            self.assertTrue(f.enqueue(db,batch,"fixture"))
            with self.assertRaises(ValueError):f.enqueue(db,batch,"other")
            def forbidden(*args):self.fail("unexpected send")
            with self.assertRaises(ValueError):f.drain(db,2,token,send=forbidden)
            delays=[]
            responses=iter([(503,{}),(0,{}),(429,{})])
            self.assertEqual(f.drain(db,1,token,send=lambda *a:next(responses),pause=delays.append,retry_attempts=3),0)
            self.assertEqual(delays,[1,2])
            eid,payload,attempts=db.execute("SELECT event_id,payload,attempts FROM spool").fetchone()
            self.assertEqual(attempts,3)
            db.close()
            db=f.open_spool(path,1,"fixture")
            self.assertEqual(db.execute("SELECT payload,state FROM spool").fetchone(),(payload,"pending"))
            for status,reply in [(403,{}),(409,{}),(200,{"success":True,"duplicate":True,"accepted":1,"event_type":"nat_mapping_batch"})]:
                calls=[]
                def send(*args):
                    calls.append(args[2])
                    return status,reply
                self.assertEqual(f.drain(db,1,token,send=send,pause=lambda _:None,retry_attempts=5),0)
                self.assertEqual(calls,[payload])
            with db: db.execute("UPDATE spool SET payload=? WHERE event_id=?",(payload+" ",eid))
            self.assertEqual(f.drain(db,1,token,send=forbidden,pause=lambda _:None,retry_attempts=5),0)
            self.assertEqual(db.execute("SELECT state,last_status FROM spool").fetchone(),("pending","integrity_error"))
            with db: db.execute("UPDATE spool SET payload=? WHERE event_id=?",(payload,eid))
            calls=[]
            def recovered(*args):
                calls.append(args[2])
                return (503,{}) if len(calls)==1 else (200,{"success":True,"duplicate":True,"accepted":0})
            self.assertEqual(f.drain(db,1,token,send=recovered,pause=lambda _:None,retry_attempts=2),1)
            self.assertEqual(calls,[payload,payload])
            self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("acked",""))
            db.close()
    def test_checkpoint_owned_spool_requires_runtime_guard(self):
        stamp=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
        row={"private_ip":"10.0.0.1","private_port":1,"public_ip":"203.0.113.1","public_port":60000,"protocol":"tcp","mapping_started_at":stamp}
        batch={"source_id":"checkpoint-guard","event_type":"nat_mapping_batch","timestamp":stamp,"records":[row]}
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"spool.db"
            db=f.open_spool(path,1,"fixture")
            self.assertTrue(f.enqueue(db,batch,"fixture"))
            payload=db.execute("SELECT payload FROM spool").fetchone()[0]
            calls=[]
            def fail(*args):
                calls.append(args[2])
                return 503,{}
            def claim_during_backoff(_):
                with db:
                    db.execute("CREATE TABLE oracle_sync_checkpoint(id INTEGER PRIMARY KEY,source_key TEXT,last_rowid INTEGER,anchor TEXT)")
            with self.assertRaisesRegex(ValueError,"receiver delivery guard"):
                f.drain(db,1,"a"*64,send=fail,pause=claim_during_backoff,retry_attempts=2)
            self.assertEqual(calls,[payload])
            self.assertEqual(db.execute("SELECT state,payload,attempts FROM spool").fetchone(),("pending",payload,1))
            db.close()
            db=f.open_spool(path,1,"fixture")
            with self.assertRaisesRegex(ValueError,"receiver delivery guard"):
                f.drain(db,1,"a"*64,send=lambda *_:self.fail("guardless send"))
            guards=[]
            self.assertEqual(f.drain(db,1,"a"*64,send=lambda *_:(200,{"success":True,"accepted":0,"duplicate":True}),
                                     pause=lambda _:None,before_attempt=lambda:guards.append(True)),1)
            self.assertEqual(guards,[True])
            self.assertEqual(db.execute("SELECT state,payload,attempts FROM spool").fetchone(),("acked","",2))
            db.close()
    def test_http_ack_parsing_and_lost_response_retention(self):
        stamp=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
        row={"private_ip":"10.0.0.1","private_port":12345,"public_ip":"203.0.113.1",
             "public_port":60000,"protocol":"tcp","mapping_started_at":stamp}
        batch={"source_id":"http-ack","event_type":"nat_mapping_batch","timestamp":stamp,"records":[row]}
        token="a"*64
        valid=b'{"success":true,"accepted":1,"event_type":"nat_mapping_batch"}'
        duplicate=b'{"success":true,"duplicate":true,"accepted":0}'
        class Reply:
            status=200
            def __init__(self,body):self.body=body;self.length=0
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def read(self,size):
                if isinstance(self.body,Exception):raise self.body
                return self.body[:size]
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"spool.db"
            db=f.open_spool(path,1,"fixture")
            self.assertTrue(f.enqueue(db,batch,"fixture"))
            original=db.execute("SELECT payload FROM spool").fetchone()[0]
            for bad in (b'not json',b'\xff',b'x'*16385,
                        b'{"success":false,"success":true,"accepted":1,"event_type":"nat_mapping_batch"}',
                        b'{"success":true,"accepted":1,"event_type":"nat_mapping_batch","extra":NaN}',
                        b'{"success":true,"accepted":1,"event_type":"nat_mapping_batch","extra":1e999}',
                        b'['*2000+b']'*2000,
                        http.client.IncompleteRead(b'{"success":true',50)):
                with patch.object(f.urllib.request,"build_opener") as builder:
                    opener=builder.return_value
                    opener.open.return_value=Reply(bad)
                    self.assertEqual(f.drain(db,1,token,retry_attempts=3,pause=lambda _:None),0)
                    self.assertEqual(opener.open.call_count,1)
                    self.assertEqual(db.execute("SELECT state,payload,last_status FROM spool").fetchone(),
                                     ("pending",original,"http_200"))
            # Valid JSON bytes alone do not prove a complete HTTP body.
            short=Reply(valid);short.length=10
            with patch.object(f.urllib.request,"build_opener") as builder:
                builder.return_value.open.return_value=short
                self.assertEqual(f.drain(db,1,token,retry_attempts=3,pause=lambda _:None),0)
                self.assertEqual(builder.return_value.open.call_count,1)
                self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("pending",original))
            # A true transport outage remains retryable, unlike invalid 2xx.
            with patch.object(f.urllib.request,"build_opener") as builder:
                opener=builder.return_value
                opener.open.side_effect=OSError("fixture offline")
                self.assertEqual(f.drain(db,1,token,retry_attempts=3,pause=lambda _:None),0)
                self.assertEqual(opener.open.call_count,3)
            for status in (302,401,409,503):
                with patch.object(f.urllib.request,"build_opener") as builder:
                    builder.return_value.open.side_effect=urllib.error.HTTPError("https://example.invalid",status,"fixture",{},io.BytesIO(b"private"))
                    self.assertEqual(f.post(1,token,original),(status,{}))
            db.close()
            # Restart after a possible commit with lost ACK; identical duplicate
            # ACK may retire the original queue entry, never a mutated payload.
            db=f.open_spool(path,1,"fixture")
            with patch.object(f.urllib.request,"build_opener") as builder:
                opener=builder.return_value
                opener.open.return_value=Reply(duplicate)
                self.assertEqual(f.drain(db,1,token,pause=lambda _:None),1)
                req=opener.open.call_args.args[0]
                self.assertEqual(req.data,original.encode())
                self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("acked",""))
            self.assertTrue(f.enqueue(db,{**batch,"source_id":"fresh-ack"},"fixture"))
            with patch.object(f.urllib.request,"build_opener") as builder:
                builder.return_value.open.return_value=Reply(valid)
                self.assertEqual(f.drain(db,1,token,pause=lambda _:None),1)
            db.close()
    def test_same_origin_exact_receipt_is_not_legacy(self):
        stamp=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
        row={"private_ip":"10.0.0.1","private_port":1,"public_ip":"203.0.113.1","public_port":2,
             "protocol":"tcp","mapping_started_at":stamp}
        batch={"source_id":"same-origin","event_type":"nat_mapping_batch","timestamp":stamp,"records":[row]}
        class Reply:
            status=200
            length=0
            def __init__(self,body): self.body=json.dumps(body).encode()
            def __enter__(self): return self
            def __exit__(self,*_): pass
            def read(self,size): return self.body[:size]
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"strict.db"
            origin=f.ORIGIN
            db=f.open_spool(path,1,"fixture",origin)
            self.assertTrue(f.enqueue(db,batch,"fixture",origin))
            eid,digest,payload=db.execute("SELECT event_id,digest,payload FROM spool").fetchone()
            with patch.object(f.urllib.request,"build_opener") as builder:
                with self.assertRaises(ValueError): f.drain(db,1,"a"*64)
                with self.assertRaises(ValueError): f.drain(db,1,"a"*64,source="fixture")
                builder.assert_not_called()
                builder.return_value.open.return_value=Reply({"success":True,"duplicate":True,"accepted":0})
                self.assertEqual(f.drain(db,1,"a"*64,origin=origin,source="fixture"),0)
                request=builder.return_value.open.call_args.args[0]
                self.assertEqual(request.get_header("X-jupiter-accounting-receipt"),"sha256-v1")
                self.assertEqual(request.full_url,origin+"/api/network-accounting-ingest/1")
                self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("pending",payload))
                builder.return_value.open.return_value=Reply({"success":True,"duplicate":True,"accepted":0,
                    "event_id":eid,"router_id":1,"event_type":"nat_mapping_batch","record_count":1,"payload_sha256":digest})
                self.assertEqual(f.drain(db,1,"a"*64,origin=origin,source="fixture",pause=lambda _:None),1)
            db.close()
            with self.assertRaises(ValueError): f.open_spool(path,1,"fixture")
            legacy=Path(tmp)/"legacy.db"
            db=f.open_spool(legacy,1,"fixture")
            self.assertTrue(f.enqueue(db,batch,"fixture"))
            with patch.object(f.urllib.request,"build_opener") as builder:
                builder.return_value.open.return_value=Reply({"success":True,"duplicate":True,"accepted":0})
                self.assertEqual(f.drain(db,1,"a"*64,pause=lambda _:None),1)
                self.assertIsNone(builder.return_value.open.call_args.args[0].get_header("X-jupiter-accounting-receipt"))
            db.close()
            with self.assertRaises(ValueError): f.open_spool(legacy,1,"fixture",origin)
    def test_explicit_https_destination_is_immutable(self):
        origin="https://collector.example.invalid:8443"
        for invalid in ("http://collector.example.invalid","https://user@collector.example.invalid",
                        "https://collector.example.invalid/api","https://collector.example.invalid?",
                        "https://collector.example.invalid#","https://collector.example.invalid:0",
                        "https://collector.example.invalid:","https://collector.example.invalid\\evil",
                        "https://collector.example.invalid%00","https://127.1","https://[::1]extra"):
            with self.assertRaises(ValueError): f.configured_origin(invalid)
        self.assertEqual(f.configured_origin("https://COLLECTOR.example.invalid:443/"),"https://collector.example.invalid")
        self.assertEqual(f.configured_origin("https://[2001:db8::1]:8443"),"https://[2001:db8::1]:8443")
        stamp=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
        row={"private_ip":"10.0.0.1","private_port":1,"public_ip":"203.0.113.1","public_port":2,
             "protocol":"tcp","mapping_started_at":stamp}
        batch={"source_id":"origin-check","event_type":"nat_mapping_batch","timestamp":stamp,"records":[row]}
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"custom.db"
            db=f.open_spool(path,1,"fixture",origin)
            self.assertTrue(f.enqueue(db,batch,"fixture",origin))
            payload=db.execute("SELECT payload FROM spool").fetchone()[0]
            self.assertNotEqual(db.execute("SELECT source FROM binding").fetchone()[0],"fixture")
            with patch.object(f.urllib.request,"build_opener") as builder:
                with self.assertRaises(ValueError): f.drain(db,1,"a"*64)
                with self.assertRaises(ValueError): f.drain(db,1,"a"*64,origin="https://other.example.invalid",source="fixture")
                with self.assertRaises(ValueError): f.drain(db,1,"a"*64,origin=origin,source="other")
                builder.assert_not_called()
                builder.return_value.open.side_effect=urllib.error.HTTPError(origin,302,"redirect",{},io.BytesIO(b""))
                self.assertEqual(f.drain(db,1,"a"*64,origin=origin,source="fixture"),0)
                self.assertEqual(builder.return_value.open.call_args.args[0].full_url,
                                 origin+"/api/network-accounting-ingest/1")
                self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("pending",payload))
            db.close()
            with self.assertRaises(ValueError): f.open_spool(path,1,"fixture")
            with self.assertRaises(ValueError): f.open_spool(path,1,"fixture","https://other.example.invalid")
            db=f.open_spool(path,1,"fixture",origin)
            self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("pending",payload))
            eid,digest=db.execute("SELECT event_id,digest FROM spool").fetchone()
            receipt={"success":True,"duplicate":True,"accepted":0,"event_type":"nat_mapping_batch",
                     "event_id":eid,"router_id":1,"record_count":1,"payload_sha256":digest}
            class Reply:
                status=200
                length=0
                def __init__(self,body): self.body=json.dumps(body).encode()
                def __enter__(self): return self
                def __exit__(self,*_): pass
                def read(self,size): return self.body[:size]
            for invalid in ({"success":True,"duplicate":True,"accepted":0},
                            {**receipt,"payload_sha256":"0"*64},{**receipt,"event_id":"wrong"},
                            {**receipt,"router_id":2},{**receipt,"record_count":True},
                            {**receipt,"event_type":"flow_batch"}):
                with patch.object(f.urllib.request,"build_opener") as builder:
                    builder.return_value.open.return_value=Reply(invalid)
                    self.assertEqual(f.drain(db,1,"a"*64,origin=origin,source="fixture",pause=lambda _:None),0)
                    self.assertEqual(builder.return_value.open.call_args.args[0].get_header("X-jupiter-accounting-receipt"),"sha256-v1")
                    self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("pending",payload))
            with patch.object(f.urllib.request,"build_opener") as builder:
                builder.return_value.open.return_value=Reply(receipt)
                self.assertEqual(f.drain(db,1,"a"*64,origin=origin,source="fixture",pause=lambda _:None),1)
                self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("acked",""))
            db.close()
            legacy=Path(tmp)/"legacy.db"
            db=f.open_spool(legacy,1,"fixture")
            self.assertTrue(f.enqueue(db,batch,"fixture"))
            db.close()
            with self.assertRaises(ValueError): f.open_spool(legacy,1,"fixture",origin)
            db=f.open_spool(legacy,1,"fixture")
            self.assertEqual(db.execute("SELECT source FROM binding").fetchone(),("fixture",))
            self.assertEqual(db.execute("SELECT state,payload FROM spool").fetchone(),("pending",payload))
            db.close()
if __name__=="__main__":unittest.main()
