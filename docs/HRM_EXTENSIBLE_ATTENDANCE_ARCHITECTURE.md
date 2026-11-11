# JupiterBD HRM: modular attendance and payroll architecture

## Scope of this change
This phase adds permission-controlled mobile GPS attendance locations and per-employee grants.
It does **not** merge the existing mobile and biometric punch streams into payroll or change
historical employee attendance, previously generated payroll, or device connectors.

### Data contract (Cloudflare D1)
- `hrm_attendance_locations`: site identity, WGS84 coordinates, allowed radius, maximum GPS reported accuracy, optional Branch scope, enable/disable and editor identity.
- `hrm_attendance_location_staff`: explicit many-to-many staff-to-site grants. Newly created sites authorize **no** staff.
- `hrm_attendance_location_attempts`: accepted/rejected punches, reason, site, proximity, GPS source timestamp and supporting IP/user-agent evidence. Keep access role-scoped.
- `hrm_attendance_events`: raw source-specific punch history (`Mobile GPS` vs biometric source), kept separate from the one-row-per-staff-day `employee_attendance` payroll aggregate.
- `erp_audit_logs`: location changes, staff assignment/revocation and accepted punches.
- Existing `hrm_device_adapters` remain extensible. A future verified connector can add a brand/model adapter without changing the mobile geofence API.

### Enforcement
1. Admin/HR users must have the `hrm.attendance.locations.manage` role permission. Non-admin managers can only manage sites and colleagues within their Branch access.
2. Sites require explicit individual staff assignments. An active site alone is **not** permission to punch.
3. Mobile attendance `POST /api/hrm/attendance` obtains staff identity from the authenticated session, not from the submitted request.
4. Server checks position timestamp is at most 2 minutes old (and not over 30 seconds in the future), valid WGS84 coordinates, GPS accuracy within the site's configured maximum and the full GPS uncertainty circle within the configured site radius (`distance + accuracy <= radius`).
5. Location must be enabled, assigned to the employee and in the employee's Branch scope (or globally scoped).
6. A missing grant, disabled site, stale fix, invalid accuracy or out-of-area location must not create a daily attendance record.
7. Duplicate check-in and check-out are prevented, with old attendance rows never silently overwritten.
8. Changes to a site's Branch revoke old staff assignments to avoid accidentally carrying permissions to a new area.
9. Only accepted daily attendance may contribute to future payroll calculations. Existing payroll drafts remain unchanged.

### Extension points
- **New offices:** add site, GPS radius, accuracy threshold and staff grants; no code change.
- **New attendance devices:** register through the device catalog and implement a signed, model-specific outbound event adapter; the source event format is unchanged.
- **New payroll rules:** manage independent rules; payroll approval/payment stay separate from generation.
- **Future reports:** join daily attendance to `hrm_attendance_events` for source audit or `hrm_attendance_location_attempts` for denied location analysis; apply Branch/POP RBAC before export.
- **Field duties:** implement a separate HR-authorized time-limited field assignment rather than bypassing geofences.
- **Location fraud:** browser GPS is not cryptographically attested and may be spoofed. Do not treat geofencing as proof against device tampering; future device attestation and suspicious activity reviews can be added.

### Safe rollout
Run the new migration once against an isolated D1 test copy, verify old attendance and payroll counts remain unchanged, and test all of:
- no configured site, no assignment, wrong Branch, disabled site, expired GPS fix, low accuracy, outside radius
- valid assigned staff check-in and check-out, duplicate punches and cross-user requests
- HR manager authorization scope, admin global site, assignment removal and Branch reconfiguration
- audit/source events, monthly report totals, payroll non-regression and responsive HR UI.

**Important:** release this endpoint only after D1 migration is deployed. An endpoint without its tables fails closed; it does not mean mobile attendance is operational. Device integrations require their own verified tests.
