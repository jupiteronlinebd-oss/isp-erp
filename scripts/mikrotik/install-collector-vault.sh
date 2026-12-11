#!/usr/bin/env bash
# Install on the single installation-owned backup host after provisioning its private credentials.
set -euo pipefail
[[ $(id -u) == 0 ]]
src=$(cd -- "$(dirname -- "$0")" && pwd -P)
cfg=/etc/jupiter-collector-vault
for item in "$cfg" "$cfg/vault.json" "$cfg/rclone.conf" "$cfg/age.identity"; do
  [[ ! -L "$item" && $(stat -c '%u' "$item") == 0 && $((8#$(stat -c '%a' "$item") & 077)) == 0 ]]
done
for prog in /usr/bin/python3 /usr/bin/age /usr/bin/rclone /usr/bin/systemd-sysusers; do test -x "$prog"; done
calendar=$(python3 -I -c 'import json,sys,re; c=json.load(open(sys.argv[1])); s=c["daily_utc"]; assert re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]",s); print(s)' "$cfg/vault.json")
marker='# Managed by JupiterBD collector vault v1'
for file in /etc/systemd/system/jupiter-collector-vault-{backup.service,restore.service,backup.timer} /etc/sysusers.d/jupiter-collector-vault.conf; do
  [[ ! -L "$file" && ( ! -e "$file" || $(head -n1 "$file") == "$marker" ) ]]
done
install -d -m 755 /etc/sysusers.d /usr/local/lib/jupiter-collector-node
printf '%s\nu jupiter-collector-vault - "ERP offline vault" /nonexistent /usr/sbin/nologin\n' "$marker" > /etc/sysusers.d/jupiter-collector-vault.conf
systemd-sysusers /etc/sysusers.d/jupiter-collector-vault.conf
dest=/var/backups/jupiterbd-erp
if [[ -e $dest ]]; then [[ ! -L $dest && -d $dest && $(stat -c %U "$dest") == jupiter-collector-vault ]]; fi
install -d -m 0700 -o jupiter-collector-vault -g jupiter-collector-vault "$dest"
tool=/usr/local/lib/jupiter-collector-node/vault.py
[[ ! -L "$tool" && ( ! -e "$tool" || $(sed -n '2p' "$tool") == '"""Mirror an installation-owned D1 export and encrypted network config receipts."""' ) ]]
install -m 0644 "$src/collector-vault.py" "$tool"
for mode in backup restore; do
  unit=/etc/systemd/system/jupiter-collector-vault-$mode.service
  {
    printf '%s\n' "$marker" '[Unit]' 'Description=ERP encrypted vault' 'After=network-online.target' '[Service]' 'Type=oneshot' 'User=jupiter-collector-vault' 'UMask=0077'
    printf 'LoadCredential=vault.json:%s/vault.json\n' "$cfg"
    printf 'LoadCredential=age.identity:%s/age.identity\n' "$cfg"
    if [[ $mode == backup ]]; then printf 'LoadCredential=rclone.conf:%s/rclone.conf\n' "$cfg"; fi
    printf '%s\n' 'RuntimeDirectory=jupiter-collector-vault-'$mode 'RuntimeDirectoryMode=0700' 'PrivateTmp=yes' 'ProtectSystem=strict' 'ProtectHome=yes' 'NoNewPrivileges=yes' 'CapabilityBoundingSet=' 'PrivateDevices=yes' 'TimeoutStartSec=2h' "ReadWritePaths=$dest" "ExecStart=/usr/bin/python3 -I -B $tool $mode"
  } > "$unit"
done
{
  printf '%s\n' "$marker" '[Unit]' 'Description=Daily ERP vault backup' '[Timer]' "OnCalendar=*-*-* $calendar:00 UTC" 'Persistent=false' 'AccuracySec=1min' '[Install]' 'WantedBy=timers.target'
} > /etc/systemd/system/jupiter-collector-vault-backup.timer
systemctl daemon-reload
systemctl enable --now jupiter-collector-vault-backup.timer
