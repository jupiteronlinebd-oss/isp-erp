# ISP monitoring installation

An integrated ERP opens **Network → NMS**. A monitoring-only installation serves the same NMS dashboard on its own hostname, with its own administrator, scope assignments, telemetry credentials, inventory, GIS and metrics. Its scheduled jobs detect network outages and roll up metrics.

From a clean checkout of the reviewed release, run the following command with the tenant's allocation manifest, central registry D1 ID, Ed25519 license verification public key and release compatibility date. Place the new configuration in the checkout root. The generator checks the existing manifest contract and creates a new file.

```sh
node packages/monitoring/prepare.mjs "$MANIFEST" "$TENANT_ID" "$REGISTRY_D1" "$LICENSE_PUBLIC_KEY" "$COMPATIBILITY_DATE" monitoring.wrangler.json
```

Apply the release's base schema and reviewed migrations to the dedicated tenant D1, provision the existing installation setup token and required credential-encryption secret for that installation, and build the release with its generated configuration. Set `ERP_WRANGLER_CONFIG=monitoring.wrangler.json` during the Vite build. Complete the existing signed-license installer at `/install` on the assigned HTTPS origin. Register monitored endpoints under **Monitoring inventory** and assign each OLT or switch to its authorized collector under **Devices & agent**. Device status and optical readings come from actual agent reports. A fresh inventory entry begins with unknown status.

The deployment profile includes tenant-specific KV and R2 bindings and a separate registry D1. Configure and verify the host, ownership of those bindings and telemetry credentials for the purchasing ISP. Browser size and fixture tests cannot qualify physical hardware or a new buyer installation.
