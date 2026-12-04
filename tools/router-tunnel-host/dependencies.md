# Reviewed host dependency installation

`dependencies.py` supplies the one-time Ubuntu 24.04 Noble ARM64 dependency step used before `installer.py`. It is separate from daily ERP operations. Neither the controller nor an ERP request can invoke this installer.

The implementation and its offline safety tests are ready for review. **No production package installation, ARM64 build, service activation, or real VPN acceptance is established by these tests.** The dependency manifest deliberately records `nativeTunnelAcceptance: "not_performed"`.

## Exact source pin

| Field | Reviewed value |
| --- | --- |
| Upstream release | accel-ppp 1.15.0, published 2026-10-29 10:06:34 UTC |
| Commit | `d80cdc61e82f7beb578f6c8232644f508ec95bb5` |
| GitHub commit verification | `verified: true`, `reason: valid`; verified at 2026-10-29 10:05:09 UTC |
| Archive | `https://codeload.github.com/accel-ppp/accel-ppp/tar.gz/d80cdc61e82f7beb578f6c8232644f508ec95bb5` |
| Archive bytes | 1,988,602 |
| SHA-256 | `509c07f828cce069cd8b1d763ae43676014269007ce48dcf3bf571caf0133440` |

The checksum was computed from the official immutable commit archive. The upstream release has no separately published checksum asset; this is a reviewed local pin, not a claim that the publisher signed this SHA-256. The installer never resolves `master`, follows a moving tag, or replaces the pin from a network response. Source changes require a new reviewed code change and new package plan.

Primary sources checked during implementation:

- [Official release metadata](https://api.github.com/repos/accel-ppp/accel-ppp/releases/tags/1.15.0).
- [Release tag points to the exact commit](https://api.github.com/repos/accel-ppp/accel-ppp/git/ref/tags/1.15.0).
- [Commit and signature verification metadata](https://api.github.com/repos/accel-ppp/accel-ppp/git/commits/d80cdc61e82f7beb578f6c8232644f508ec95bb5).
- [Pinned build instructions](https://github.com/accel-ppp/accel-ppp/blob/d80cdc61e82f7beb578f6c8232644f508ec95bb5/README.md) and [pinned CMake configuration](https://github.com/accel-ppp/accel-ppp/blob/d80cdc61e82f7beb578f6c8232644f508ec95bb5/CMakeLists.txt).
- [APT index-target interface and authenticated index semantics](https://sources.debian.org/src/apt/3.0.4/doc/acquire-additional-files.md).
- [Ubuntu Noble invoke-rc.d policy handling](https://manpages.ubuntu.com/manpages/noble/man8/invoke-rc.d.8.html) and [deb-systemd-invoke policy handling](https://manpages.ubuntu.com/manpages/noble/man1/deb-systemd-invoke.1p.html).

## Prepare the concrete review bundle

Run the reviewed, root-owned script from the supplied host bundle with the host's `/usr/bin/python3`. The directory must be new. This phase reads the system and downloads public artifacts into that directory; it does not change package state, refresh APT, execute source builds, create service masks, or start services.

```sh
sudo /usr/bin/python3 -I -B tools/router-tunnel-host/dependencies.py plan --bundle /var/tmp/router-tunnel-dependencies-review
```

The plan contains the installer's own source hash, the exact missing-package graph, installed versions that will be preserved, every new `.deb` checksum, the upstream source pin, the temporary service-policy decision, the newly introduced generic unit names, and the exact build flags. It emits `planSha256`, calculated over the canonical JSON plan.

The bundle also contains the verified `.deb` files, the pinned source archive, and readable copies and hashes of the packages' maintainer scripts. This makes the package action concrete and reviewable before privileged installation.

The requested distro packages are:

| Purpose | Packages |
| --- | --- |
| Native protocol implementations | `openvpn`, `charon-systemd`, `strongswan-swanctl`, `libstrongswan-standard-plugins`, `wireguard-tools` |
| Network/kernel tools | `iproute2`, `nftables`, `kmod`, `openssl` |
| Controller and WebSocket transport | `python3-cryptography`, `python3-wsproto`, `python3-h11` |
| Pinned accel source build | `build-essential`, `cmake`, `libssl-dev`, `libpcre2-dev` |

Only missing packages and their necessary dependencies enter the installation graph. `--no-install-recommends`, `--no-remove`, and `--no-upgrade` are used in the read-only APT simulation. Any proposed change to an installed package is rejected, even if it would be a security upgrade. Such a change needs a separate reviewed maintenance step; this dependency installer does not broaden its scope automatically.

An upgrade/reinstallation refusal includes bounded `packageChanges` with the actual package name, installed version, proposed version and previous version reported by the simulation. It does not print raw APT output, repository URLs or credentials. The owner's second read-only review of commit `1996a1afb1b5e90fd908f4319f43142c7be4851c` reached this guard; the old fixed error did not identify the affected packages. That report establishes no package installation and does not establish which package caused the conflict.

To inspect that conflict without repeating inventory, downloading artifacts or creating a review directory, run the reviewed script's diagnostic action:

```sh
sudo /usr/bin/python3 -I -B tools/router-tunnel-host/dependencies.py diagnose
```

The diagnostic uses the same simulation flags and package-state checks. It reports missing requirements, proposed existing-package changes and only public package/version/dependency fields from the existing APT cache. It never refreshes APT, installs packages, prepares a bundle, changes services, or treats an unapproved upgrade as an allowed plan. Use the returned concrete graph to choose a compatible missing-only dependency solution or a separately reviewed maintenance action.

Package versions are taken from the host's existing APT metadata and are pinned into the reviewed plan. The standard-library resolver uses `apt-get indextargets` and `apt-helper cat-file`, accepting authenticated Ubuntu Noble/Noble Updates/Noble Security ARM64 or architecture-independent package records. Public downloads come from the official Ubuntu ports archive and must match those records' exact SHA-256 and size. A missing/stale candidate is a refusal; the script does not run `apt-get update`. `python3-apt` importability is reported but is not a prerequisite.

### Reviewed matching OpenSSL development package

The later owner diagnostic identified the actual conflict: installed `openssl` and `libssl3t64` are `3.0.13-0ubuntu3.16`, while the current `libssl-dev` candidate is `3.0.13-0ubuntu3.18` and requires the matching newer runtime. The installer now has one reviewed alternative for the missing development package:

| Field | Reviewed value |
| --- | --- |
| Package | `libssl-dev` |
| Version / architecture | `3.0.13-0ubuntu3.16` / `arm64` |
| Required runtime | `libssl3t64 (= 3.0.13-0ubuntu3.16)` |
| Artifact bytes | 2,379,194 |
| SHA-256 | `a5026a035b9461fa9783e26a027f8c91bad7606ef0eeb7250382a532308bf61d` |
| Download | [Exact official Ubuntu ports artifact](https://ports.ubuntu.com/ubuntu-ports/pool/main/o/openssl/libssl-dev_3.0.13-0ubuntu3.16_arm64.deb) |
| Publication | [Primary Ubuntu archive record](https://api.launchpad.net/1.0/ubuntu/+archive/primary/+binarypub/250499577), published 2026-09-29 19:40:00.638493 UTC |
| Build | [Official ARM64 build 33622183](https://api.launchpad.net/1.0/~ubuntu-security/+archive/ubuntu/ppa/+build/33622183) |

The checksum and size were independently measured from downloads through both `ports.ubuntu.com` and `ftp.ports.ubuntu.com`. `dpkg-deb --field` confirmed the package identity, architecture, version and exact runtime dependency. The primary Launchpad publication metadata independently confirmed this version's ARM64 publication in Noble Updates and Noble Security.

**Authentication evidence is recorded precisely:** this is a reviewed checksum pin of the exact official HTTPS artifact. The historical Noble Updates `InRelease` from [Ubuntu Snapshot at 20261001T000000Z](https://snapshot.ubuntu.com/ubuntu/20261001T000000Z/dists/noble-updates/InRelease) was retrieved and its signature verified with fingerprint `F6ECB3762474EDA9D21B7022871920D1991BC93C`, matching [Ubuntu's documented archive signing key](https://documentation.ubuntu.com/security/software-integrity/image-verification/). The corresponding historical ARM64 `Packages.xz`/`Packages.gz` downloads returned HTTP 503/500, so the full Release → Packages → binary hash chain was **not** independently verified. The plan explicitly retains `reviewedPin.signedPackageIndexVerified: false`. The signed Release alone is not presented as authentication of this binary.

The alternative applies automatically only when `libssl-dev` is absent and the installed ARM64 `libssl3t64` is exactly the reviewed version; an already installed `openssl` CLI must match too. It cannot select a different version, architecture, URL or runtime through a flag or configuration value. All other missing packages still require the original trusted Ubuntu index records.

Planning creates the fresh protected review directory and stages this exact checksum-verified header package first. It then passes the local `.deb` path alongside the other missing requirements to the same APT simulation. This resolves the exact header version without changing global package sources, preferences, indexes or installed packages. The full proposed graph still passes every existing upgrade, reinstall, removal, reconfiguration and payload-collision guard. A failed plan may leave public artifacts in its new review directory; prepare a fresh directory for a later reviewed attempt.

The emitted plan adds `matchingOpenSslDev` with the full immutable pin and provenance, and uses resolver `apt-cli-trusted-indexes+reviewed-openssl-dev-pin` for this case. `apply` verifies the unchanged installed-package snapshot, compares both pin records with the reviewed source constant, checks the local artifact's size/SHA-256 and actual `Depends` again, and re-simulates using that same local `.deb` before any package dispatch. A proposed newer runtime, substituted header, changed metadata, altered provenance or arbitrary override is a refusal. Existing OpenSSL runtime files and patch levels are preserved; this is a compatible development-package addition, not a system OpenSSL update.

The original `diagnose` action remains a pure view of the current host cache and may still describe its `.18` candidate conflict. `plan` is the action that stages and verifies the reviewed matching package; no network/download work is added to `diagnose`.

Source and global APT overrides that bypass authentication or permit weak/insecure repositories are rejected for every accepted true form (`true`, `yes`, `on`, `1`). A signed-cache flag cannot override this check. The actual data archive of each missing package is also checked for collisions: an existing file or symlink at any new nondirectory payload path is a refusal. This protects manually installed binaries even when dpkg reports the corresponding package as absent. These checks run again before installation.

### Existing directory metadata is preserved

The owner's preparation at `53d0e9307d57dec76c46a162ac525de5182704d2` progressed beyond dependency resolution and stopped with `package_directory_change_requires_review`. That old error did not report the package, directory, or metadata, so it does not establish which host directory differed.

The old check incorrectly treated a difference between an existing directory's ownership/mode and the archive directory entry as a change that unpack would perform. In the upstream [dpkg 1.22.6 implementation](https://github.com/guillemj/dpkg/blob/1.22.6/src/main/archives.c), `tarobject()` recognizes an existing directory, then returns before its archive ownership and mode are applied. The [dpkg manual](https://manpages.debian.org/unstable/dpkg/dpkg.1.en.html#Filesystem_filenames) and [maintainer FAQ](https://wiki.debian.org/Teams/Dpkg/FAQ#Q:_Will_dpkg_replace_a_symlink_with_a_directory_or_vice_versa.3F) describe preservation of existing directories and directory symlinks. Package maintainer scripts are a separate mechanism; their exact contents and hashes still require review.

The corrected review records the actual protected directory tree that dpkg preserves. It does not change a directory to match the archive. Each package's `review.existingDirectories` records the path, type, UID, GID, octal mode, device and inode. `review.preservedDirectoryDifferences` separately shows the archive's metadata where it differs. Root-owned directories that are not writable by group or others can retain a different group or a more restrictive mode. An existing file remains a collision.

Every existing ancestor is checked, including ancestors omitted from a package's tar directory entries. Ubuntu's standard merged-`/usr` aliases (`/bin`, `/sbin`, `/lib`, `/lib64`) and standard `/var/run` and `/var/lock` aliases are supported only with their exact expected relative or absolute targets. Their targets and target ancestors must pass the same ownership and mode checks. Arbitrary directory symlinks, non-root ownership, writable directories, unreadable metadata and non-directory ancestors remain refusals. A sticky bit does not create a general exception for new package writes under a shared directory.

Metadata snapshots are included in the approved plan and revalidated during bundle verification, again under the package-manager lock before dispatch, and after package installation. A replaced directory, changed mode, changed owner or redirected alias refuses the operation. A change detected after a maintainer script ran prevents creation of the dependency manifest and retains the started-operation marker for reviewed recovery. The tool does not repair permissions, recreate directories or automatically replay installation.

Planning inspects all package artifacts for directory problems before returning the bounded `package_directory_requires_review` refusal. `directoryConflicts` identifies the exact package/version, directory, reason and observed metadata, with archive metadata where present. At most 64 entries and 24,000 canonical JSON bytes are emitted; `directoryConflictsTruncated` explicitly reports truncation. Raw filesystem errors, private logs and unvalidated paths are not copied into this public report. The separate existing-file collision, package upgrade/removal, service and artifact guards remain enforced.

## Apply the reviewed plan once

After inspecting the exact plan and maintainer scripts, use its actual emitted hash:

```sh
sudo /usr/bin/python3 -I -B tools/router-tunnel-host/dependencies.py apply --bundle /var/tmp/router-tunnel-dependencies-review --approve-sha256 REVIEWED_PLAN_SHA256
```

`apply` checks root ownership, the hash, package state, APT/dpkg configuration, the dependency graph, artifact bytes, package contents, maintainer-script hashes, the service policy, destinations, and the build identity again. It refuses replay of a bundle with an `apply-started.json` marker. It acquires the package frontend lock and rechecks state immediately before dispatch.

The reviewed `.deb` closure is installed directly with `dpkg`. This avoids executing ambient APT restart hooks. Unknown dpkg command hooks and overrides require review. No package upgrade, uninstall, `apt-get -f install`, automatic repair, or existing service stop/restart/disable occurs in this workflow.

### Service protection

The temporary `/usr/sbin/policy-rc.d` guard returns 101 to deny package-triggered service actions. An existing exact deny-all policy is retained byte-for-byte and is never rewritten. A custom policy, a policy symlink, unsafe ownership, or a policy change causes a refusal before installation. If the script creates the guard, it removes only its own unchanged inode/content in `finally`; it never removes an administrator's replacement.

The plan derives unit names from the reviewed new packages' data archives. Each must be absent and inactive before installation. Only those new generic units receive persistent masks, so a later reboot cannot unexpectedly start a generic OpenVPN or strongSwan daemon in the host namespace. Existing service files, the Oracle collector, CHR, and unrelated units are not mask targets. The dedicated tenant services installed later have different names and run in their own network namespaces.

On a partial package failure, the new masks remain in place and the temporary policy is restored. The script does not remove packages or attempt a second installation automatically. Inspect the private bundle's start/completion markers and the actual package state, then review a recovery action limited to this installation's resources. An incomplete dpkg state is a hard gate for a new plan.

### Source build protection

The source archive is checked before extraction. Paths, types, duplicates, sizes, and links are validated. The upstream archive's internal header links are resolved only inside the exact archive and materialized as regular files. No archive link is installed.

All configure/build/staged-install commands run under an unused non-root UID/GID, without supplemental groups, with `no-new-privs`, in a new empty network namespace. The account is not added to the host. The script tests that isolation before package dispatch. Build concurrency is bounded at two jobs.

The build disables IPoE/VLAN/PPPoSEQ kernel drivers and optional RADIUS, shaper, Lua, SNMP and PostgreSQL modules. It does not install or replace a host kernel module. OpenSSL is a mandatory upstream dependency in 1.15.0; an unsupported `CRYPTO` selector is not invented. The source's low-level MD4 and DES operations are checked with compiled known vectors, and the OpenSSL legacy MD4 command is separately checked.

The private installation prefix is:

```text
/opt/jupiter-router-tunnel-deps/accel-ppp/d80cdc61e82f7beb578f6c8232644f508ec95bb5
```

Only the daemon, CLI, shared modules and L2TP dictionaries are copied from the unprivileged staged result. Files must be regular, without links or special permission bits, and binaries/modules must be ELF64 little-endian ARM64. The daemon's module path and RPATH are compiled to this private prefix. There is no `make install` or upstream installation script running as root against `/usr`, and no generic accel service is created.

## Manifest consumed by the native installer

The final root-owned manifest is written only after package readback, crypto checks, the build, and the private-file checks succeed:

```text
/opt/jupiter-router-tunnel-deps/dependencies.json
```

These privileged artifacts use an independent root, outside the existing ERP
checkout/collector parent and the native controller's installation directory.
Planning never changes an existing directory's owner or permissions to satisfy
this requirement. A destination refusal reports bounded ancestor metadata; a
root-owned private review directory beneath sticky `/var/tmp` is supported.

Set `dependencyManifestFile` in the reviewed native installation configuration to that path. The manifest includes:

- `binaries.accelDaemon`, `binaries.accelCmd`, `binaries.openvpn`, `binaries.charonSystemd`: exact absolute paths and SHA-256.
- `accelFiles: {path, files}`: the private prefix and every relative installed file's SHA-256, including the L2TP dictionaries.
- `accelModules: {path, files}`: module directory and per-module SHA-256.
- `python.cryptography`, `python.wsproto`, `python.h11`: observed imported distribution version plus exact installed distro package/version. Unexpected local Python shadow packages are rejected.
- `strongswanPlugins: {path, files}`: hashes of the required AES/GMP/HMAC/KDF, random/nonce, SHA1/SHA2, kernel-netlink, socket-default and VICI shared plugins. Missing or non-ARM64 plugins prevent publication of the manifest.
- The package list, immutable upstream source metadata, reviewed plan hash, service masks, and installation time.

The manifest has a maximum private payload of 256 files / 128 MiB. The native installer and readiness checks consume the hashes rather than guessing executable locations or mixing this build with an older accel installation.

## Verification performed during implementation

```sh
python3 scripts/test-router-tunnel-host-dependencies.py
```

The offline suite covers the actual plan/apply orchestration against a fake host: exact package graph, no upgrades/removals/replay, signed-cache requirements, artifact and review drift, foreign service collisions, policy preservation and cleanup, failure masks, source-link containment, unprivileged build arguments, architecture checks, and manifest readback. The matching-header cases model a `.18` cache candidate with installed `.16` runtime, prove both plan and apply simulate the exact local `.16` artifact, and reject changed bytes, identity, dependency, runtime, provenance and unrelated package mutations. Directory cases cover retained restrictive metadata, all-package diagnostics, implicit unsafe ancestors, standard alias target checks, hidden link traversal, bounded public errors, pre-dispatch drift and post-install drift. It makes no real package, namespace, or service changes.

A separate local experiment used real dpkg **1.22.22 (amd64)** with `--root` pointing to a fresh private synthetic filesystem and an empty private package database. Its synthetic package had no maintainer scripts and contained only one marker file. Unpacking succeeded while existing directory modes `0751` and `0750` remained unchanged despite archive mode `0755`; the marker file was installed only in that temporary root. This directly checks local directory-preservation behavior and does not claim that the Oracle host installed a package or that Noble ARM64 acceptance completed.

The pinned upstream source was additionally extracted, configured, compiled and installed into a temporary `DESTDIR` as a local unprivileged x86_64 process. The exact flags produced the required five shared modules and all L2TP dictionaries; the low-level OpenSSL MD4/DES known vectors passed. This verifies the source/build layout and crypto API usage. It does not replace the pending Noble ARM64 build and real protocol acceptance on the selected host.
