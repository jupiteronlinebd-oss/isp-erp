import argparse
import logging
import os
import re
import time
import shutil
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime, timezone, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def refresh_snapshot(url, token, destination, open_request=None):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.password is not None or parsed.path != "/history-snapshot"
            or parsed.query or parsed.fragment or not re.fullmatch(r"[A-Za-z0-9_-]{32,256}", token)):
        raise ValueError("Invalid snapshot source configuration")

    open_request = open_request or build_opener(NoRedirect()).open
    request = Request(url, headers={"Authorization": "Bearer " + token})
    deadline = time.monotonic() + 120
    with tempfile.NamedTemporaryFile(dir=destination.parent, prefix=".snapshot-", delete=False) as output:
        path = Path(output.name)
        try:
            with open_request(request, timeout=10) as response:
                lengths = response.headers.get_all("Content-Length", [])
                if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
                    raise ValueError("Snapshot length required")
                size = int(lengths[0])
                if not 0 < size <= MAX_SNAPSHOT_BYTES:
                    raise ValueError("Snapshot exceeds size limit")
                remaining = size
                while remaining:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Snapshot transfer timed out")
                    chunk = response.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ValueError("Snapshot transfer was incomplete")
                    output.write(chunk)
                    remaining -= len(chunk)
            output.flush()
            output.close()
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
                db.execute("PRAGMA trusted_schema=OFF")
                required = {"telemetry", "nms_rollup", "pppoe_session_facts"}
                tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
                if db.execute("PRAGMA integrity_check").fetchone() != ("ok",) or not required <= tables:
                    raise ValueError("Invalid receiver telemetry backup")
            with path.open("rb+") as snapshot:
                os.fsync(snapshot.fileno())
            os.replace(path, destination)
        finally:
            output.close()
            path.unlink(missing_ok=True)


def repeat_snapshot_job(job):
    interval = int(os.environ.get("COLLECTOR_HISTORY_SNAPSHOT_INTERVAL", "60"))
    if not 15 <= interval <= 3600:
        raise SystemExit("Snapshot interval must be between 15 and 3600 seconds")
    while True:
        try:
            job()
        except (OSError, ValueError, sqlite3.Error) as error:
            logging.warning("Snapshot refresh failed (%s); retaining existing backup", type(error).__name__)
        time.sleep(interval)



def backup_file(source, destination):
    descriptor, temporary_path = tempfile.mkstemp(prefix=".receiver-", suffix=".tmp", dir=destination.parent)
    os.close(descriptor)
    temporary = Path(temporary_path)
    try:
        with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as src:
            with closing(sqlite3.connect(temporary)) as dst:
                src.backup(dst)
                dst.execute("PRAGMA journal_mode=DELETE")
                if dst.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                    raise RuntimeError("Backup integrity check failed")
        temporary.chmod(0o600)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    root = Path("/opt/jupiterbd-collector")
    source = root / "data/receiver.db"
    telemetry = source.with_name(source.name + ".telemetry")
    backup_dir = root / "backups"
    if not source.is_file():
        raise SystemExit("ERROR: Receiver database missing")
    if shutil.disk_usage(root).free < 2 * 1024**3:
        raise SystemExit("ERROR: Less than 2 GB free disk")
    backup_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    now = datetime.now(timezone.utc)
    timestamp = now.strftime("%Y%m%d-%H%M%S")
    sources = [(source, "receiver")]
    if telemetry.is_file():
        sources.append((telemetry, "receiver-telemetry"))
    for database, prefix in sources:
        destination = backup_dir / f"{prefix}-{timestamp}.db"
        backup_file(database, destination)
        print("BACKUP PASS:", destination.name)
    cutoff = now - timedelta(days=7)
    for file in backup_dir.glob("receiver-*.db"):
        if datetime.fromtimestamp(file.stat().st_mtime, timezone.utc) < cutoff:
            file.unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--follow", action="store_true", help="Periodically refresh a read-only standby snapshot")
    mode.add_argument("--publish", action="store_true", help="Periodically publish the primary telemetry backup")
    args = parser.parse_args()
    if args.follow:
        destination = Path(os.environ["COLLECTOR_HISTORY_SNAPSHOT"]).absolute()
        source = os.environ["COLLECTOR_HISTORY_SNAPSHOT_URL"]
        token = os.environ["COLLECTOR_HISTORY_SNAPSHOT_TOKEN"]
        repeat_snapshot_job(lambda: refresh_snapshot(source, token, destination))
    elif args.publish:
        source = Path(os.environ.get("COLLECTOR_DB_PATH", "/data/receiver.db") + ".telemetry").resolve()
        destination = Path(os.environ["COLLECTOR_HISTORY_EXPORT_FILE"]).resolve()
        if source == destination:
            parser.error("The export file must differ from the live database")
        repeat_snapshot_job(lambda: backup_file(source, destination))
    else:
        main()
