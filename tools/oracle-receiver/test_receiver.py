"""Exercise the real receiver over localhost against an isolated SQLite database."""
import concurrent.futures
import http.client
import importlib.util
import json
import gzip
import hashlib
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing

os.environ["COLLECTOR_TOKEN"] = "receiver-test-token-not-a-production-secret"
spec = importlib.util.spec_from_file_location("receiver", Path(__file__).parent / "app/receiver.py")
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class QuietHandler(receiver.Handler):
    def log_message(self, *_args):
        pass


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        receiver.DB = str(Path(self.temp.name) / "receiver.db")
        # Match __main__: initialize storage before accepting concurrent calls.
        receiver.connect().close()
        self.server = receiver.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def post(self, event, token=receiver.TOKEN, declared_length=None):
        body = event if isinstance(event, bytes) else json.dumps(event).encode()
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            headers = {
                "Authorization": "Bearer " + token,
                "Content-Type": "application/json",
            }
            if declared_length is not None:
                headers["Content-Length"] = str(declared_length)
            connection.request("POST", "/ingest", body, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def rows(self):
        with closing(sqlite3.connect(receiver.DB)) as db:
            return db.execute("SELECT event_id,source,payload FROM events ORDER BY event_id").fetchall()

    def test_commit_and_identical_retry_are_durable_and_idempotent(self):
        event = {"event_id": "record-1", "source": "lan-a", "payload": {"loss": 0, "port": 1}}
        status, ack = self.post(event)
        self.assertEqual(status, 200)
        self.assertEqual(ack, {"ack": True, "event_id": "record-1", "duplicate": False})
        # Reopen the DB independently after HTTP ACK: one committed immutable row.
        self.assertEqual(len(self.rows()), 1)
        reordered = b'{"payload":{"port":1,"loss":0},"source":"lan-a","event_id":"record-1"}'
        status, ack = self.post(reordered)
        self.assertEqual(status, 200)
        self.assertTrue(ack["duplicate"])
        self.assertEqual(len(self.rows()), 1)

    def test_conflicting_source_or_payload_is_not_acknowledged_or_overwritten(self):
        original = {"event_id": "record-1", "source": "lan-a", "payload": {"loss": 0}}
        self.assertEqual(self.post(original)[0], 200)
        for conflict in [{**original, "source": "lan-b"}, {**original, "payload": {"loss": 100}}]:
            status, ack = self.post(conflict)
            self.assertEqual(status, 409)
            self.assertEqual(ack, {"ack": False, "error": "event_id_conflict"})
        self.assertEqual(json.loads(self.rows()[0][2]), original)

    def test_legacy_unsorted_record_is_an_identical_duplicate(self):
        # Earlier receiver versions stored keys in incoming order.
        with receiver.connect() as db:
            db.execute("INSERT INTO events VALUES(?,?,?,?)", (
                "legacy-1", "lan-a", '{"source":"lan-a","event_id":"legacy-1","payload":{"b":2,"a":1}}',
                "2026-11-21T00:00:00+00:00",
            ))
        db.close()
        status, ack = self.post({"event_id": "legacy-1", "source": "lan-a", "payload": {"a": 1, "b": 2}})
        self.assertEqual(status, 200)
        self.assertTrue(ack["duplicate"])

    def test_concurrent_conflicting_events_have_one_winner(self):
        events = [{"event_id": "race-1", "source": "lan-a", "payload": {"value": value}} for value in [1, 2]]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            replies = list(executor.map(self.post, events))
        self.assertEqual(sorted(status for status, _ in replies), [200, 409])
        self.assertEqual(len(self.rows()), 1)
        winner = next(event for event, (status, _) in zip(events, replies) if status == 200)
        self.assertEqual(json.loads(self.rows()[0][2]), winner)

    def test_unauthorized_invalid_and_oversize_requests_are_not_stored(self):
        event = {"event_id": "record-1", "source": "lan-a"}
        self.assertEqual(self.post(event, token="wrong-test-token")[0], 401)
        for invalid in [b"[]", b"null", b"\xff", b'{"event_id":"a","event_id":"b","source":"lan-a"}',
                        b'{"event_id":"a","source":"lan-a","payload":NaN}', b'{"source":"lan-a"}']:
            self.assertEqual(self.post(invalid)[0], 400)
        # Oversize bodies are rejected from headers; do not keep uploading after
        # the receiver closes the connection (which can race into BrokenPipe).
        self.assertEqual(self.post(b"", declared_length=receiver.MAX_BODY + 1)[0], 413)
        self.assertEqual(self.rows(), [])

    def test_storage_failure_never_returns_ack(self):
        receiver.DB = str(Path(self.temp.name) / "missing-directory" / "receiver.db")
        status, body = self.post({"event_id": "record-1", "source": "lan-a"})
        self.assertEqual(status, 503)
        self.assertFalse(body.get("ack", False))



class PingArchiveTests(unittest.TestCase):
    def test_offline_ping_archive(self):
        def row(id_, **kw):
            return {"id":id_,"router_id":7,"event_id":f"event-{id_}","target_key":"google","target_label":"বাংলা","target_address":None,"status":"online","latency_ms":0.0,"packet_loss":None,"source_timestamp":"2026-12-06T23:10:00+06:00","received_at":"2026-12-06 17:10:03",**kw}
        rows=[row(3),row(1,latency_ms=None,packet_loss=0,source_timestamp="2026-12-06T17:05:00Z")]
        # Exercise lossless roundtrip against a synthetic SQLite source.
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory=sqlite3.Row
            db.execute("CREATE TABLE network_router_ping_samples (id INTEGER PRIMARY KEY,router_id INTEGER,event_id TEXT,target_key TEXT,target_label TEXT,target_address TEXT,status TEXT,latency_ms REAL,packet_loss REAL,source_timestamp TEXT,received_at TEXT)")
            db.executemany("INSERT INTO network_router_ping_samples VALUES (?,?,?,?,?,?,?,?,?,?,?)",[tuple(r.values()) for r in rows])
            source=[dict(r) for r in db.execute("SELECT * FROM network_router_ping_samples ORDER BY id DESC")]
            manifest,body=receiver.prepare_router_ping_archive("tenant-a","db-a",7,source)
            records=[json.loads(line) for line in gzip.decompress(body).splitlines()]
            self.assertEqual(records[1:],sorted(source,key=lambda r:r["id"]))
            self.assertEqual(records[0]["utc_hour"],"2026/12/06/17")
            self.assertEqual((manifest["first_id"],manifest["last_id"],manifest["rows"]),(1,3,2))
            self.assertEqual(receiver.prepare_router_ping_archive("tenant-a","db-a",7,source[::-1]),(manifest,body))
            self.assertNotEqual(receiver.prepare_router_ping_archive("tenant-b","db-a",7,source)[0]["object_key"],manifest["object_key"])
            self.assertNotEqual(receiver.prepare_router_ping_archive("tenant-a","db-b",7,source)[0]["object_key"],manifest["object_key"])
            self.assertTrue(receiver.verify_router_ping_archive_readback(manifest,body))
            self.assertFalse(receiver.verify_router_ping_archive_readback(manifest,body[:-1]))
            self.assertFalse(receiver.verify_router_ping_archive_readback(manifest,body[:-1]+bytes([body[-1]^1])))
            for invalid in ([row(1,router_id=8)],[row(1),row(1)],[row(1),row(2,event_id="event-1")],[row(1),row(2,target_key="gateway")],[row(1),row(2,source_timestamp="2026-12-06T18:01:00Z")],[row(1,source_timestamp="2026-12-06 17:01:00")],[row(1,extra="unreviewed column")],[row(1,latency_ms=float("nan"))],[row(i) for i in range(1,514)],[row(1,target_label="a"*(4*1024*1024))]):
                with self.subTest(case=str(invalid[0].get("id"))):
                    with self.assertRaises(ValueError):
                        receiver.prepare_router_ping_archive("tenant-a","db-a",7,invalid)
            with self.assertRaises(ValueError):
                receiver.prepare_router_ping_archive("../tenant","db-a",7,source)
            self.assertEqual([dict(r) for r in db.execute("SELECT * FROM network_router_ping_samples ORDER BY id DESC")],source)


    def test_offline_verified_ping_archive_reader(self):
        def row(id_, **kw):
            return {"id":id_,"router_id":7,"event_id":f"event-{id_}","target_key":"google","target_label":"বাংলা","target_address":None,"status":"online","latency_ms":0.0,"packet_loss":None,"source_timestamp":"2026-12-06T23:10:00+06:00","received_at":"2026-12-06 17:10:03",**kw}
        rows = [row(1,latency_ms=None),row(3,packet_loss=0)]
        manifest, body = receiver.prepare_router_ping_archive("tenant-a","db-a",7,rows)
        scope = {"tenant_id":"tenant-a","source_db_id":"db-a","router_id":7,"target_key":"google","utc_hour":"2026/12/06/17"}
        read = receiver.read_verified_router_ping_archive
        self.assertEqual(read(manifest,body,**scope),rows)

        def repack(raw):
            stored = gzip.compress(raw,compresslevel=1,mtime=0)
            return {**manifest,"raw_bytes":len(raw),"raw_sha256":hashlib.sha256(raw).hexdigest(),
                    "stored_bytes":len(stored),"stored_sha256":hashlib.sha256(stored).hexdigest()},stored
        raw = gzip.decompress(body)
        alternate, alternate_body = repack(raw)
        self.assertEqual(read(alternate,alternate_body,**scope),rows)
        for key, value in [("tenant_id","tenant-b"),("source_db_id","db-b"),("router_id",8),("target_key","gateway"),("utc_hour","2026/12/06/18")]:
            with self.subTest(scope=key), self.assertRaises(ValueError):
                read(manifest,body,**{**scope,key:value})
        for key, value in [("rows",3),("rows",True),("first_id",2),("last_id",4),("object_key","forged"),
                           ("raw_sha256","0"*64),("stored_sha256","0"*64),("raw_bytes",1),("stored_bytes",10)]:
            with self.subTest(manifest_field=key), self.assertRaises(ValueError):
                read({**manifest,key:value},body,**scope)
        lines = raw.splitlines()
        for bad in [b"\n".join([lines[0],lines[2],lines[1]])+b"\n",
                    b"\n".join([lines[0],lines[1],lines[1]])+b"\n",
                    raw.replace(b'"router_id":7',b'"router_id":8'),raw[:-1],raw+b"\n",
                    b"\n".join([lines[0],b"{}"])+b"\n",raw.replace(b'"id":1',b'"id":1,"id":1')]:
            bad_manifest, bad_body = repack(bad)
            with self.assertRaises(ValueError):
                read(bad_manifest,bad_body,**scope)
        # A small declared raw length cannot authorize unbounded decompression.
        for bad_body in [gzip.compress(b"x"*(8*1024*1024),mtime=0),b"not gzip"]:
            bad_manifest = {**manifest,"stored_bytes":len(bad_body),"stored_sha256":hashlib.sha256(bad_body).hexdigest()}
            with self.assertRaises(ValueError):
                read(bad_manifest,bad_body,**scope)



    def test_offline_ping_snapshot_window(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE network_router_ping_samples (id INTEGER PRIMARY KEY,router_id INTEGER,event_id TEXT,target_key TEXT,target_label TEXT,target_address TEXT,status TEXT,latency_ms REAL,packet_loss REAL,source_timestamp TEXT,received_at TEXT)")
            db.executemany("INSERT INTO network_router_ping_samples VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                [(i,r,f"e{i}",t,"বাংলা",None,"online",0,None,s,"2026-12-07 00:00:00")
                 for i,r,t,s in [(1,7,"google","2026-12-07T06:15:00+06:00"),
                                 (2,8,"google","2026-12-07T00:10:00Z"),
                                 (3,7,"gateway","2026-12-07T00:15:00Z"),
                                 (4,7,"google","2026-12-07T01:00:00Z"),
                                 (5,7,"google","2026-12-07T00:20:00Z")]])
            db.commit()
            db.row_factory = sqlite3.Row
            scope = {"tenant_id":"tenant-a","source_db_id":"db-a","router_id":7,"after_id":0,"through_id":5}
            def read(**kw):
                return receiver.prepare_router_ping_snapshot_window(db, **{**scope, **kw})
            with self.assertRaises(ValueError):
                read()
            db.execute("BEGIN")
            with self.assertRaises(ValueError):
                read()
            db.rollback()
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            coverage, archives = read()
            self.assertEqual(coverage["rows"],4)
            self.assertEqual(coverage["archives"],[m for m,_ in archives])
            restored = []
            for manifest, body in archives:
                restored.extend(receiver.read_verified_router_ping_archive(manifest, body,
                    tenant_id=scope["tenant_id"], source_db_id=scope["source_db_id"], router_id=scope["router_id"],
                    target_key=manifest["target_key"], utc_hour=manifest["utc_hour"]))
            self.assertEqual(sorted(restored,key=lambda row:row["id"]),
                [dict(row) for row in db.execute("SELECT * FROM network_router_ping_samples WHERE router_id=7 ORDER BY id")])
            self.assertEqual([(m["target_key"],m["utc_hour"],m["rows"]) for m,_ in archives],
                [("gateway","2026/12/07/00",1),("google","2026/12/07/00",2),("google","2026/12/07/01",1)])
            self.assertEqual(read(),(coverage,archives))
            self.assertTrue(db.in_transaction)
            self.assertEqual(read(after_id=1,through_id=3)[0]["rows"],1)
            self.assertEqual(read(after_id=5,through_id=9)[0]["rows"],0)
            self.assertEqual(read(router_id=8)[0]["rows"],1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM network_router_ping_samples").fetchone()[0],5)
            for bad in [{"tenant_id":"../x"},{"source_db_id":None},{"router_id":True},{"after_id":-1},{"through_id":2**63},{"after_id":6}]:
                with self.subTest(scope=bad), self.assertRaises(ValueError):
                    read(**bad)
            db.rollback()
            db.execute("PRAGMA query_only=OFF")
            db.executemany("INSERT INTO network_router_ping_samples VALUES(?,7,?,'google','x',NULL,'online',0,0,'2026-12-07T00:00:00Z','2026-12-07 00:00:00')",
                [(i,f"e{i}") for i in range(6,515)])
            db.commit()
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            self.assertEqual(read(through_id=513)[0]["rows"],512)
            with self.assertRaises(ValueError):
                read(through_id=514)
            db.rollback()
            db.execute("PRAGMA query_only=OFF")
            db.execute("UPDATE network_router_ping_samples SET source_timestamp='2026-12-07 00:00:00' WHERE id=1")
            db.commit()
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            with self.assertRaises(ValueError):
                read()
            db.rollback()
            db.execute("PRAGMA query_only=OFF")
            db.execute("UPDATE network_router_ping_samples SET source_timestamp='2026-12-07T00:15:00Z' WHERE id=1")
            db.execute("ALTER TABLE network_router_ping_samples ADD COLUMN extra TEXT")
            db.commit()
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            with self.assertRaises(ValueError):
                read()


    def test_offline_ping_snapshot_preflight_bounds_source_bytes(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE network_router_ping_samples (id INTEGER PRIMARY KEY,router_id INTEGER,event_id TEXT,target_key TEXT,target_label TEXT,target_address TEXT,status TEXT,latency_ms REAL,packet_loss REAL,source_timestamp TEXT,received_at TEXT)")
            stamp = "2026-12-07T00:00:00Z"
            # Embedded NUL must not conceal the oversized suffix from length().
            db.executemany("INSERT INTO network_router_ping_samples VALUES(?,?,?,?,?,?,?,?,?,?,?)", [
                (1,7,"small","google","বাংলা",None,"online",0,None,stamp,stamp),
                (2,8,"foreign","google",b"x"*(4*1024*1024+1),None,"online",0,None,stamp,stamp),
                (3,7,"large","google","x\x00"+"y"*(4*1024*1024),None,"online",0,None,stamp,stamp),
            ])
            db.commit()
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            scope={"tenant_id":"tenant-a","source_db_id":"db-a","router_id":7,"after_id":0,"through_id":3}
            calls=[]
            db.set_trace_callback(calls.append)
            def read(**kw):
                return receiver.prepare_router_ping_snapshot_window(db,**{**scope,**kw})
            self.assertEqual(read(through_id=2)[0]["rows"],1)
            self.assertEqual(read(after_id=3,through_id=4)[0]["rows"],0)
            for changed in ({},{"router_id":8}):
                calls.clear()
                with self.assertRaisesRegex(ValueError,"source byte budget"):
                    read(**changed)
                self.assertFalse(any("SELECT * FROM main.network_router_ping_samples" in sql for sql in calls))
            self.assertTrue(db.in_transaction)
            db.set_trace_callback(None)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM network_router_ping_samples").fetchone()[0],3)

    def test_offline_ping_window_readback_reconciliation(self):
        scope = {"tenant_id":"tenant-a","source_db_id":"db-a","router_id":7,"after_id":0,"through_id":9}
        def row(id_, target):
            return {"id":id_,"router_id":7,"event_id":f"event-{id_}","target_key":target,
                    "target_label":"বাংলা","target_address":None,"status":"online",
                    "latency_ms":0,"packet_loss":None,"source_timestamp":"2026-12-07T00:00:00Z",
                    "received_at":"2026-12-07 00:00:03"}
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE network_router_ping_samples (id INTEGER PRIMARY KEY,router_id INTEGER,event_id TEXT,target_key TEXT,target_label TEXT,target_address TEXT,status TEXT,latency_ms REAL,packet_loss REAL,source_timestamp TEXT,received_at TEXT)")
            db.executemany("INSERT INTO network_router_ping_samples VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                           [tuple(row(i,t).values()) for i,t in [(1,"google"),(5,"google"),(7,"gateway")]])
            db.commit()
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            coverage, archives = receiver.prepare_router_ping_snapshot_window(db, **scope)
            bodies = {m["object_key"]:b for m,b in archives}
            verify = receiver.reconcile_router_ping_snapshot_window
            result = verify(coverage,bodies,**scope)
            self.assertEqual((result["rows"],result["verified_archives"]),(3,2))
            self.assertEqual(len(result["coverage_sha256"]),64)
            self.assertEqual(result,verify(coverage,dict(reversed(list(bodies.items()))),**scope))
            first,second = coverage["archives"]
            first_key,second_key = first["object_key"],second["object_key"]
            for bad in [{first_key:bodies[first_key]}, {**bodies,"extra":b"unknown"},
                        {**bodies,first_key:bodies[first_key][:-1]},
                        {first_key:bodies[second_key],second_key:bodies[first_key]}]:
                with self.assertRaises(ValueError):
                    verify(coverage,bad,**scope)
            for changed in [{"tenant_id":"tenant-b"},{"source_db_id":"db-b"},{"router_id":8},
                            {"after_id":1},{"through_id":10},{"router_id":True}]:
                with self.assertRaises(ValueError):
                    verify(coverage,bodies,**{**scope,**changed})
            for bad in [{**coverage,"rows":True},{**coverage,"rows":4},{**coverage,"rows":2},
                        {**coverage,"archives":[first,first]},
                        {**coverage,"archives":[first,{**second,"object_key":"different",
                                                        "target_key":first["target_key"]}]}]:
                with self.assertRaises(ValueError):
                    verify(bad,bodies,**scope)
            # Both objects can be independently valid, yet share a source ID
            # or include an ID outside the approved source window.
            for id_ in (7,10):
                bad_manifest,bad_body=receiver.prepare_router_ping_archive(
                    scope["tenant_id"],scope["source_db_id"],7,[row(id_,"google")])
                bad_coverage={**coverage,"rows":2,"archives":[first,bad_manifest]}
                with self.assertRaises(ValueError):
                    verify(bad_coverage,{first_key:bodies[first_key],bad_manifest["object_key"]:bad_body},**scope)
            empty_scope={**scope,"after_id":9,"through_id":10}
            empty_coverage,empty_archives=receiver.prepare_router_ping_snapshot_window(db,**empty_scope)
            self.assertEqual(empty_archives,[])
            self.assertEqual(verify(empty_coverage,{},**empty_scope)["rows"],0)
            self.assertTrue(db.in_transaction)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM network_router_ping_samples").fetchone()[0],3)


    def test_offline_ping_window_conditional_transfer(self):
        scope = {"tenant_id":"tenant-a","source_db_id":"db-a","router_id":7,"after_id":0,"through_id":3}
        def row(id_, target):
            return {"id":id_,"router_id":7,"event_id":f"event-{id_}","target_key":target,
                    "target_label":"বাংলা","target_address":None,"status":"online",
                    "latency_ms":0,"packet_loss":None,"source_timestamp":"2026-12-07T00:00:00Z",
                    "received_at":"2026-12-07 00:00:03"}
        archives = [receiver.prepare_router_ping_archive("tenant-a","db-a",7,[row(i,t)])
                    for i,t in [(1,"gateway"),(3,"google")]]
        coverage = {**scope,"format":"router-ping-window-v1","rows":2,
                    "archives":[m for m,_ in archives]}
        prepared = {m["object_key"]:b for m,b in archives}
        first, second = prepared
        remote, calls = {}, []
        def put(key, body):
            calls.append(("put",key))
            if key in remote:
                return False
            remote[key] = body
            return True
        def get(key, maximum):
            calls.append(("get",key,maximum))
            self.assertEqual(maximum,len(prepared[key])+1)
            return remote[key][:maximum]
        def transfer(c=coverage,p=prepared,*,writer=put,reader=get,authorized=scope):
            return receiver.transfer_verified_router_ping_window(
                c,p,create_if_absent=writer,read_bounded=reader,**authorized)
        for bad in [{first:prepared[first]}, {**prepared,second:prepared[second][:-1]},
                    {**prepared,"extra":b"x"}]:
            with self.assertRaises(ValueError):
                transfer(p=bad)
        with self.assertRaises(ValueError):
            transfer(authorized={**scope,"router_id":8})
        self.assertEqual(calls,[])
        self.assertEqual(remote,{})
        def lost(key, body):
            put(key,body)
            raise TimeoutError("fixture response lost after create")
        with self.assertRaises(TimeoutError):
            transfer(writer=lost)
        self.assertEqual(remote,{first:prepared[first]})
        self.assertEqual(transfer()["verified_remote_archives"],2)
        self.assertEqual(remote,prepared)
        self.assertEqual(transfer()["verified_remote_archives"],2)
        self.assertEqual(remote,prepared)
        remote[first] = b"conflict"
        before = dict(remote)
        with self.assertRaises(ValueError):
            transfer()
        self.assertEqual(remote,before)
        remote[first] = prepared[first]
        with self.assertRaises(ValueError):
            transfer(writer=lambda *_:None)
        def unavailable(*_):
            raise OSError("fixture readback unavailable")
        with self.assertRaises(OSError):
            transfer(reader=unavailable)
        self.assertEqual(remote,prepared)
        calls.clear()
        with self.assertRaises(ValueError):
            transfer(p={first:b"x"*(receiver.PING_WINDOW_TRANSFER_MAX_BYTES+1)})
        self.assertEqual(calls,[])
        self.assertEqual(transfer(c={**coverage,"rows":0,"archives":[]},p={})["verified_remote_archives"],0)
        self.assertEqual(calls,[])



    def test_offline_ping_archive_spool_restart_and_receipt(self):
        scope = {"tenant_id":"tenant-a","source_db_id":"db-a","router_id":7,"after_id":0,"through_id":3}
        def row(id_, target, latency=0):
            return {"id":id_,"router_id":7,"event_id":f"event-{id_}","target_key":target,
                    "target_label":"বাংলা","target_address":None,"status":"online",
                    "latency_ms":latency,"packet_loss":None,"source_timestamp":"2026-12-07T00:00:00Z",
                    "received_at":"2026-12-07 00:00:03"}
        def fixture(latency=0):
            archives = [receiver.prepare_router_ping_archive("tenant-a","db-a",7,[row(i,t,latency)])
                        for i,t in [(1,"gateway"),(3,"google")]]
            return ({**scope,"format":"router-ping-window-v1","rows":2,
                     "archives":[m for m,_ in archives]},
                    {m["object_key"]:b for m,b in archives})
        coverage, prepared = fixture()
        remote, calls = {}, []
        def put(key, body):
            calls.append(("put",key))
            exists = key in remote
            remote.setdefault(key,body)
            return not exists
        def get(key, maximum):
            calls.append(("get",key))
            return remote[key][:maximum]
        def lost(key, body):
            put(key,body)
            raise TimeoutError("fixture lost response after conditional create")
        def stage(db, c=coverage, p=prepared, **kw):
            return receiver.stage_ping_archive_window(db,c,p,**scope,
                **{"destination_id":"private-r2-a","max_windows":2,"max_bytes":1048576,**kw})
        def deliver(db, **kw):
            return receiver.deliver_staged_ping_archive_window(db,**{
                **scope,"destination_id":"private-r2-a","create_if_absent":put,"read_bounded":get,
                "authorize_window":lambda key: True,**kw})
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"receiver.db"
            def open_db():
                db = sqlite3.connect(path)
                db.execute("PRAGMA synchronous=FULL")
                return db
            with closing(open_db()) as db:
                receiver.initialize_ping_archive_spool(db)
                with self.assertRaises(ValueError):
                    stage(db,max_bytes=1)
                self.assertEqual(db.execute("SELECT count(*) FROM ping_archive_windows").fetchone()[0],0)
                self.assertTrue(stage(db))
                self.assertFalse(stage(db))
                with self.assertRaises(receiver.EventConflict):
                    stage(db,*fixture(99))
                with self.assertRaises(ValueError):
                    deliver(db,destination_id="private-r2-b")
                with self.assertRaises(ValueError):
                    deliver(db,tenant_id="tenant-b")
                self.assertEqual(calls,[])
                with self.assertRaises(PermissionError):
                    deliver(db,authorize_window=lambda key: False)
                with self.assertRaises(PermissionError):
                    deliver(db,authorize_window=lambda key: 1)
                self.assertEqual(calls,[])
                with self.assertRaises(TimeoutError):
                    deliver(db,create_if_absent=lost)
                self.assertIsNone(db.execute("SELECT receipt FROM ping_archive_windows").fetchone()[0])
                self.assertFalse(db.in_transaction)
            with closing(open_db()) as db:
                db.execute("CREATE TRIGGER fixture_fail_receipt BEFORE UPDATE ON ping_archive_windows BEGIN SELECT RAISE(ABORT,'fixture'); END")
                db.commit()
                with self.assertRaises(sqlite3.Error):
                    deliver(db)
                self.assertEqual(remote,prepared)
                self.assertIsNone(db.execute("SELECT receipt FROM ping_archive_windows").fetchone()[0])
                self.assertFalse(db.in_transaction)
                db.execute("DROP TRIGGER fixture_fail_receipt")
                db.commit()
                granted = True
                def revoke_after_last_read(key, maximum):
                    nonlocal granted
                    data = get(key, maximum)
                    if key == coverage["archives"][-1]["object_key"]:
                        granted = False
                    return data
                with self.assertRaises(PermissionError):
                    deliver(db,authorize_window=lambda key: granted,read_bounded=revoke_after_last_read)
                self.assertIsNone(db.execute("SELECT receipt FROM ping_archive_windows").fetchone()[0])
            with closing(open_db()) as db:
                receipt=deliver(db)
                self.assertEqual(receipt["destination_id"],"private-r2-a")
                self.assertEqual(receipt["verified_remote_archives"],2)
                self.assertEqual(remote,prepared)
            with closing(open_db()) as db:
                count=len(calls)
                self.assertEqual(deliver(db),receipt)
                with self.assertRaises(PermissionError):
                    deliver(db,authorize_window=lambda key: False)
                self.assertEqual(len(calls),count)
                db.execute("UPDATE ping_archive_windows SET receipt='{}'")
                db.commit()
                with self.assertRaises(ValueError):
                    deliver(db)
                self.assertEqual(len(calls),count)
                self.assertEqual(db.execute("SELECT count(*) FROM ping_archive_windows").fetchone()[0],1)
        with closing(sqlite3.connect(":memory:")) as db:
            with self.assertRaises(ValueError):
                receiver.initialize_ping_archive_spool(db)


    def test_offline_pending_ping_archive_windows_restart_scope(self):
        base = {"tenant_id":"tenant-a","source_db_id":"db-a","router_id":7}
        destination = "private-r2-a"
        def scope(after_id, through_id, **kw):
            return {**base,"after_id":after_id,"through_id":through_id,**kw}
        def stage(db, window, target=destination):
            coverage = {**window,"format":"router-ping-window-v1","rows":0,"archives":[]}
            return receiver.stage_ping_archive_window(db,coverage,{},destination_id=target,
                max_windows=10,max_bytes=1048576,**window)
        def no_io(*_):
            self.fail("Empty window must not perform remote IO")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"pending.db"
            def open_db():
                db = sqlite3.connect(path)
                db.execute("PRAGMA synchronous=FULL")
                return db
            with closing(open_db()) as db:
                receiver.initialize_ping_archive_spool(db)
                for window in (scope(10,20),scope(2,9),scope(0,1),
                        scope(0,5,tenant_id="tenant-b"),scope(0,5,source_db_id="db-b"),
                        scope(0,5,router_id=8)):
                    self.assertTrue(stage(db,window))
                self.assertTrue(stage(db,scope(0,5),"private-r2-b"))
                with self.assertRaises(PermissionError):
                    receiver.deliver_staged_ping_archive_window(db,**scope(0,1),
                        destination_id=destination,create_if_absent=no_io,read_bounded=no_io,
                        authorize_window=lambda key: False)
                receiver.deliver_staged_ping_archive_window(db,**scope(0,1),
                    destination_id=destination,create_if_absent=no_io,read_bounded=no_io,
                    authorize_window=lambda key: True)
            with closing(open_db()) as db:
                def pending(**kw):
                    return receiver.list_pending_ping_archive_windows(db,**{
                        **base,"destination_id":destination,"limit":100,**kw})
                before = db.total_changes
                self.assertEqual(pending(),[scope(2,9),scope(10,20)])
                self.assertEqual(pending(limit=1),[scope(2,9)])
                self.assertEqual(pending(tenant_id="tenant-b"),[scope(0,5,tenant_id="tenant-b")])
                self.assertEqual(pending(source_db_id="db-b"),[scope(0,5,source_db_id="db-b")])
                self.assertEqual(pending(router_id=8),[scope(0,5,router_id=8)])
                self.assertEqual(pending(destination_id="private-r2-b"),[scope(0,5)])
                self.assertEqual(pending(router_id=99),[])
                for invalid in (0,101,True):
                    with self.assertRaises(ValueError):
                        pending(limit=invalid)
                self.assertEqual(db.total_changes,before)
                self.assertFalse(db.in_transaction)
                db.execute("INSERT INTO ping_archive_windows VALUES('bad','{}',X'01',NULL)")
                db.commit()
                with self.assertRaises(ValueError):
                    pending()



class PingArchiveR2TransportTests(unittest.TestCase):
    def test_conditional_scope_and_bounded_readback(self):
        import io

        class FakeError(Exception):
            def __init__(self, status, code):
                self.response = {"ResponseMetadata": {"HTTPStatusCode": status},
                                 "Error": {"Code": code}}

        class FakeClient:
            def __init__(self):
                self.data = {}
                self.calls = []
                self.fail = None
                self.last_stream = None
                self.declared_length = None

            def put_object(self, **kw):
                self.calls.append(("put", kw))
                if self.fail:
                    raise self.fail
                if kw["Key"] in self.data:
                    raise FakeError(412, "PreconditionFailed")
                self.data[kw["Key"]] = kw["Body"]
                return {"ResponseMetadata": {"HTTPStatusCode": 200}}

            def get_object(self, **kw):
                self.calls.append(("get", kw))
                if self.fail:
                    raise self.fail
                data = self.data[kw["Key"]]
                self.last_stream = io.BytesIO(data)
                return {"ResponseMetadata": {"HTTPStatusCode": 200},
                        "ContentLength": len(data) if self.declared_length is None else self.declared_length,
                        "Body": self.last_stream}

        client = FakeClient()
        granted = True
        checks = []

        def authorize(binding, operation, key):
            checks.append((binding, operation, key))
            return granted

        adapter = receiver.PingArchiveR2Transport(client, bucket="archive-test",
            destination_id="dest", tenant_id="tenant", source_db_id="source",
            router_id=7, authorize=authorize)
        key = "telemetry/private/v1/tenant/source/router/7/ping/google/2026/12/07/01/" + "a"*64 + ".jsonl.gz"
        for foreign in (key.replace("/tenant/", "/other/"), key.replace("/router/7/", "/router/8/"),
                        key.replace("/google/", "/../"), key+"?x"):
            with self.assertRaises(ValueError):
                adapter.create_if_absent(foreign, b"abc")
        self.assertFalse(client.calls)
        self.assertTrue(adapter.create_if_absent(key, b"abc"))
        self.assertFalse(adapter.create_if_absent(key, b"different"))
        self.assertEqual(client.calls[0][1]["IfNoneMatch"], "*")
        self.assertEqual(checks[0][0], ("dest", "tenant", "source", 7, "archive-test"))
        self.assertEqual(adapter.read_bounded(key, 4), b"abc")
        self.assertTrue(client.last_stream.closed)
        for length in (5, 2, 4, -1, True):
            client.declared_length = length
            with self.assertRaises(RuntimeError):
                adapter.read_bounded(key, 4)
            self.assertTrue(client.last_stream.closed)
        for error in (FakeError(403, "AccessDenied"), FakeError(409, "ObjectLockedByBucketPolicy"),
                      FakeError(412, "Other"), TimeoutError()):
            client.fail = error
            with self.assertRaises(RuntimeError):
                adapter.create_if_absent(key, b"abc")
        count = len(client.calls)
        granted = False
        with self.assertRaises(PermissionError):
            adapter.read_bounded(key, 4)
        with self.assertRaises(PermissionError):
            adapter.create_if_absent(key, b"abc")
        self.assertEqual(len(client.calls), count)
        # Empty windows and saved receipts must also require the exact grant.
        scope = {"tenant_id":"tenant","source_db_id":"source","router_id":7,
                 "after_id":0,"through_id":1}
        coverage = {**scope,"format":"router-ping-window-v1","rows":0,"archives":[]}
        with tempfile.TemporaryDirectory() as tmp, closing(sqlite3.connect(Path(tmp)/"bound.db")) as db:
            db.execute("PRAGMA synchronous=FULL")
            receiver.initialize_ping_archive_spool(db)
            receiver.stage_ping_archive_window(db,coverage,{},destination_id="dest",
                max_windows=10,max_bytes=1048576,**scope)
            grants = []
            def allow(binding, key):
                grants.append((binding, key))
                return True
            with self.assertRaises(PermissionError):
                adapter.deliver_staged_window(db,after_id=0,through_id=1,
                    authorize_window=lambda *_:False)
            receipt = adapter.deliver_staged_window(db,after_id=0,through_id=1,authorize_window=allow)
            self.assertEqual(receipt["destination_id"],"dest")
            self.assertTrue(grants)
            self.assertTrue(all(binding == ("dest","tenant","source",7,"archive-test")
                and receiver.parse_event(key) == {**scope,"destination_id":"dest"} for binding,key in grants))
            with self.assertRaises(PermissionError):
                adapter.deliver_staged_window(db,after_id=0,through_id=1,
                    authorize_window=lambda *_:False)
            self.assertEqual(len(client.calls),count)


if __name__ == "__main__":
    unittest.main()
