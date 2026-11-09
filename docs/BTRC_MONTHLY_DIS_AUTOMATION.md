# Monthly BTRC DIS snapshot automation

- The monthly report period follows Bangladesh local calendar months (Asia/Dhaka).
- At 02:00 UTC daily, the existing scheduled Worker job checks the Bangladesh-local date. On local day 1 it snapshots the previous month.
- A subscriber is included once if at least one recorded PPPoE session for that customer overlaps the month: `started_at < period_end` and `ended_at/last_seen_at >= period_start`.
- Reconnects create multiple session rows but the subscriber is counted once; the report also stores the total qualifying session count.
- Snapshots are idempotent by `report_month` and stored in `btrc_dis_monthly_reports`; they do not modify customer, billing or network records.
- If no session evidence exists for the month, no empty report is created. The daily schedule retries while it is still the first Bangladesh-local day only; operations must verify the sender was collecting session events before relying on the report.
- The report uses current customer profile/package/IP allocation fields alongside historical session overlap. Historical package/IP snapshots are not yet available, so those fields must not be represented as historically reconstructed.
- The sender must be enabled and producing `pppoe_session` events. Existing heartbeat, gateway, ping, aggregate traffic sampling and Proxmox services are untouched.
- This feature requires migration `0054_btrc_monthly_dis_snapshots.sql` to be applied before the Worker code is deployed.

## Important limitation

This automation creates a stored monthly snapshot from collected PPPoE session records; it does not itself install or enable the RouterOS sender. Until session collection is active and verified on each router, the report can be incomplete. The report is a preparation/export dataset, not a declaration that BTRC submission requirements have been legally validated.