#!/usr/bin/env bash
# One-time lab bootstrap on the Oracle host. No apt, firewall or production ERP calls.
set -euo pipefail
umask 077
src=$(cd -- "$(dirname -- "$0")" && pwd -P)
state=/var/lib/mikrotik-chr
lib=/usr/local/lib/mikrotik-chr
images=/usr/local/share/mikrotik-chr
die() { echo "$*" >&2; exit 1; }
[[ $(id -u) == 0 && $(uname -m) == aarch64 ]] || die "Requires the Ubuntu ARM64 host administrator"
exec 9>/run/lock/mikrotik-chr-install.lock
flock -x 9
for t in qemu-system-aarch64 qemu-img openssl wg nc curl unzip sha256sum systemctl runuser node python3 snmpget ss; do
  command -v "$t" >/dev/null || die "Missing pre-provisioned dependency: $t"
done
/usr/bin/python3 -c 'import pexpect'
[[ -r /usr/share/AAVMF/AAVMF_CODE.fd && -r /usr/share/AAVMF/AAVMF_VARS.fd ]] || die "Install qemu-efi-aarch64 before setup"
owned() { [[ ! -e $1 || ( -d $1 && ! -L $1 && -f $1/.jupiter-chr-lab-v1 ) ]]; }
for dir in "$lib" "$images" "$state"; do owned "$dir" || die "Existing unmanaged directory: $dir"; done
for unit in mikrotik-chr.service mikrotik-chr-peers.service mikrotik-chr-syslog.service; do
  path=/etc/systemd/system/$unit
  [[ ! -e $path ]] || cmp -s "$src/$unit" "$path" || die "Installed unit differs; review an explicit upgrade: $unit"
done
host_state() {
  for service in rsyslog.service jupiterbd-oracle-runner.service; do
    systemctl show "$service" --property=ActiveState,MainPID
  done
  ss -H -ltn 'sport = :22' | awk '{print $4}' | sort -u
}
before=$(host_state)
verify_and_register() {
  /usr/bin/python3 "$src/verify-chr-arm64.py"
  [[ $(host_state) == "$before" ]] || die "Protected host service or SSH listener changed during setup; inspect host"
  node --experimental-strip-types "$src/register-chr-in-erp.mjs"
}
if [[ -f $state/ready ]]; then
  systemctl enable --now mikrotik-chr-syslog.service mikrotik-chr.service mikrotik-chr-peers.service
  verify_and_register
  echo "Existing lab and read-only registration verified."
  exit 0
fi
[[ ! -e $state ]] || die "Incomplete or unrecognized state requires operator review"
version=7.24.5
# Official HTTPS releases may be fetched directly. Optional independent vendor pins are verified.
# An offline archive needs its expected digest because its transport is unknown.
# Root-owned temporary workspace. Only the new guest disk is commissioned.
work=$(mktemp -d /var/lib/.mikrotik-chr.XXXXXX)
trap 'rm -rf -- "$work"' EXIT
stage=$work/lab
install -d -m 0700 "$stage" "$stage/share" "$stage/guest"
stage_zip() {
  local optional=$1 basename=$2 digest=$3
  if [[ -n $optional ]]; then
    [[ -n $digest ]] || die "Offline archive requires its trusted SHA-256"
    cp -- "$optional" "$work/$basename"
  else
    curl --fail --location --proto '=https' --proto-redir '=https' --retry 2 -o "$work/$basename" \
      "https://download.mikrotik.com/routeros/$version/$basename"
  fi
  if [[ -n $digest ]]; then
    [[ $digest =~ ^[a-fA-F0-9]{64}$ ]] || die "Invalid archive digest"
    printf '%s  %s\n' "$digest" "$work/$basename" | sha256sum --check --status
  fi
  (cd "$work" && sha256sum "$basename") >> "$stage/vendor-sha256.txt"
}
raw="chr-$version-arm64.img"
pkg="all_packages-arm64-$version.zip"
stage_zip "${CHR_IMAGE_ZIP:-}" "$raw.zip" "${CHR_IMAGE_SHA256:-}"
stage_zip "${CHR_PACKAGES_ZIP:-}" "$pkg" "${CHR_PACKAGES_SHA256:-}"
unzip -p "$work/$raw.zip" "$raw" > "$work/chr.img"
unzip -p "$work/$pkg" "zerotier-$version-arm64.npk" > "$stage/share/zerotier.npk"
[[ -s $stage/share/zerotier.npk && $(stat -c %s "$work/chr.img") -le 1073741824 ]] || die "Invalid vendor image or missing ZeroTier package"
qemu-img convert -f raw -O qcow2 "$work/chr.img" "$work/clean.qcow2"
qemu-img resize -q -f qcow2 "$work/clean.qcow2" 1G
qemu-img check -q "$work/clean.qcow2"
cp --sparse=always "$work/clean.qcow2" "$stage/chr-arm64.qcow2"
cp /usr/share/AAVMF/AAVMF_VARS.fd "$stage/guest/uefi.fd"
python3 - "$stage/settings.json" <<'PY'
import ipaddress,json,os,re,sys,socket
from pathlib import Path
bind=str(ipaddress.IPv4Address(os.getenv('CHR_VPN_BIND','127.0.0.1')))
name=os.getenv('CHR_NAME','JONS-Oracle-CHR-Lab')
endpoint=os.getenv('CHR_VPN_ENDPOINT','127.0.0.1')
if not re.fullmatch(r'[A-Za-z0-9-]{1,48}',name) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]{0,200}',endpoint):
    sys.exit('Invalid lab identity or endpoint')
try: san='IP:'+str(ipaddress.IPv4Address(endpoint))
except ValueError: san='DNS:'+endpoint
zt=os.getenv('CHR_ZT_NETWORK','')
if zt and not re.fullmatch(r'[0-9a-f]{16}',zt):sys.exit('Invalid ZeroTier network ID')
if bind!='127.0.0.1' and endpoint=='127.0.0.1':sys.exit('Set CHR_VPN_ENDPOINT for non-loopback VPN access')
# Check all requested sockets before provisioning. No host listener is replaced.
for proto,address,ports in [(socket.SOCK_STREAM,'127.0.0.1',(18729,18291,18022)),(socket.SOCK_DGRAM,'127.0.0.1',(18161,15514)),(socket.SOCK_STREAM,bind,(18443,)),(socket.SOCK_DGRAM,bind,(500,4500,1701,13231))]:
    for port in ports:
        with socket.socket(socket.AF_INET,proto) as s:s.bind((address,port))
Path(sys.argv[1]).write_text(json.dumps(dict(vpn_bind=bind,endpoint=endpoint,name=name,san=san,zt_network=zt,syslog_host='10.0.2.2',syslog_port=15514)))
PY
if ! getent passwd mikrotik-chr >/dev/null; then
  useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin mikrotik-chr
elif [[ $(getent passwd mikrotik-chr | cut -d: -f6,7) != /nonexistent:/usr/sbin/nologin ]]; then
  die "Unexpected existing service account"
fi
if [[ -c /dev/kvm ]] && getent group kvm >/dev/null; then usermod -a -G kvm mikrotik-chr; fi
# Run the guest and its serial console as the unprivileged service account.
chgrp mikrotik-chr "$work"; chmod 0710 "$work"
install -d -m 0755 "$lib"; touch "$lib/.jupiter-chr-lab-v1"
for f in chr-arm64.py chr-console.py chr-commission.py chr-lab-network.py; do install -m 0644 "$src/$f" "$lib/$f"; done
chown -R mikrotik-chr:mikrotik-chr "$stage"
runuser -u mikrotik-chr -- /usr/bin/python3 "$lib/chr-commission.py" "$stage" "$version"
qemu-img check -q "$stage/chr-arm64.qcow2"
rm -r -- "$stage/share"
chown -R root:root "$stage/credentials"
chmod 0700 "$stage/credentials"
install -m 0400 -o mikrotik-chr -g mikrotik-chr "$stage/credentials/subscribers.json" "$stage/guest/subscribers.json"
chown root:mikrotik-chr "$stage" "$stage/settings.json"
chmod 0750 "$stage"; chmod 0640 "$stage/settings.json"
touch "$stage/.jupiter-chr-lab-v1" "$stage/ready"
install -d -m 0755 "$images"; touch "$images/.jupiter-chr-lab-v1"
install -m 0444 "$work/clean.qcow2" "$images/chr-arm64-clean.qcow2"
digest=$(sha256sum "$images/chr-arm64-clean.qcow2" | cut -d' ' -f1)
printf '{"version":"%s","sha256":"%s"}\n' "$version" "$digest" > "$images/chr-arm64-clean.json"
chmod 0444 "$images/chr-arm64-clean.json"
for unit in mikrotik-chr.service mikrotik-chr-peers.service mikrotik-chr-syslog.service; do
  install -m 0644 "$src/$unit" "/etc/systemd/system/$unit"
done
mv -T "$stage" "$state"
systemctl daemon-reload
systemctl enable --now mikrotik-chr-syslog.service mikrotik-chr.service mikrotik-chr-peers.service
verify_and_register
echo "Lab started. Credentials, WireGuard client configuration and public CA: $state/credentials"
