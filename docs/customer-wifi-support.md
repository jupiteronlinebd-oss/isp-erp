# Customer WiFi support

Administrators can open **Settings → Network & Connectors** to enable the customer portal and app, set a preferred technician and add ISP-specific instructions to the router guide. Both device-management adapters start off. The fallback creates a **WiFi Password Change** ticket in the existing Support queue and returns its number and the guide to the signed-in customer.

The technician must have an active assignment for the customer's branch and POP. The ERP checks the preferred technician first, then available scoped technicians ordered by their open workload. If the customer has no verified router mapping or no eligible technician exists, the ticket enters the Smart NOC queue for administrator assignment.

## Connecting a future adapter

A tenant installation can supply a trusted service binding named `GENIEACS_WIFI` or `ONU_CPE_WIFI` that implements `WifiManagementAdapter` from `app/lib/wifi-management.ts`. A bound service must verify the tenant, customer's inventory ownership and device serial and enforce idempotency for the request ID. The handoff contains the tenant, customer, request, inventory and serial identifiers. Password entry belongs in the adapter's authenticated device-management workflow.

An enabled adapter returns `{state:"unsupported"}` to try the next tier, or `{state:"accepted",reference:"…"}` after durably accepting the workflow. On a timeout or indeterminate reply, the ERP creates a technician reconciliation ticket. A verified reference identifies an accepted request. Completion requires confirmation from the managing system. A binding must be present before its switch can be enabled.

SMS and WhatsApp notifications use the installation's configured Android SIM and WhatsApp relays, its existing SMS vault and the per-channel switches. Relay acceptance is recorded separately from ticket creation. Customer and technician destinations come from their ERP records. Configure the real relay and validate delivery in an isolated installation before enabling notifications. The browser offers microphone and read-aloud controls when the device exposes the corresponding speech API.
