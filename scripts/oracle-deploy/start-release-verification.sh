#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd -P)
[[ $EUID == 0 && $root =~ ^/run/jupiter-verify\.[A-Za-z0-9]{8}$ && $(stat -c '%u:%a' "$root") == 0:700 ]]
unit=jupiter-oracle-release-verification
started=$(date --iso-8601=seconds)
code=0
systemd-run --unit="$unit" --wait --collect --service-type=exec \
  -p "RuntimeDirectory=${root#/run/}" -p RuntimeDirectoryMode=0700 \
  -p StateDirectory=jupiter-oracle-release-verification -p StateDirectoryMode=0700 \
  -p ConfigurationDirectory=jupiter-oracle-release-verification -p ConfigurationDirectoryMode=0700 \
  -p LoadCredential=account:/etc/jupiter-oracle-deploy/cloudflare-account \
  -p LoadCredential=token:/etc/jupiter-oracle-deploy/cloudflare-token \
  -p UMask=0077 -p ProtectSystem=strict -p PrivateTmp=yes -p ProtectHome=yes -p NoNewPrivileges=yes \
  /usr/bin/python3 -I -B "$root/scripts/oracle-deploy/verify-release-backup.py" || code=$?
journalctl -u "$unit" --since "$started" --no-pager -o cat -n 16
if ((code != 0)); then exit "$code"; fi
systemctl enable --now jupiter-oracle-deploy.timer
systemctl is-active jupiter-oracle-deploy.timer
