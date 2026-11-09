# Monthly BTRC DIS report automation

- Report periods use Bangladesh local calendar months (Asia/Dhaka).
- The existing Cloudflare Worker cron runs daily at 02:00 UTC (08:00 Bangladesh time). On Bangladesh-local day 1 it snapshots the previous complete month.
- A customer is included once when at least one recorded PPPoE session overlaps any part of that month: `started_at < period_end` and `ended_at/last_seen_at >= period_start`.
- Multiple reconnect sessions count as one subscriber; the report separately records the qualifying session count.
- Snapshots are idempotent by `report_month` and stored in `btrc_dis_monthly_reports`.
- The saved report exports the supplied Excel layout exactly: Sl, Month (English month name), Year, Client's Username, Client Type, Client Mobile No., Client Address, Bandwidth Allocation (Mbps), Allocated IP, Activation Date (DD-MM-YYYY), Selling Price BDT (Excluding VAT).
- CSV export is available from BTRC > BTRC Monthly DIS Report and is generated from the saved monthly snapshot, not from the live customer list.
- Monthly snapshots remain covered by the existing five-year retention cleanup: 1,825 days from generated_at. This change does not alter the retention period or delete/modify any other BTRC logs.
- If no qualifying session rows exist, no empty report is generated. The monthly scheduler does not fabricate records.
- Client profile, package speed, allocated IP and price are sourced from the customer/package/allocation records when the snapshot is created. These fields are not historical reconstructions of profile changes during the month.
- The MikroTik accounting sender must already be enabled and successfully sending `pppoe_session` events for every router whose subscribers should be represented. This report change does not install scripts, rotate credentials, or change router configuration.
- Migration `0054_btrc_monthly_dis_snapshots.sql` must be applied before deployment.

## Operational limitation

This automates monthly snapshot creation and CSV export from the session history already stored in the ERP. It cannot recover months for which PPPoE session history was never collected. Verify session collection coverage before treating a generated report as complete. This is a preparation/export dataset; verify the current BTRC filing instructions before submission.
