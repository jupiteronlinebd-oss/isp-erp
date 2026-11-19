# Oracle Ubuntu GitHub Runner — isolated setup (not yet installed)

Status: **preparation only**. This document does not install, register, or start a runner.

## Safety boundary

The Oracle host also runs the production BTRC receiver. A self-hosted Actions runner executes repository workflow code and should **not** be installed directly on the receiver host with access to its filesystem, Docker socket, sudo, credentials, or network secrets. A separate Ubuntu VM (ideally on Proxmox or a separate Oracle VM) is the recommended deployment target. A distinct Unix user alone does not provide strong isolation.

Do **not** modify `/opt/jupiterbd-collector`, `/opt/jupiterbd/isp-erp`, `/opt/jupiterbd-collector/data/receiver.db`, receiver environment files, compose services, or backup jobs. Do not add the runner account to `docker` or `sudo` groups. Do not install a runner as root.

## Safe installation on a *separate* Ubuntu VM

1. Provision a clean Ubuntu x86_64 VM with outbound HTTPS access. Use a dedicated non-privileged user, for example `ghrunner`.
2. In the repository, open **Settings > Actions > Runners > New self-hosted runner > Linux > x64**. Follow GitHub's **current** download and checksum commands inside the VM. Never copy registration tokens to commits, logs, tickets, or chat.
3. Extract the runner to a dedicated directory owned by `ghrunner`. Configure with a unique name, e.g. `JUPITER-ORACLE-UBUNTU-01`, and custom label `oracle-isolated-linux` in addition to default `self-hosted,Linux,X64`. Use a distinct `_work` directory on the isolated VM.
4. Start with `./run.sh` under the unprivileged account. Verify **Idle** in repository runner settings before optionally installing the runner service under that account. Do not run it on the production receiver.
5. Limit workflows using this runner to trusted, reviewed branches and non-deploying jobs. Avoid untrusted PR code, `pull_request_target`, arbitrary repository scripts, and deployment credentials on this runner.
6. Keep ERP production deployment on the existing Windows runner; do not change `.github/workflows/deploy.yml`. Keep Oracle receiver deployment manual-only, gated by the existing production environment.
7. Confirm the production receiver's `/health`, SQLite integrity, and existing backup schedule remain unchanged before and after any infrastructure work.

## Verification checklist

- [ ] Runner VM is separate from production BTRC receiver host
- [ ] Runner user has no sudo or Docker socket privileges
- [ ] GitHub shows runner online/idle with `oracle-isolated-linux` label
- [ ] A read-only diagnostic job succeeds with no production secrets
- [ ] BTRC receiver health and backups unaffected
- [ ] No production workflow changed or auto-deployed

## Pending prerequisites

A separate Ubuntu VM or equivalent strong isolation and a fresh GitHub registration token are required. Registration cannot be completed by committing files to GitHub alone. Do not run any installation steps against the production Oracle receiver host until isolation is approved.
