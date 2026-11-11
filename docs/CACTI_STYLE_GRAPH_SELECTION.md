# Cacti-style interface graph configuration — JupiterBD ERP

The Network Traffic Analytics > Traffic Graph page uses this explicit workflow:

1. Select an authorized MikroTik, Switch, or OLT device within assigned Branch/POP scope.
2. Discover interface names **from recorded inventory/link/telemetry sources**, then choose one or more checkboxes. A missing device interface is not invented. Router-wide **aggregate** is a virtual total, selectable only manually.
3. Click **Create Selected Graphs** (1-30 interfaces). The backend validates the selected device and each interface against server-side discoveries; persists globally scoped graph definitions in `network_graph_definitions`; audits who configured them. Graph configuration requires dedicated `network.graphs.configure` permission. Re-selecting a disabled graph enables it without deleting sample history.
4. Open configured graphs, save any active graph to a private staff folder, and grant staff category-view/folder permissions through existing RBAC.

Only administrators receive `network.graphs.configure` by default; authorized NOC staff can be granted it separately. Branch/POP and device-type permissions are always enforced server-side. Other staff with category-view permission can read already configured graphs; private folders require a separate manage permission. BTRC read-only graph and Client self-usage continue using separate authenticated routes and their own narrower permissions.

## Collection is deliberately separate

**Create Graph** does not imply that a RouterOS or SNMP collector is already sending per-interface RX/TX data. Each configured graph displays:
- **Measured RX/TX available** when recent, actual matching interface samples exist.
- **Configured · awaiting collector** when no actual matching throughput samples exist.
- **Disabled** when explicitly disabled by an authorized operator.

Never use the existing router aggregate sample as a real individual interface graph. For Switch, use a real verified port collector before showing traffic; for OLT, only verified PON/interface samples. This change leaves JOS-R5's single existing HTTPS telemetry script, tokens, scheduler, PPPoE operations, and previous records completely unchanged.

Before claiming full Live Completion, verify Cloudflare main deploy and migration 0103 succeeded, graph definitions persist through reload, test unauthorized Branch/POP/role requests return 403, and verify actual port telemetry samples. Real per-interface monitoring still requires a separately reviewed and tested collector path.

## Lifetime traffic graph range

**Lifetime** is a display range, not a promise to restore deleted records. For an authorized, configured interface it queries all recorded samples still retained in D1, without a one-year cutoff. The API uses Bangladesh-local minute, hour, day, or month buckets according to the actual span; each long-range plotted value is the mean of recorded RX/TX samples in that bucket (not an instantaneous maximum). CSV export labels these averages, and access control and audit logging remain unchanged. The existing five-year operational retention of `network_traffic_samples` still applies. OLT plots require real OLT samples and Switch plots remain empty without a verified collector. No router scripts or existing telemetry are changed.
