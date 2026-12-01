# Oracle Ubuntu direct CI

This is the owner-selected second method: GitHub stores source; the approved Ubuntu host fetches an exact revision and runs typecheck, regression tests and a local web build independently of GitHub Actions. A separate, explicit command can push an already committed, verified feature branch. No Actions job, Cloudflare-managed build, Worker upload or production deployment is part of this lane.

**Installation status:** the repository contains the controller, toolchain image recipe and local verification entry point. Committing these files does not install a host service. Actual installation on `jupiterbd-oracle`, ARM64 container execution and its first successful receipt must be verified through the existing authorized host management/bootstrap channel. A local workspace test is not an Oracle run or an Actions success.

## Host and credential boundary

Use the approved, isolated CI account and its dedicated checkout and state directory. Never reuse the production receiver/collector checkout, data directory, environment files, backups or Docker volumes. In particular, the existing `/opt/jupiterbd/isp-erp` production checkout is not a CI workspace. This document replaces the earlier preparation-only x64 runner instructions; the approved Oracle runner is ARM64. The existing Actions labels remain `[self-hosted, Linux, ARM64, oracle-dnsb-log]`, but direct CI does not depend on their queue.

The host controller uses the account's already provisioned Git credential helper for fetch/push. Keep credentials outside repository source, JSON configuration, container images, logs and chat. Do not copy the GitHub Actions registration credential into this service; it is not a Git push credential. Preserve branch protections and use the least privilege needed for the approved repository and feature branches.

Reuse approved Docker access, preferably an existing rootless Docker setup or a separately isolated CI host. This package does not install Docker, add the account to `docker`/`sudo`, change host packages, grant access to production sockets or enable user lingering. Containers share their host kernel; they are not permission to execute untrusted fork code on a production host. Source branches must contain owner-reviewed code.

For each revision, the controller prepares a separate snapshot and an empty per-run home. Containers receive only those locations. The source snapshot contains no remote credentials. They have a read-only root filesystem, a non-root UID/GID, dropped capabilities, no new privileges, resource limits and temporary scratch space. Do not mount the host Docker socket, home, SSH agent, collector storage or production secrets into either stage.

Dependency retrieval runs `npm ci --include=optional --ignore-scripts --no-audit --no-fund` in a credential-free container with networking. Verification then runs in a separate container with `--network none`; its local HTTP fixtures remain available inside that container. Installation scripts stay disabled during networked dependency retrieval. The offline verification stage runs the required application scripts, including the web build prerequisites, without a deployment credential.

## Prepare the ARM64 toolchain image once

Review a compatible Debian/Ubuntu Node 22 base image and its registry digest. Set `CI_BASE_IMAGE` to that exact `image@sha256:…` reference and `CI_IMAGE_TAG` to an operator-selected local tag. Build on the approved infrastructure; OS dependencies are installed **inside the image**, never with host `sudo`:

```bash
: "${CI_BASE_IMAGE:?Set a reviewed Node 22 image pinned by registry digest}"
: "${CI_IMAGE_TAG:?Set the local toolchain image tag}"
docker build --platform linux/arm64 \
  --build-arg "BASE_IMAGE=$CI_BASE_IMAGE" \
  --tag "$CI_IMAGE_TAG" \
  --file scripts/direct-ci/Dockerfile scripts/direct-ci
docker image inspect --format '{{.Id}}' "$CI_IMAGE_TAG"
```

The Dockerfile requires Node 22 with `node:sqlite` and `node:module.registerHooks`, Python 3 with SQLite/TLS, Git, and the pinned `playwright@1.62.1` package. Both Node APIs are checked, so an older Node 22 build without the synchronous module hook is rejected. Chromium and its OS dependencies are provisioned at image-build time. Browser files live at `/ms-playwright`; the Playwright module lives at `/opt/ci-browser/node_modules`. The controller uses `/workspace` for the per-run checkout and `/ci-home` for its empty home. No repository source, token, Cloudflare credential or runtime Docker socket is embedded.

Copy the resulting immutable `sha256:` image ID into configuration. A verified registry reference pinned with `@sha256:` is also supported. A mutable tag is not sufficient. Record the image ID and architecture in the host's qualification evidence; rebuilding a tag does not qualify a different image automatically. If dependencies or browsers are missing, repair/requalify the image instead of allowing tests to download tools or use a paid/remote runner.

## Configure approved branches

Create a private JSON file outside the source checkout, readable only by the CI account. The paths below are placeholders to replace with dedicated existing locations. Replace the image placeholder with its actual immutable ID; it is deliberately not a runnable sample digest.

```json
{
  "schema_version": 1,
  "repository": "/path/to/isolated/repository",
  "remote": "origin",
  "source_branches": ["main", "approved/feature"],
  "push_branches": ["approved/feature"],
  "state_dir": "/path/to/isolated/ci-state",
  "container_image": "sha256:<verified-64-character-image-id>",
  "poll_seconds": 120,
  "timeout_seconds": 3600,
  "retain_runs": 10,
  "memory": "8g",
  "cpus": "4"
}
```

Choose memory/CPU limits appropriate to the approved host, leaving production services their reserved capacity. Only explicitly allowlisted branch names are fetched for checking. No wildcard PR execution or fork discovery is enabled. `push_branches` must be an approved subset; `main`, `master` and the repository's default branch cannot be push targets. Do not store tokens or credential-bearing URLs in this file.

Before enabling a pushing command, verify that Cloudflare automatic production/preview builds are disabled or excluded for the target branch and that repository workflow triggers preserve the owner-approved manual release gates. A push must not start an unintended build or deploy. The direct CI service does not alter provider settings to obtain access.

## Commands

Set `CI_CONFIG` to the absolute private configuration-file path. Commands are run by the dedicated account through the approved host channel; no SSH session is required by the controller.

```bash
python3 scripts/direct-ubuntu-ci.py --config "$CI_CONFIG" status
python3 scripts/direct-ubuntu-ci.py --config "$CI_CONFIG" poll
python3 scripts/direct-ubuntu-ci.py --config "$CI_CONFIG" run \
  --branch approved/feature --expected-sha "$CI_EXPECTED_SHA"
```

`poll` performs one pass over the configured source branches; it does not commit or push. `run` fetches one approved branch and checks its exact revision. Supplying the full expected SHA prevents a moved branch from silently selecting a different revision. Review status and the saved run receipt/logs to distinguish completed, failed and blocked stages. Preserve the exact source SHA, toolchain image and execution environment with the result.

For previously reviewed, **already committed** local work, use the distinct push command:

```bash
python3 scripts/direct-ubuntu-ci.py --config "$CI_CONFIG" verify-and-push \
  --branch approved/feature --expected-sha "$CI_EXPECTED_SHA"
```

This command verifies an immutable snapshot of the named local commit before a normal fast-forward push to that approved feature branch. It does not auto-stage files, create commits, force-push, merge into `main`, resolve conflicts or deploy a Worker. Uncommitted changes in the original working tree are excluded from the snapshot and remain untouched; commit any intended changes through the normal reviewed workflow before selecting the expected SHA. Revision mismatches and failed checks block pushing.

The controller rechecks the local branch and reads the remote branch tip before pushing, rejecting a tip that changed during verification. The push itself is ordinary Git push with the server's fast-forward and branch-protection rules; the preliminary tip check is **not** an atomic expected-tip compare-and-swap. A concurrent remote update can still cause rejection or a changed post-push observation. Inspect the saved result and remote state before another attempt; the controller does not force or automatically retry a push.

Canonical typecheck regenerates the tracked `worker-configuration.d.ts` file. The controller retains the generated declaration as a run artifact with its SHA-256, then restores that file's committed bytes **only inside the disposable checkout** before the final check for any other tracked-file drift. It never adds or pushes generated declarations. Other tracked-source changes block success. Generated web output remains CI evidence and is not added to source automatically.

## Enable the two-minute user timer

After image, repository access, isolation and the first exact-revision run are verified on the host:

```bash
python3 scripts/direct-ubuntu-ci.py --config "$CI_CONFIG" install-user
systemctl --user status erp-direct-ci.timer --no-pager
systemctl --user status erp-direct-ci.service --no-pager
```

The installer copies the reviewed controller into the configured state directory, writes `erp-direct-ci.service` and `erp-direct-ci.timer` as user units, reloads that user's systemd manager and enables the timer. It does not use `sudo`, modify the production collector service or enable `loginctl linger`. A missing user systemd manager is an installation blocker, not a successful background setup. Persistence after logout/reboot depends on the host's already approved user-service configuration and must be checked separately.

The service runs the copied controller, not a controller script replaced by the next source pull. Apply a reviewed controller update through the installation command and recheck the first receipt. A single controller lock prevents overlapping work from manual and timer invocations. Stop only this timer with `systemctl --user disable --now erp-direct-ci.timer` when maintenance is needed; do not stop the production receiver or collector.

## Acceptance evidence and scope

Record a real Ubuntu ARM64 run showing the source SHA, immutable image ID, completed typecheck, the regression suite result, local web build result and any approved feature-branch push SHA. Verify the timer's next/last trigger and an actual new run receipt. Synthetic local controller tests, a GitHub Idle runner or a successful `git fetch` alone do not establish that the full pipeline executed.

A local build creates web artifacts only. Cloudflare-managed Builds, `wrangler deploy`, `wrangler versions upload`, remote D1 migrations, production traffic changes, device/payment/SMS writes and mobile/Expo/APK builds remain outside this lane. Release and recovery gates stay in the existing release workflow.

### Implementation verification — 2026-12-01

The implementation was checked against source from main `ffcefc6de14858d589f58f312ad9dac8eecef2c7`, whose complete Git tree was verified as `f60536ccf28cb6663f3205ebb5efbbf690a3c405`. The available workspace runtime was Node **24.22.3** and Python **3.12.14**; it was not the approved Oracle Node 22/ARM64 runtime.

| Check | Observed result |
| --- | --- |
| Coordinator safety suite | 34/34 passed using actual temporary local Git repositories and simulated Docker verification; includes failed stages, moved refs, ordinary push rejection, uncertain push receipts and unconfirmed container cleanup. |
| Canonical stage orchestration | 7/7 passed with mocked external commands; checks stage order, failure boundaries and no direct-mode installer/download fallback. |
| Root `npm run typecheck` | Passed locally. Generated Worker declarations were retained as temporary evidence and excluded from the source change. |
| Root `npm run build` | Passed locally; web artifacts only. |
| Added existing regression entrypoints | All seven passed locally: accounting corrections, Phase-2 business, isolated backup, D1 backup verification/export, network configuration backup and Turbo Boost. |
| Compiled Worker navigation | Passed locally. |
| Sidebar regression | Passed locally, including 123 registered destinations. |
| Portable runtime regression | Did not pass in this workspace: `uv_interface_addresses` returned `Unknown system error 1` during network-interface enumeration. No application or test bypass was added. |
| Docker image build / Node 22 ARM64 container | Not executed in this session. Dockerfile shell/static checks passed; those are not image execution evidence. |
| Ubuntu service/timer installation | Not executed: this session had no authenticated Oracle command-execution channel. |

The complete Oracle pipeline and host activation remain unverified. The repository change is prepared code, not evidence that a service is already running. No GitHub Actions dispatch, Cloudflare build/upload/deploy, D1 write or production service change was performed for this setup.

## Tool references

- [Docker container run options](https://docs.docker.com/reference/cli/docker/container/run/): mount, network, user and resource controls.
- [Playwright browser installation](https://playwright.dev/docs/browsers): version-matched browsers, system dependencies and shared browser paths.
- [Playwright Docker guidance](https://playwright.dev/docs/docker): browser runtime requirements and container limitations.
- [npm configuration](https://docs.npmjs.com/cli/v11/using-npm/config/#ignore-scripts): installation-script suppression; explicitly run npm commands still execute their requested script, with pre/post hooks suppressed when this flag remains enabled.
