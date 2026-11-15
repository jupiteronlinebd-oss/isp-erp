# Windows self-hosted runner: OLT SNMP identity preflight

This manual workflow checks that the existing authorized Windows GitHub runner can reach **one** OLT's **existing read-only SNMP service**. It installs no Windows service, changes no network configuration, does not automatically start OLT monitoring, and never sends SNMP SET.

## Before running

In GitHub repository **Settings → Secrets and variables → Actions**, configure the secret for the already-approved SNMP account:

- **v2c**: `OLT_SNMP_COMMUNITY` (read-only community)
- **v3 SHA/AES authPriv**: `OLT_SNMP_V3_USER`, `OLT_SNMP_AUTH_KEY`, `OLT_SNMP_PRIV_KEY`

Do **not** enter SNMP credentials in workflow inputs, GitHub issues, committed files, or chats. The separate Cloudflare `OLT_COLLECTOR_TOKEN` is the authenticated HTTPS ingest secret, **not** the SNMP community; do not reuse it.

## One OLT check

1. GitHub → **Actions** → **OLT SNMP Windows read-only preflight** → **Run workflow**.
2. Enter the actual OLT's private/LAN SNMP management **host**, an existing SNMP **UDP port** (normally 161), and `v2c` or `v3`.
3. The Windows runner sends a single read-only SNMP GET for standard MIB-II `sysDescr.0`, `sysObjectID.0`, and `sysName.0`.
4. Review the run log for **PASS** and the device identity. **FAIL** can indicate unsupported credentials, UDP reachability, wrong host or port, or a missing MIB-II response. The workflow does not change the OLT to fix any of these.

Shared public HTTP management IP/port values from OLT Settings might not equal a reachable SNMP host/port. Do not interpret a successful request to a shared IP as evidence of a specific OLT unless its identity matches.

## Production optical monitoring remains separate

The existing `scripts/olt-snmp-readonly-collector.mjs` is the **continuous LAN collector**; a GitHub Actions job must not be used as a long-lived collector process. A successful SNMP identity test does not validate ONU/PON-specific table OIDs or optical power scaling. Verify the exact vendor/model/firmware MIB and real GET/WALK table outputs first, and only then populate `scripts/olt-snmp-readonly.example.json` with vendor-verified PON and ONU OIDs and the correct ERP device ID.

The collector requires a persistent, approved Windows process, its private SNMP environment credentials, and the **same** HTTPS `OLT_COLLECTOR_TOKEN` already configured as a Cloudflare Worker secret. Never commit secrets. Do not run anything continuously or alter existing RouterOS scripts, schedulers, Proxmox or PPPoE until explicitly configured and validated.

ERP monitoring page: `https://erp.jupiterbd.net/network/olt-snmp-monitoring`.
