# Smart NOC & Support controls

The existing support assistant now has one top-level **Smart NOC & Support** sidebar group. Its children open the existing support, task and settings routes. The group itself has no extra Overview destination.

## Where to work

| Menu | Existing route | Purpose |
| --- | --- | --- |
| ERP Assistant | `/support/noc?view=assistant` | Bounded read-only commands and supported task choices |
| Reports | `/support/noc?view=reports` | Customer counts, invoiced amounts, collections, outstanding balances and expiry worklists |
| Customer Lookup | `/support/noc?view=customers` | Search by Customer Code, PPPoE username or name |
| Connection Diagnostics | `/support/noc?view=diagnostics` | Observed connection and verified ONU evidence with timestamp, source and freshness |
| Live Chat & NOC | `/support/noc` | Existing technician queue, conversation ownership and replies |
| Support Tickets / Task Management | `/support`, `/modules/tasks` | Existing workflows and permissions |
| Settings & Controls | `/settings/network-connectors` | All assistant controls, including while the engine is OFF |

Existing `/support/noc` bookmarks keep opening the live desk. Saved menus retain their custom labels, order, hidden items and inherited capability restrictions when adopting the new group. Once a master group is saved, its deliberate omissions remain authoritative.

## Administrator controls

Only the existing administrator and super administrator roles can change these settings. Staff access still requires the existing NOC permission. Customer, financial and network reads additionally require the relevant existing permissions and assigned Branch/POP scope. Explicit administrator scopes remain enforced.

The settings page contains General, Capabilities, Channels & WiFi, Knowledge Rules, Conversation Safety, Notifications and Permissions. Changes remain a draft until **Save changes**. **Discard changes** restores the loaded values. The preview shows effective feature availability under the draft master switch.

| Control | Initial value | Allowed range / effect |
| --- | --- | --- |
| Master switch | ON | Pauses assistant access, automatic optical processing and support notification delivery |
| Staff workspace | ON | Staff assistant and live NOC desk |
| Reports, customer lookup, diagnostics | ON | Separate staff feature switches, still subject to permissions |
| Optical automation | ON | Independent background feature under the master switch |
| Result limit | 20 | 1–100 rows; summary totals are not truncated |
| Observation freshness | 300 seconds | 30–3600 seconds, including customer network answers |
| Low optical Rx threshold | −25 dBm | −40 to −5 dBm |
| PON affected-customer threshold | 5 | 2–500 verified customers |
| PON outage window | 180 seconds | 30–1800 seconds |
| Customer messages per minute | 10 | 1–30; shared across portal and app |
| Customer edits/removals per minute | 10 | 1–30 across all of that customer's messages |
| Edits/removals per message | 5 | 1–20 over the lifetime of the message |

Existing portal/app switches, WiFi adapters, preferred technician, guide, knowledge rules and SMS/WhatsApp preferences remain in the same panel. An absent adapter cannot be newly enabled. An existing preference is retained while its adapter is temporarily unavailable.

The built-in engine does not require a paid AI API. Notifications continue through the existing approved installation relay and its configuration. Master OFF retains queued notifications and conversation history. No account, Internet access, payment or router configuration is suspended by the conversation limits.

## Questions, abuse and message changes

- Unsupported questions return the supported service choices. The engine uses an explicit vocabulary and configured knowledge rules; it does not pretend to understand arbitrary instructions.
- A draft that has not been submitted remains in the customer's browser.
- Submitted originals remain immutable. Editing or removing a message appends a revision. The customer view changes, while staff can inspect the original and its edit/removal history.
- Recognized abusive originals are flagged and cannot be edited or hidden. This is rule-based matching, not a guarantee of understanding every language or expression.
- Send/edit rate limits return HTTP 429 with `Retry-After: 60`; waiting lets the rolling minute window expire. A message that has exhausted its lifetime revision allowance returns 409. Flagged or unowned messages remain locked with 403.
- Repeating the same edit or hide is idempotent and does not consume another revision. Reusing an original request identifier with different text is rejected.
- The NOC desk reads up to 50 recent conversation messages and their latest 1,000 revisions. If older legacy revisions exceed that display limit, the page states that the history is truncated. Stored records are retained.

## Report and diagnosis meanings

**Active** means the stored account status is active. **Reported online** uses recent canonical connection observations; it is not a count of sessions. Diagnostics show the source of the connection observation. ONU evidence is separately restricted to the existing verified customer/ONU mapping.

**Invoiced** is the amount of eligible bills issued in the selected period. **Collected** is completed payment cash, including advances; discounts reduce balances but are not cash collected. **Current outstanding** includes all remaining eligible unpaid balances, not just bills issued in the chosen period. Due worklists show the highest balances first; expiry lists show the earliest matching active-customer expiry dates first.

The installation's configured time zone defines report day boundaries. No local currency or time zone is guessed when the localization profile is absent. Date-based amounts are unavailable until the profile is configured in **Settings → ERP Customizer → Localization profile**. Stale, missing and future-dated observations are displayed as unknown current state. Possible causes are separated from observed facts.

## Persistence and compatibility

New controls use the existing `settings` table at `support.assistant.controls.v1.<installation identity>`. Existing connector values remain in `support_assistant_settings`. One database batch saves both configurations and the audit record. No new migration is required.

Absent control rows preserve existing defaults. If an older installation explicitly disabled both customer channels before master controls existed, its inferred master state stays OFF; the update does not silently start staff access or background processing. An explicitly saved new master/feature configuration remains authoritative, including independent optical monitoring with both customer channels OFF. Malformed saved control JSON disables assistant access and automation and displays a recovery notice to administrators. Database failures are not treated as permission to turn a feature on. Older valid control documents receive defaults only for the newly added conversation safety settings.

## Local verification

Run from the repository root with provisioned Node, dependencies and a compatible Chromium installation:

```sh
npm run typecheck
node scripts/test-support-assistant.mjs
node scripts/test-support-controls.mjs
node scripts/test-sidebar-menu.cjs
node scripts/test-route-error-boundary.cjs
node --experimental-vm-modules scripts/test-erp-appearance-studio.mjs
node scripts/test-smart-noc-browser.mjs
```

The browser test renders actual components with synthetic loader/action boundaries, blocks external requests and writes review HTML/screenshots to `artifacts/smart-noc/`. Its save action is a local simulation; the server-side settings suite verifies actual SQL behavior in isolated SQLite databases.

These commands do not deploy a Worker or change production data. The existing automatic checks remain on the approved Oracle ARM64 self-hosted jobs. Production activation, artifact packaging and any later upload remain subject to the repository's owner authorization and recovery gates.
