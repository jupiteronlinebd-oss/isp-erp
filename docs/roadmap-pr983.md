# ERP roadmap batch based on PR 983

## Central overview

In **Settings → Enterprise features**, the installation administrator can opt into **Main ERP Analyzer**. No feature switch is changed by shipping this source. The existing main dashboard renders the section for installation-wide administrators with dashboard and relevant module read permissions. An explicit OFF, a central lock, a scoped account or an unverified installation cannot obtain the overview from the dashboard API. The card refreshes every minute while visible and on returning to the tab. It never probes a device or starts a billing job.

- Active counts use account status. Expired counts include explicitly expired accounts and past expiry dates, so an active account with an expired date belongs to both counts. Archived customers are excluded.
- Calendar boundaries use Dhaka time. Collections use completed receipts including advances. Debt uses open invoice balances net of applied completed payments and discounts.
- MikroTik and configured VPN / Tunnel REST transports reuse the router evidence and visibility policy. OLTs require recent observations. Collector heartbeat age uses the installation setting. Old, unknown and unavailable evidence are distinct from verified online status.
- Alerts link to the existing workspaces. They cover stale or offline routers, missed collector heartbeats, existing unresolved mass-offline PON incidents, authenticated live Pay Bill 5xx failures in verification or settlement, and failed daily billing preflight or monthly billing runs. Failure timestamps begin after opt-in. Only the most recent timestamp per source is kept. Generic provider outages, traffic that never reached ERP, and other cron tasks are outside this batch. No credential, subscriber identity, callback body or exception text is stored by the Analyzer.

## Changes to existing workflows

- Global package tariff application previews the selected package, saved rates and override count. It requires confirmation and rechecks the saved default and impact in the write. Scope rows and their previous numeric rates are preserved when they switch to global inheritance. Branch and POP editors keep their local actions. The POP list can also filter by own POP, MAC reseller, bandwidth reseller or sub-ISP.
- Public billing lookup accepts equivalent local and international Bangladeshi mobile numbers. A correct client code and registered mobile are still required. Public responses remain masked. Throttling cleanup affects only the requesting tenant.
- Shared attendance kiosks can sign out the current employee from the punch screen. The next employee must authenticate separately. The kiosk cookie, authorized employee mappings and normal personal-device flow retain their existing rules.

## Outstanding acceptance

The existing customer web portal redirect is covered by synthetic checks. A real expired PPPoE connection, captive/RADIUS or hotspot adapter, allowed billing destinations and post-payment restoration still need network acceptance. The source does not provision a router or change RouterOS scripts. Verify kiosk handoff with two enrolled employees on the intended physical browser, including applicable GPS, camera and shift policies. Verify the integrated batch on self-hosted Oracle before any production release.
