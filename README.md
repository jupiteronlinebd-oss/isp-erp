# isp-erp

## Payment reconciliation and Ubuntu operations

The existing Payment Matching page can preview the supported bKash/Nagad merchant CSV exports against current customer codes, legacy mappings, duplicate references and invoice balances. Ubuntu Collector can display the actual configured GitHub runner's activity and control separately provisioned runner/relay services through its existing protected action flow.

Verified PayBill settlement reuses the existing payment/reference ledger and maintains cumulative invoice paid/due totals with payer metadata. Independent payment approvals, reassignment and invoice creation/editing use the same accounting projection. The existing customer importer can attach exact old payment codes; see [legacy customer migration](docs/client-bulk-import.md).

See [payment reconciliation and relay integration](docs/payment-relay-runner-integration.md) for supported exports, exact scope, local checks and the remaining merchant activation requirements. The [optional fixed-IP relay](tools/payment-relay/README.md) applies only to provider operations whose approved contract requires it.

## Network VPN nodes

Installation administrators can register tenant-scoped VPN backends, enroll a protected host identity, review its exact dependency plan, inspect controller and ingress evidence, and choose a default for new router tunnels. Existing profiles retain their saved backend.

See [VPN node onboarding and operations](docs/vpn-node-onboarding.md) for the UI workflow, host prerequisites, public TLS requirements, reviewed apply step, protocol evidence and current dedicated-installation limits. The [host controller reference](tools/router-tunnel-host/README.md) documents its native lifecycle and private management relays.
