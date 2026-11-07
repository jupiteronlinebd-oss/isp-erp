# Global login location and HRM attendance foundation

## Login location
Staff/Admin and Customer Portal logins require a fresh browser geolocation fix. Denied, unavailable, invalid or stale location blocks login. The server records Cloudflare-observed IP, user agent, coordinates, accuracy, timestamp and actor identity. Login GPS is an access audit signal; it is not an attendance punch.

## HRM device architecture
- Register ZKTeco, Hikvision, Mobile GPS and manual-import sources in `hrm_attendance_devices`.
- Raw punch events are captured in `hrm_attendance_events` with source, timestamp, staff match, GPS (when available), and processing status.
- For devices on a private office/ISP LAN behind CGNAT, use an on-premises connector/agent that securely pushes signed events outbound to the ERP. Do not expose biometric devices directly to the public Internet or assume the Cloudflare Worker can reach private LAN IPs.
- Exact live pull/push support depends on the ZKTeco/Hikvision model, firmware and supported protocol. Device credentials must be encrypted; connector tokens must be stored as hashes and rotated.
- Mobile GPS attendance remains a separate source from biometric device punches.

## Payroll
Existing attendance and payroll tables are retained. The migration adds period, attendance totals and generation audit fields, plus configurable payroll rules. Payroll generation must use approved attendance, leave, overtime and salary components; generated payroll must remain pending until an authorized approver approves it. Do not auto-mark payroll as paid.

## Operational boundary
This migration is additive. Applying it creates storage foundations only; it does not enroll physical devices, collect real biometric data, or generate a live salary run. Device-specific connectors, server-side RBAC endpoints, approval workflow and model-specific validation are required before production HRM use.
