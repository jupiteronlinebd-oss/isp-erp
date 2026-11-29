# Installation recovery agent

Run on an operator-managed Linux host with Node 22.16+ and Python 3.9+. Create two private, disjoint directories owned by a dedicated service account. Mount the archive directory on independent backup storage. Use one agent for each tenant and recovery directory. Keep the database source, agent configuration, encrypted archive root and isolated recovery root separate.

Set a random 32-byte hex archive key in the management host's secret store and retain a protected recovery copy. Set a separate high-entropy agent token on the host and in the installation Worker's `RECOVERY_AGENT_TOKEN` secret. The latter enables the permission-controlled Disaster recovery link in Backup & Recovery. The sample contains variable names only.

```json
{
  "tenant": "installation-id",
  "erp_origin": "https://erp.example.invalid",
  "archive_root": "/mnt/recovery-archives",
  "recovery_root": "/srv/recovery-slots",
  "export_config": "/srv/erp/exported-configuration.json",
  "key_env": "INSTALLATION_ARCHIVE_KEY",
  "token_env": "INSTALLATION_RECOVERY_TOKEN",
  "sqlite_source": "/srv/erp/business.sqlite"
}
```

For Cloudflare D1 remove `sqlite_source` and set `cloudflare` to an object with `account`, `database` and `token_env` identifying the authorized export. An optional exact `download_host` supports an installation-verified export hostname. The official D1 export can temporarily interrupt database queries; set an appropriate maintenance interval. The SQLite option uses its online backup API. Configure `export_config` to point to the intended installation configuration export. Document/R2 object recovery uses the repository's separate document backup path.

Run the host service under a supervisor, using its single-process lock:

```sh
flock --nonblock /srv/recovery-slots/installation.lock node tools/disaster-recovery/agent.mjs /etc/erp/recovery.json
```

In Backup & Recovery → Disaster recovery, enter a positive interval in hours or queue a manual backup. Every encrypted archive is authenticated, decrypted and checked using SQLite integrity/foreign-key checks and the ERP installation identity. An archive becomes selectable after verification. Restore writes a separate database and configuration slot. Roll back verifies the previous slot and atomically changes the isolated `active.json` pointer. Perform any live cutover under the operator's separate recovery procedure. Repeated backup/restore/rollback jobs use the same archive or job identity. Allow sufficient staging space for the source snapshot, verification copy and encrypted output. The host applies its own backup-media retention and key custody policy.
