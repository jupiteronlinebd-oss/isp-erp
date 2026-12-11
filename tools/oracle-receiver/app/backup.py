import os
import shutil
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime, timezone, timedelta
from pathlib import Path


def backup_file(source, destination):
    descriptor, temporary_path = tempfile.mkstemp(prefix=".receiver-", suffix=".tmp", dir=destination.parent)
    os.close(descriptor)
    temporary = Path(temporary_path)
    try:
        with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as src:
            with closing(sqlite3.connect(temporary)) as dst:
                src.backup(dst)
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
    main()
