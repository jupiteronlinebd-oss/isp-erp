#!/usr/bin/env python3
"""Verify a pre-release D1 backup and rehearse the collector migrations on Oracle."""
import datetime
from contextlib import closing
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import tempfile


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


scripts = Path(__file__).resolve().parents[1]
vault = module("vault", scripts / "mikrotik/collector-vault.py")
planner = module("planner", scripts / "collector-release-plan.py")
release = "8caf74a3bbf5d4a8036d2289c777439e4ae27a76"
db_id = "12bd8dda-c561-44aa-ba1b-8786ff61e6ae"


def rehearse(original, second):
    shutil.copyfile(original, second)
    with closing(sqlite3.connect(second)) as cx:
        cx.execute("PRAGMA foreign_keys=ON")
        plan = planner.plan(cx)
        for _ in range(2):
            cx.executescript(planner.plan(cx))
        if planner.plan(cx) or cx.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("Rehearsal postflight failed")
        if cx.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Rehearsal has a foreign key violation")
        return plan


def run():
    os.umask(0o077)
    qa = Path("/var/lib/jupiter-oracle-qa")
    if (qa / "qualified").read_text().strip() != release:
        raise ValueError("Unexpected Oracle-qualified release")
    config = json.loads((qa / "source/build/server/wrangler.json").read_text())
    if config.get("name") != "isp-erp" or not any(
        b["binding"] == "DB" and b["database_id"] == db_id for b in config["d1_databases"]
    ):
        raise ValueError("Oracle artifact points at a different database")
    state = Path(os.environ["STATE_DIRECTORY"])
    credentials = Path(os.environ["CREDENTIALS_DIRECTORY"])
    key = Path(os.environ["CONFIGURATION_DIRECTORY"]) / "backup-passphrase"
    if not key.exists():
        with key.open("x") as f:
            f.write(secrets.token_hex(32) + "\n")
            f.flush()
            os.fsync(f.fileno())
    if key.is_symlink() or key.stat().st_uid or key.stat().st_mode & 0o077 or key.stat().st_size != 65:
        raise ValueError("Unexpected backup key ownership, mode or length")
    cfg = {"account": (credentials / "account").read_text().strip(),
           "database": db_id, "d1_token": (credentials / "token").read_text().strip(),
           "max_sql_bytes": shutil.disk_usage(state).free // 4}
    if cfg["account"] != "4cef4754dcb4078128b3ce8bc10269a8":
        raise ValueError("Unexpected deployment account")
    vault_config = Path("/etc/jupiter-collector-vault/vault.json")
    if vault_config.exists():
        if vault_config.is_symlink() or vault_config.stat().st_uid or vault_config.stat().st_mode & 0o077:
            raise ValueError("Unexpected vault credential ownership or mode")
        saved = json.loads(vault_config.read_text())
        if (saved["tenant"], saved["account"], saved["database"]) == ("owner_standalone", cfg["account"], db_id):
            cfg["d1_token"] = saved["d1_token"]
    if not shutil.which("gpg"):
        raise RuntimeError("GnuPG is missing")
    available = shutil.disk_usage(state).free
    size = 1
    for pragma in ("page_size", "page_count"):
        result = vault.export_call(cfg, "query", {"sql": "PRAGMA " + pragma})
        size *= int(result[0]["results"][0][pragma])
    if available < size * 6:
        raise RuntimeError("Insufficient private workspace for a full export and two restore copies")
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        work = Path(tmp)
        home = work / "gnupg"
        home.mkdir(mode=0o700)
        cmd = ["gpg", "--homedir", str(home), "--batch", "--no-tty", "--pinentry-mode", "loopback",
               "--no-symkey-cache", "--passphrase-file", str(key)]
        epoch = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        snapshot = state / (release[:12] + "-" + epoch)
        stage = work / "archive"
        stage.mkdir(mode=0o700)
        dump = work / "database.sql"
        archive = stage / "database.sql.gpg"
        print("Exporting production D1", flush=True)
        bookmark = vault.download_sql(cfg, dump)
        sql_hash = vault.hash_file(dump)
        if not bookmark or not dump.stat().st_size:
            raise ValueError("Incomplete export")
        subprocess.run([*cmd, "--cipher-algo", "AES256", "--output", str(archive), "--symmetric", str(dump)], check=True)
        dump.unlink()
        subprocess.run([*cmd, "--output", str(dump), "--decrypt", str(archive)], check=True)
        if vault.hash_file(dump) != sql_hash:
            raise ValueError("Decrypted backup SHA-256 differs from export")
        print("Restoring and checking an isolated SQLite database", flush=True)
        original = work / "restored.sqlite"
        proof = vault.restore_sql(dump, original)
        plan = rehearse(original, work / "rehearsal.sqlite")
        (stage / "reviewed-plan.sql").write_text(plan, encoding="utf-8")
        receipt = {"release": release, "database": db_id, "export_bookmark": bookmark,
                   "sql_sha256": sql_hash, "ciphertext_sha256": vault.hash_file(archive),
                   "plan_sha256": vault.hash_file(stage / "reviewed-plan.sql"),
                   "verified_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                   "restore": proof, "migrations": list(planner.RELEASE)}
        (stage / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
        stage.rename(snapshot)
        print("PASS full backup, isolated restore, integrity and repeat migration rehearsal", flush=True)
        print(json.dumps({k: v for k, v in receipt.items() if k != "restore"}), flush=True)
        print("Private backup and receipt: " + str(snapshot), flush=True)


if __name__ == "__main__":
    with open("/run/lock/jupiter-oracle-release.lock", "rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        run()
