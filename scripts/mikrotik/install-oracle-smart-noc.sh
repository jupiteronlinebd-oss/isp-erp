#!/usr/bin/env bash
# Stage this script and oracle-smart-noc.py from the same verified release in a private root-owned directory.
set -Eeuo pipefail
umask 077
stage=$(cd "$(dirname "$0")" && pwd -P)
source_file=$stage/oracle-smart-noc.py
agent=/usr/local/lib/jupiter-collector-node/node.py
config=/etc/jupiter-collector-node/node.json
base=jupiter-oracle-smart-noc
unit=/etc/systemd/system/$base
dest=/usr/local/lib/jupiter-collector-node/oracle-smart-noc.py
marker="# JupiterBD Oracle Smart NOC managed component"
[[ $EUID == 0 && $(stat -c '%u:%a' "$stage") == 0:700 && -f "$source_file" && ! -L "$source_file" ]]
[[ -f "$agent" && ! -L "$agent" && -f "$config" && ! -L "$config" && $(stat -c '%u:%a' "$config") == 0:600 ]]
[[ $(stat -c '%u:%a' "$(dirname "$agent")") =~ ^0:7[05][05]$ && $(stat -c '%u:%a' "$agent") =~ ^0:[67][04][04]$ ]]
systemctl is-active --quiet jupiter-collector-node.service
exec 9>"/run/$base.install.lock"
flock -n 9 || exit 1
/usr/bin/python3 -I -B -c 'import ast,sys;ast.parse(open(sys.argv[1]).read())' "$source_file"
grep -Fqx "$marker" "$source_file"
cat > "$stage/$base.service" <<SERVICE
$marker
[Unit]
Description=Oracle Smart NOC evaluation
After=network-online.target jupiter-collector-node.service
ConditionPathExists=$config
[Service]
Type=oneshot
User=jupiter-collector-node
LoadCredential=node.json:$config
StateDirectory=$base
StateDirectoryMode=0700
ExecStart=/usr/bin/python3 -I -B $dest
TimeoutStartSec=150
ProtectHome=yes
ProtectSystem=strict
PrivateDevices=yes
PrivateTmp=yes
NoNewPrivileges=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
CapabilityBoundingSet=
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
MemoryMax=96M
TasksMax=4
UMask=0077
SERVICE
cat > "$stage/$base.timer" <<TIMER
$marker
[Unit]
Description=Oracle Smart NOC sample window
[Timer]
OnActiveSec=45
OnUnitInactiveSec=60
AccuracySec=5
[Install]
WantedBy=timers.target
TIMER
systemd-analyze verify "$stage/$base.service" "$stage/$base.timer"
if [[ ! -d /var/backups ]]; then install -d -m 0755 /var/backups; fi
backup=$(mktemp -d "/var/backups/$base.XXXXXXXX")
for path in "$dest" "$unit.service" "$unit.timer"; do
  [[ ! -L "$path" ]]
  if [[ -e "$path" ]]; then
    grep -Fqx "$marker" "$path"
    cp -p "$path" "$backup/"
  fi
done
active=no
enabled=no
if systemctl is-active --quiet "$base.timer"; then active=yes; fi
if systemctl is-enabled --quiet "$base.timer"; then enabled=yes; fi
echo "Smart NOC code rollback directory $backup"
rollback() {
  trap - ERR
  set +e
  echo "Smart NOC preflight failed. Restoring previous code and timer. Review the service journal." >&2
  systemctl disable --now "$base.timer"
  for path in "$dest" "$unit.service" "$unit.timer"; do
    if [[ -f "$backup/$(basename "$path")" ]]; then
      cp -p "$backup/$(basename "$path")" "$path"
    elif [[ -f "$path" ]] && grep -Fqx "$marker" "$path"; then
      rm -- "$path"
    fi
  done
  systemctl daemon-reload
  if [[ $enabled == yes ]]; then systemctl enable "$base.timer"; fi
  if [[ $active == yes ]]; then systemctl start "$base.timer"; fi
  exit 1
}
trap rollback ERR
if [[ $active == yes ]]; then systemctl stop "$base.timer"; fi
if systemctl is-active --quiet "$base.service"; then echo "Evaluation busy, defer upgrade."; false; fi
install -m 0644 "$source_file" "$dest"
install -m 0644 "$stage/$base.service" "$unit.service"
install -m 0644 "$stage/$base.timer" "$unit.timer"
systemctl daemon-reload
systemd-run --quiet --collect --wait --pipe --unit="$base-check" -p User=jupiter-collector-node \
  -p "LoadCredential=node.json:$config" -p "StateDirectory=$base" -p StateDirectoryMode=0700 \
  -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p TimeoutStartSec=150 \
  /usr/bin/python3 -I -B "$dest" --check
systemctl enable --now "$base.timer"
systemctl is-active --quiet "$base.timer"
trap - ERR
echo "Smart NOC timer active. No automatic device assignments or relay configuration."
