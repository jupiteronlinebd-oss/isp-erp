# Oracle ARM64 CHR lab

Run this installation from a complete checkout on the Ubuntu ARM64 host. The installer needs host administrator rights once to install its own service account and units. Provision QEMU system ARM, qemu-utils, qemu-efi-aarch64, python3-pexpect, netcat-openbsd, wireguard-tools, snmp, OpenSSL, unzip, curl and Node 22.23 or later beforehand. The installer checks prerequisites and can fall back to ARM emulation when KVM is unavailable. Allow memory for a second 1 GiB VM during disposable tests.

```bash
sudo bash scripts/mikrotik/install-permanent-chr-arm64.sh
sudo python3 scripts/mikrotik/verify-chr-arm64.py
```

The default VPN listeners are local. To accept remote VPN clients, supply the VPS interface address for `CHR_VPN_BIND` and the externally reachable name for `CHR_VPN_ENDPOINT` **on the first installation**. Optional `CHR_ZT_NETWORK` is the 16-hex-digit ID of an existing authorized ZeroTier network. Authorize the member in that network after enrollment. Existing Oracle security-list and host firewall rules control reachability. The installer does not change them. It uses the free CHR license and does not start a paid trial.

API-SSL, Winbox and SSH listen on host loopback TCP ports 18729, 18291 and 18022 respectively. Read-only SNMP uses loopback UDP 18161. The WireGuard endpoint uses UDP 13231, L2TP with required IPsec uses UDP 500/4500/1701, and SSTP uses TCP 18443. VPN clients receive lab addresses and cannot route into the VPS or its other networks. Private operator material is under `/var/lib/mikrotik-chr/credentials`. Import `lab-ca.crt` into the staging collector trust store and keep hostname verification enabled. The WireGuard client file is `wireguard-client.conf`. L2TP and SSTP users are `lab-l2tp` and `lab-sstp`. Use the local protected access file for their credentials. Never upload that directory to GitHub.

The installer verifies the vendor ARM64 release and ZeroTier package on an offline guest console before publishing the disk. For independently pinned downloads, set `CHR_IMAGE_SHA256` and `CHR_PACKAGES_SHA256`. Offline ZIPs supplied as `CHR_IMAGE_ZIP` / `CHR_PACKAGES_ZIP` require their respective SHA-256 pins. Requested non-default VPN settings must be passed to the privileged process. Re-running the installer preserves the disk, keys, and registration. Changes to the installed configuration require a reviewed reconfiguration.

Each of ether2 through ether16 has its own QEMU Ethernet hub and private Unix socket under `/run/mikrotik-chr`. The local peer service negotiates two PPPoE sessions on ether2. The guest sends syslog to a dedicated loopback receiver on UDP 15514 and events appear in `journalctl -u mikrotik-chr-syslog`. The installer compares the two protected host services and SSH listener before and after setup. Its acceptance check logs into API-SSL with a verified lab CA and read-only account, checks all 16 MAC/name pairs, finds both live PPPoE sessions, and issues an SNMP GET.

By default registration initializes a separate local inventory database at `/var/lib/mikrotik-chr/erp-lab/erp-lab.sqlite`, using the ERP's canonical tables. No staff, billing history or customer data is copied. The local vault key is private to this installation. To register in an already initialized local staging ERP, set `CHR_STAGING_MANIFEST` to a private JSON file. Provide `environment` equal to `local-staging`, the existing `tenant`, the absolute local SQLite `database` path and the absolute `key_file` containing that staging installation's 64-hex NID encryption key. Run the registration on the host that owns the database with the same environment. It checks the database tenant and uses a transaction. It never connects to Cloudflare. The authorized local collector must run on the VPS to use loopback endpoints. Registration creates a dedicated branch and POP, enables pull via API-SSL/SNMP, disables push and agent installation, and records a registration audit event.

```bash
sudo node --experimental-strip-types scripts/mikrotik/register-chr-in-erp.mjs
```

For six-suite acceptance, build this checkout locally using Node 22, then run `bash scripts/mikrotik/run-chr-arm64-qa.sh`. In a shallow checkout, set `CHR_PREVIOUS_RSC` to the historical test fixture. Its hash is verified before use. The native CHR test boots a temporary qcow2 overlay of the immutable clean image and has no access to the permanent guest disk, management ports or credentials. It uses a single isolated test NIC so the original traffic assertions remain meaningful. The test observes two genuine 30-second scheduler runs. Actual time depends on host acceleration and load.
