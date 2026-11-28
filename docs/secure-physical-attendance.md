# Secure physical attendance connector

This is an additive extension to HR → Attendance Devices and the existing
mapping workflow. The attendance calculation and payroll engines are untouched.
The adapter normalizes physical punches into the existing HRM ingest/reconcile
path. Existing enrolled devices and their bearer credentials are unchanged.
Only tenant administrators with the existing device management and enrollment
permissions can configure or activate this opt-in connector.

## Isolated configuration and setup

1. Apply `2026-11-28_secure_physical_attendance.sql` to the verified ISP D1
   only. Deploy with `ATTENDANCE_CONNECTOR_TENANT_ID` matching the existing
   D1 installation marker and `ATTENDANCE_CONNECTOR_ORIGIN` set to its
   exact trusted HTTPS origin. Unset values keep the connector unavailable.
2. Register the canonical physical device and the exact case-sensitive serial
   in the existing HR device page. Choose ADMS, ISAPI bridge, LAN collector
   or generic webhook. LAN address and port are optional per enrollment;
   the Cloudflare Worker never dials them.
3. Copy the 256-bit one-time credential. D1 contains only a digest. The
   connector is initially inactive. Map a numeric machine ID to an active
   employee on the authorized branch, then explicitly activate the device.
4. Verify the model and firmware in isolation. Old firmware can hardwire
   the ADMS endpoint and may not support a custom path or TLS. Keep such
   devices on the LAN and use a compatible local bridge which forwards
   authenticated HTTPS; never expose LAN services publicly. No physical
   device model is certified by the local fixture.
5. For header-capable bridges use the webhook. Use the ADMS URL's token path
   only if Cloudflare, proxies and on-premises logs are verified not to retain
   sensitive request URLs. Treat a tokenized URL like a password. Redact the
   path in telemetry and rotate the credential if it enters a log.

## Contract

- ADMS: `GET /iclock/getrequest/{token}?SN=...` and
  `GET|POST /iclock/cdata/{token}?SN=...`. The POST parser supports
  `table=ATTLOG`, tab-separated machine ID, a tenant-local timestamp, and
  explicit IN/OUT (0/1 in the supported fixture). Ambiguous/nonexistent local
  times, unsupported punches or vendor table types are rejected. Polls do
  not return executable commands. Bare URLs, unknown/inactive devices,
  wrong-tenant credentials and wrong serials return 401.
- Webhook: `POST /api/v1/attendance/device-push`, `X-Device-Token`, JSON
  with exact `device_sn` and either a single punch, a batch envelope
  `{device_sn,punches:[...]}` or an array with the serial on every row.
  Each punch requires `device_user_id`, `punched_at` with timezone, and an
  explicit `punch_type` (`check_in`, `check_out`, `break_start`, `break_end`).
  A timestamp alone is not sufficient to infer check-in vs check-out.
  A separate single object with `event_type:"heartbeat"` and `device_sn`
  checks in without submitting a punch. Accepts at most 25 rows / 8 KiB.
  Retry the same rows after interruption; dedup uses device + staff machine
  ID + punch type + instant. Format all attendance bytes without templates,
  photos or other biometric data.
- The dashboard calls an authenticated push heartbeat “Online” relative to
  its configured freshness window. It is not an independent physical probe
  of an ISAPI/LAN device when the sender is a collector. A tenant administrator
  can disable or rotate a connector without deleting the old attendance.
  Corrected branch mappings, revocation and identity are rechecked during
  the canonical event INSERT. Rejection logs are bounded counters; they
  record no credential, serial, payload, IP address or staff record.

The feature does not auto-discover from untrusted serial-only traffic,
provision model-specific ISAPI or native LAN collector firmware, or alter
staff, shift, kiosk, payroll or immutable device event history. Keep the
Cloudflare release inactive until isolated host, exact-build, device model,
staging, timestamp, and rollback acceptance are verified.
