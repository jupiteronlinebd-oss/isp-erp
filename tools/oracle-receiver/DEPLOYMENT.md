# Receiver code deployment

Use the existing `Oracle BTRC receiver manual deployment` workflow after the exact
reviewed change is integrated and qualified. It remains restricted to `main`, the
`oracle-receiver-production` environment and the approved Oracle ARM64 runner.
The existing pinned SSH host verification, private per-run credentials and manual
`DEPLOY-ORACLE-RECEIVER` confirmation remain in force.

The complete code package is:

| Repository source | Installed path below `/opt/jupiterbd-collector/app` |
| --- | --- |
| `tools/oracle-receiver/app/receiver.py` | `receiver.py` |
| `tools/oracle-receiver/app/backup.py` | `backup.py` |
| `tools/oracle-receiver/app/history.py` | `history.py` |
| `tools/oracle-receiver/app/history_series.py` | `history_series.py` |
| `tools/oracle-receiver/app/history_live.py` | `history_live.py` |
| `tools/disaster-recovery/module_stage.py` | `recovery/module_stage.py` |
| `tools/disaster-recovery/module_reconcile.py` | `recovery/module_reconcile.py` |
| `tools/disaster-recovery/module_plan.py` | `recovery/module_plan.py` |
| `tools/disaster-recovery/snapshot.py` | `recovery/snapshot.py` |

The script validates every input before replacing active code, clones the existing
app into a private directory on the same filesystem, and replaces only these code
files in the clone. Other installed app files and directory permissions are kept.
Old bytecode caches for the replaced Python modules are removed from the clone.
It probes Linux `renameat2(RENAME_EXCHANGE)` support before touching active code;
there is no fallback to a partially installed generation.

A private mode-0600 archive of the complete previous `app` directory is retained
under `backups/code`. Atomic directory exchange publishes the complete generation
before recreating the existing receiver container. A failed recreation or health
check exchanges the original directory back and recreates the receiver again.
This restores previously absent history files/directories as well as older files.
The retained tar archive represents a complete prior app directory; a later manual
recovery must restore that whole generation, rather than overlaying individual
old files on a newer app. If automatic directory recovery, container recreation
or rollback health fails, the script exits with failure and retains the private
recovery directory. A surviving container may still bind-mount that generation,
so it must not be removed until service recovery is confirmed.

This workflow does not change `receiver.env`, `compose.yaml`, data files, storage
mounts or keys. History remains disabled without its separately qualified private
`HISTORY_CONFIG`; shipping the Python code does not provision trusted tenant,
archive or tail receipts, or make the history volume visible in the container.
Qualified runtime configuration, authenticated history access, reconciliation and
recovery acceptance are separate prerequisites for using Oracle history in ERP.

Run `python3 tools/oracle-receiver/test_deploy_code_only.py` for the isolated
deployment regressions. They run the actual shell logic with temporary service
roots, fixture Python files and mocked sudo/Docker/health commands; they never
contact the production receiver or start a container. The manual deployment
workflow runs these tests before loading deployment credentials.
