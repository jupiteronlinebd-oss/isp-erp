#!/usr/bin/env python3
"""Persist only release metadata that may be displayed in the ERP."""
import datetime
import os
import re
import sqlite3
import sys
import uuid
from pathlib import Path

def record(directory, sha, stage, outcome, detail=""):
    if not re.fullmatch(r"[a-f0-9]{40}|unknown", sha):
        raise ValueError("Invalid revision")
    if not re.fullmatch(r"[a-z-]{1,32}", stage) or outcome not in {"started","passed","failed","held"}:
        raise ValueError("Invalid release event")
    if not re.fullmatch(r"[A-Za-z0-9_./-]{0,120}", detail):
        raise ValueError("Invalid check name")
    os.umask(0o022)
    with sqlite3.connect(Path(directory) / "events.db") as db:
        db.execute("CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT,sha TEXT,stage TEXT,outcome TEXT,detail TEXT,stamp TEXT)")
        db.execute("INSERT INTO events(id,sha,stage,outcome,detail,stamp) VALUES(?,?,?,?,?,?)",
                   (str(uuid.uuid4()), sha, stage, outcome, detail, datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")))
        db.execute("DELETE FROM events WHERE seq<=(SELECT MAX(seq)-4096 FROM events)")

if __name__=="__main__":
    record(*sys.argv[1:])
