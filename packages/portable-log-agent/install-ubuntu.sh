#!/bin/sh
set -eu
# Run: sudo sh install-ubuntu.sh (from extracted package).
# Prerequisites: Node 22+, systemd, root-owned /etc/jupiterbd-log-agent.env.
# Required env: ERP_LOG_URL, ERP_PAIRING_TOKEN, LOG_SERVER_ID, LOG_ALLOWED_SOURCE_IPS.
# Optional LOG_PUBLIC_IP. Use an unprivileged syslog port and scoped firewall.
[ "$(id -u)" = 0 ] || { echo 'Run as root'; exit 1; }
NODE="$(command -v node)"
"$NODE" -e 'if(+process.versions.node.split(".")[0]<22)process.exit(1)'
HERE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
[ -f /etc/jupiterbd-log-agent.env ] && [ ! -L /etc/jupiterbd-log-agent.env ] || { echo 'Provision /etc/jupiterbd-log-agent.env first'; exit 1; }
chown root:root /etc/jupiterbd-log-agent.env
chmod 600 /etc/jupiterbd-log-agent.env
getent passwd jupiterbd-log-agent >/dev/null || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin jupiterbd-log-agent
install -d -o root -g root -m 0755 /opt/jupiterbd-log-agent
install -o root -g root -m 0644 "$HERE/agent.mjs" /opt/jupiterbd-log-agent/agent.mjs
install -d -o jupiterbd-log-agent -g jupiterbd-log-agent -m 0700 /var/lib/jupiterbd-log-agent
cat >/etc/systemd/system/jupiterbd-log-agent.service <<EOF
[Unit]
Description=Portable ERP Log Agent
After=network-online.target
Wants=network-online.target
[Service]
User=jupiterbd-log-agent
Group=jupiterbd-log-agent
WorkingDirectory=/var/lib/jupiterbd-log-agent
EnvironmentFile=/etc/jupiterbd-log-agent.env
ExecStart=$NODE /opt/jupiterbd-log-agent/agent.mjs
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/jupiterbd-log-agent
UMask=0077
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable jupiterbd-log-agent.service
systemctl restart jupiterbd-log-agent.service
systemctl is-active jupiterbd-log-agent.service
