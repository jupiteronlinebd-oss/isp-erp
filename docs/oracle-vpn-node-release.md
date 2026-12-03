# Oracle VPN node release and activation

This is a deployment record for the existing Oracle host. The application and
host enrollment code take these values from the authenticated installation and
saved node configuration; these values are not product defaults or tenant
identifiers embedded in the VPN implementation.

## Current deployment values

| Field | Value for this installation |
| --- | --- |
| ERP origin | `https://erp.jupiterbd.net` |
| Host ID | `jupiterbd-oracle` |
| VPN hostname | `vpn.jupiterbd.net` |
| Public IPv4 | `130.210.35.101` |
| Controller origin | `https://vpn-control.jupiterbd.net:8443` |
| Controller port | TCP `8443` |
| WireGuard | UDP `51820` |
| L2TP/IPsec | UDP `500` and `4500` |
| SSTP | TCP `4443` |
| OpenVPN | TCP `1194` |
| Initial tunnel pool | `10.10.1.0/24` |
| Tunnel gateway | `10.10.1.1` |
| Initial namespace | `jrt-oracle` |

The authenticated ERP installation supplies its tenant ID. Do not enter another
tenant ID in a request or replace the existing host identity. The owner confirmed
the public IP and hostname and is opening the listed cloud ingress ports. That
confirmation is not a measured handshake; the ERP health check retains the
evidence level of every result. Public UDP `1701` is not required or published.

## 1. Activate the exact reviewed ERP release and controller certificate

Use the final commit, activation-helper SHA-256 and source-archive SHA-256
provided together with this release. The archive is exactly:

```sh
git -c tar.umask=0000 archive --format=tar COMMIT -- \
  scripts/oracle-deploy scripts/oracle-auto-deploy.sh \
  scripts/collector-release-plan.py scripts/mikrotik package-lock.json \
  tools/router-tunnel-host docs/phase2-oracle-control-tls.json
```

The owner command first checks and copies `scripts/oracle-deploy/activate-reviewed.py`
into fresh root-owned staging, then gives it the archive and the independent
archive hash. The wrapper validates the commit-bound archive before executing
its contents. It validates the existing controller CSR against the public
certificate artifact and uses the protected certificate installer. The private
controller key, WireGuard key, response key, storage key and L2TP secret remain
on the host.

The wrapper then calls the existing trusted Oracle installer. The installed
release bundle includes the two new additive VPN migrations. A candidate ahead
of `main` must pass the existing isolated Oracle QA before the installer attempts
a normal fast-forward push. The existing schema service performs its encrypted
backup/restore rehearsal, exact SQL verification and post-migration readback;
the existing publisher handles the Worker release. A successful staging step or
active timer is not evidence of publication. Check the release SHA receipt from
the actual ERP endpoint and the Oracle QA/schema/publisher events.

The certificate in `phase2-oracle-control-tls.json` is a public **Cloudflare Origin
CA** certificate for this already prepared CSR. The control hostname is proxied
and has a host-specific strict TLS rule. The VPN hostname remains DNS-only for
native protocols. The Origin CA is not a generally browser-trusted certificate;
the Worker verifies the public Cloudflare HTTPS endpoint, which in turn verifies
the configured origin certificate. This does not change the zone's global TLS
mode or the ERP's HTTPS certificate.

## 2. Enroll the node through the ERP

After the release is live, open **Network → VPN Nodes** as an installation-wide
administrator with network-management access. Add a node with the deployment
values above and save it. Keep all four requested VPN protocols selected.

Choose **Enroll host** and generate the enrollment command. The UI provides two
separate items: the checksum-pinned command and a masked, expiring one-use token.
Run the command in the Oracle owner terminal and paste that token at its hidden
prompt. It is not a shell argument and is not written to history by the command.

The bootstrap reads the saved node configuration from the ERP, reuses the
existing protected identity only if its full deployment scope matches, and
submits its public CSR and public signing keys. The ERP signs a tenant/node/
configuration-scoped identity certificate using its internal tenant CA. The
bootstrap verifies that certificate against the original CSR and exact scope.
The internal identity certificate and public control transport certificate have
different jobs; the implementation uses authenticated HTTPS plus reciprocal
Ed25519 messages, not TLS client-certificate authentication.

Preparation then resolves the actual missing-package closure, checks preserved
directory metadata, creates an exact dependency plan and sends a signed public
preparation report to the ERP. Current Oracle already has the required Python
cryptography/OpenSSL bootstrap prerequisites. Existing installed package
upgrades, replacement of unrelated files, and uncertain installation replay
remain refused. The old `package_directory_change_requires_review` handling now
allows existing safe directory metadata to be preserved and checked before and
after installation; unsafe directory changes still receive an explicit error.

## 3. Install the reviewed host plan and activate in the UI

Refresh the node's enrollment step to see its signed preparation result, exact
new package versions, artifact URLs/hashes, maintainer-script hashes, service
names and preserved-directory counts. Review this concrete host plan. Copy the
**exact apply command** displayed for its actual preparation directory and
`dependencyPlanSha256`, then run it in the Oracle owner terminal. Do not invent a
hash or reuse one from another host, revision or earlier failed preparation.

That command rechecks current ERP enrollment, protected source, identity,
transport TLS, network state and the exact plan before installing the missing
packages and pinned private accel-ppp build. It performs the isolated firewall
probe and invokes the existing native installer. Native installation creates
only its dedicated namespace, rules and units and reports actual readback; it
does not replace collector, Docker, SSH or existing firewall configuration.

Return to **Ingress check**, run the live check, inspect the controller and
per-protocol results, then activate the node when the verified readiness gate
allows it. **Set as default** affects new tunnel profiles only. Existing router
profiles retain their saved node/configuration and reservation until explicitly
retired. New routers select the node from **All Devices → VPN / Tunnel** and use
the generated one-line MikroTik connect command.

The first actual WireGuard, L2TP, SSTP and OpenVPN connections, private API/
API-SSL/REST customer operations, isolation and retirement checks establish
production acceptance. Local unit/browser passes and an installed service do
not establish those results. The ERP presents UDP silence as unverified and
offers an external probe/import path; a firewall-rule import by itself never
becomes live reachability proof. No cloud-console screenshots are needed.

Renew the ERP node identity from the Enrollment step before its expiry. This
preserves the existing host keys and configuration and is separate from the
public controller transport certificate's lifetime.

For generic ISP onboarding, supported roles, protocol diagnostics and recovery
boundaries, see [VPN node onboarding](vpn-node-onboarding.md). For the underlying
release gate, see [Direct Oracle release](../scripts/oracle-deploy/README.md).
