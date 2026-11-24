import datetime as dt
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from contextlib import closing
spec=importlib.util.spec_from_file_location("adapter",Path(__file__).with_name("oracle-log-readonly-adapter.py"))
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
class AdapterTest(unittest.TestCase):
    def test_existing_receiver_read_only_and_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"receiver.db"
            now=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
            record={"private_ip":"10.0.0.1","private_port":0,"public_ip":"203.0.113.1","public_port":60000,"protocol":"tcp","mapping_started_at":now}
            event={"event_id":"event1","source":"source-a","event_type":"nat_mapping_batch","timestamp":now,"records":[record]}
            with closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE events(event_id TEXT PRIMARY KEY,source TEXT NOT NULL,payload TEXT NOT NULL,received_at TEXT NOT NULL)")
                db.executemany("INSERT INTO events VALUES(?,?,?,?)",[
                    ("event1","source-a",json.dumps(event),now),
                    ("event2","source-a",json.dumps({"event_id":"event2","source":"source-a","raw":"unsupported"}),now),
                    ("event3","source-b",json.dumps({**event,"event_id":"event3","source":"source-b"}),now),
                    ("event4","source-a",json.dumps({**event,"event_id":"event4"}),now)])
                db.commit()
            before=path.read_bytes()
            with closing(a.open_receiver(path)) as db:
                with self.assertRaises(sqlite3.OperationalError):db.execute("DELETE FROM events")
                view=a.examine(db,"source-a",0,100)
                self.assertEqual((view["eligible"],view["unsupported"],view["examined"]),(2,1,3))
                with closing(a.forwarder.open_spool(Path(tmp)/"spool.db",1,"source-a")) as spool:
                    staged=a.examine(db,"source-a",0,100,spool,"source-a")
                    self.assertEqual((staged["staged"],staged["blocked_at"],staged["last_rowid"]),(1,2,1))
                    again=a.examine(db,"source-a",0,100,spool,"source-a")
                    self.assertEqual(again["duplicate"],1)
                    self.assertEqual(spool.execute("SELECT COUNT(*) FROM spool").fetchone()[0],1)
            self.assertEqual(path.read_bytes(),before)
if __name__=="__main__":unittest.main()
