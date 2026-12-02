# Ubuntu OLT and switch collector

Run one instance of `olt_snmp_worker.py` per enrolled device, using the collector's unprivileged service account. Install Ubuntu packages `snmp` and `python3-cryptography`. Enable the device, set its SNMP version, credentials, port, interval and vendor OID mappings in **Network → OLT Management → OLT & Switch**. In the device inspector open **Collector & device settings → Enroll collector**. Enrollment issues a one-time bearer credential scoped to this device. Rotating it invalidates the previous collector credential.

Create an owner-only JSON file (mode 0600) with these installation-specific values. Store it outside the application checkout.

| Key | Value |
| --- | --- |
| `telemetry_url` | The installation's trusted HTTPS endpoint ending in `/api/collector/olt-telemetry` |
| `device_id`, `token` | Device ID and enrollment token from this installation |
| `allowed_host`, `allowed_port` | Authorized device endpoint matching its ERP settings |
| `identity_oid`, `expected_identity` | Scalar OID and exact expected identity for read-only probe and telemetry. Configure both together; existing installations with neither remain legacy read-only. |
| `request_timeout_sec`, `operation_timeout_sec`, `failure_retry_sec` | Positive local HTTP/SNMP timeouts and recovery interval in seconds |
| `batch_rows` | Positive maximum observations per upload |

Run `python3 olt_snmp_worker.py /path/to/private-config.json --once` for one cycle. Remove `--once` for scheduled polling. SNMP is strictly read-only: the collector never dispatches SET/write operations. A configured identity pin must match before and after successful reads; a mismatch prevents a successful probe or telemetry upload. A legacy configuration with neither key is not identity-verified. Select a Net-SNMP build supporting the configured SNMPv3 authPriv algorithms. Add instance suffixes to scalar profile OIDs, and enter table column OIDs without instance suffixes. Normalize vendor admin states to `up` and `down`, optical events to `online`, `offline`, `los` or `dyinggasp`, and port kinds to `pon`, `interface` or `uplink`. A successful probe is a read-only result, not proof of management write access. If identity verification fails, investigate the approved device mapping without automatically changing the expected value.

The collector handles only devices enrolled through the OLT and switch inspector. Existing inventory routers use their original management and monitoring paths.

An explicitly requested connectivity probe may use the standard sysDescr/sysUpTime defaults even when the saved OID profile is empty. The ERP returns those defaults separately as `probe_profile`; they are never added to the stored or periodic `profile`. Updated collectors use that field only for the probe. Older collectors may fail an empty-profile probe until upgraded; this does not authorize recurring telemetry or any write.

## Optional durable read-only probe ACK recovery (staged software)

The same collector accepts an optional `state_dir`: an existing owner-only (0700), persistent directory dedicated to exactly one enrolled device, provisioned by the approved host installation. The process takes a nonblocking exclusive lock and fsyncs a private, assignment-bound terminal probe receipt before attempting delivery. It retries the original receipt before polling for another operation after a process restart or temporary outage; no SNMP operation is reconstructed or repeated for recovery. A strict accepted ACK removes the pending receipt. A changed endpoint, device, credential or identity pin, unsafe state, or definitive 401/403/409 rejection blocks further polling and preserves the receipt for authorized review; never automatically discard it or reassign it to another device. Temporary 429/503 responses preserve it for the existing failure retry interval. A configuration without `state_dir` retains legacy in-process retry behavior. This does not provide durable periodic telemetry batches, installer provisioning, or physical outage acceptance; do not enable the feature on a production service until those integration and release gates are satisfied.
