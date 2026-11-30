from contextlib import closing
import sqlite3
import shutil
from datetime import datetime, timezone, timedelta
from pathlib import Path

root = Path("/opt/jupiterbd-collector")
source = root / "data/receiver.db"
backup_dir = root / "backups"

if not source.is_file():
    raise SystemExit("ERROR: Receiver database missing")

backup_dir.mkdir(parents=True, exist_ok=True)

now = datetime.now(timezone.utc)
destination = backup_dir / (
    "receiver-" + now.strftime("%Y%m%d-%H%M%S") + ".db"
)

free = shutil.disk_usage(root).free
if free < 2 * 1024**3:
    raise SystemExit("ERROR: Less than 2 GB free disk")

try:
    with closing(sqlite3.connect(source)) as src:
        with closing(sqlite3.connect(destination)) as dst:
            src.backup(dst)

    destination.chmod(0o600)

    with closing(sqlite3.connect(destination)) as db:
        result = db.execute("PRAGMA integrity_check").fetchone()[0]

    if result != "ok":
        raise RuntimeError("Backup integrity check failed")

    print("BACKUP PASS:", destination.name)

    cutoff = now - timedelta(days=7)
    for file in backup_dir.glob("receiver-*.db"):
        if datetime.fromtimestamp(
            file.stat().st_mtime, timezone.utc
        ) < cutoff:
            file.unlink()
except Exception:
    destination.unlink(missing_ok=True)
    raise
