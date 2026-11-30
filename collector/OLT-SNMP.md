# Ubuntu OLT and switch collector

Run one instance of `olt_snmp_worker.py` per enrolled device, using the collector's unprivileged service account. Install Ubuntu packages `snmp` and `python3-cryptography`. Enable the device, set its SNMP version, credentials, port, interval and vendor OID mappings in **Network → OLT Management → OLT & Switch**. In the device inspector open **Collector & device settings → Enroll collector**. Enrollment issues a one-time bearer credential scoped to this device. Rotating it invalidates the previous collector credential.

Create an owner-only JSON file (mode 0600) with these installation-specific values. Store it outside the application checkout.

| Key | Value |
| --- | --- |
| `telemetry_url` | The installation's trusted HTTPS endpoint ending in `/api/collector/olt-telemetry` |
| `device_id`, `token` | Device ID and enrollment token from this installation |
| `allowed_host`, `allowed_port` | Authorized device endpoint matching its ERP settings |
| `identity_oid`, `expected_identity` | Scalar OID and exact observed identity to verify before a write |
| `request_timeout_sec`, `operation_timeout_sec`, `failure_retry_sec` | Positive local HTTP/SNMP timeouts and recovery interval in seconds |
| `batch_rows` | Positive maximum observations per upload |

Run `python3 olt_snmp_worker.py /path/to/private-config.json --once` for one cycle. Remove `--once` for scheduled polling. A collector without a matching identity cannot dispatch writes. Select a Net-SNMP build supporting the configured SNMPv3 authPriv algorithms. Add instance suffixes to scalar profile OIDs, and enter table column OIDs without instance suffixes. Normalize vendor admin states to `up` and `down`, optical events to `online`, `offline`, `los` or `dyinggasp`, and port kinds to `pon`, `interface` or `uplink`. The inspector reports verified status only after the device acknowledges the operation and returns the requested value on readback. If verification fails, inspect the hardware state before requesting another change.

The collector handles only devices enrolled through the OLT and switch inspector. Existing inventory routers use their original management and monitoring paths.
