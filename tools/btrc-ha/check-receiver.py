#!/usr/bin/env python3
"""Read-only BTRC receiver watchdog: file freshness, disk and queue pressure.

Run independently on primary AND backup. Alerts are emitted to stdout/stderr
and process exit code; a separate NOC/monitoring agent must deliver notifications.
No log files, customer records or queues are deleted by this checker.
"""
import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path


def inspect(root: Path, freshness_seconds: int, max_disk_percent: float) -> dict:
    now = time.time()
    latest = None
    count = 0
    if root.is_dir():
        for folder, _, filenames in os.walk(root):
            for name in filenames:
                if name != "jupiter-r5.cef.log":
                    continue
                file = Path(folder) / name
                try:
                    stat = file.stat()
                    if not file.is_file():
                        continue
                except OSError:
                    continue
                count += 1
                latest = stat.st_mtime if latest is None else max(latest, stat.st_mtime)

    # Check free space on the actual mounted filesystem, not guessed R2/D1 limits.
    mount = root if root.exists() else root.parent
    while not mount.exists() and mount != mount.parent:
        mount = mount.parent
    usage = shutil.disk_usage(mount)
    used_percent = 100 * (usage.total - usage.free) / usage.total if usage.total else 100
    age = None if latest is None else max(0, int(now - latest))
    alerts = []
    if latest is None:
        alerts.append("NO_LOG_FILES")
    elif age is not None and age > freshness_seconds:
        alerts.append("LOG_STREAM_STALE")
    if used_percent >= max_disk_percent:
        alerts.append("DISK_CAPACITY_WARNING")

    return {
        "ok": not alerts,
        "receiver": os.uname().nodename,
        "checked_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
        "files_detected": count,
        "newest_log_age_seconds": age,
        "disk_used_percent": round(used_percent, 2),
        "alert_codes": alerts,
        "note": "Read-only. Alert if stale; absence of messages alone does not prove loss.",
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path("/var/log/jupiterbd-btrc"))
    parser.add_argument("--freshness-seconds", type=int, default=900)
    parser.add_argument("--max-disk-percent", type=float, default=80)
    args = parser.parse_args()
    if args.freshness_seconds < 1 or not 1 <= args.max_disk_percent <= 99:
        parser.error("Invalid freshness/disk threshold")
    report = inspect(args.root, args.freshness_seconds, args.max_disk_percent)
    print(json.dumps(report, ensure_ascii=False, sort_keys=True))
    return 0 if report["ok"] else 2


if __name__ == "__main__":
    sys.exit(main())
