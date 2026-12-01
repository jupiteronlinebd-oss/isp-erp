#!/usr/bin/env bash
# Called from an exact, reviewed source archive by the one-time PowerShell bootstrap.
set -Eeuo pipefail
umask 077
src=$(cd "$(dirname "$0")/../.." && pwd -P)
sha=${1:?exact Git commit required}
[[ $EUID == 0 && $sha =~ ^[0-9a-f]{40}$ ]]
repo=/opt/jupiterbd/isp-erp
lib=/usr/local/lib/jupiter-oracle-deploy
etc=/etc/jupiter-oracle-deploy
for tool in git node npm npx python3 flock systemctl systemd-sysusers pkcheck curl; do command -v "$tool" >/dev/null; done
[[ -d "$repo" && -d /run/systemd/system && -d /etc/polkit-1/rules.d ]]
node -e 'if (+process.versions.node.split(".")[0]<22) process.exit(1)'
[[ "$(git -c safe.directory="$repo" -C "$repo" remote get-url origin)" == https://github.com/jupiteronlinebd-oss/isp-erp.git ]]
install -d -m 0755 "$lib"
install -d -m 0700 "$etc"
exec 9>"$etc/install.lock"
flock -n 9
secret() {
  local name=$1 prompt=$2 pattern=$3 value
  if [[ -s "$etc/$name" ]]; then return; fi
  read -rsp "$prompt: " value </dev/tty
  echo >&2
  [[ "$value" =~ $pattern ]] || { echo "Invalid $name" >&2; return 1; }
  printf '%s' "$value" > "$etc/$name.new"
  chmod 0600 "$etc/$name.new"
  mv -fT "$etc/$name.new" "$etc/$name"
}
secret cloudflare-account "Cloudflare account ID" '^[0-9a-f]{32}$'
secret cloudflare-token "Cloudflare token (Worker publish and release preflight reads)" '^[a-zA-Z0-9_.-]{20,}$'
if [[ ! -f "$etc/github-read" ]]; then
  if GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false git -c credential.helper= ls-remote --exit-code https://github.com/jupiteronlinebd-oss/isp-erp.git refs/heads/main >/dev/null 2>&1; then
    install -m 0600 /dev/null "$etc/github-read"
  else
    secret github-read "GitHub repository contents read-only token" '^[a-zA-Z0-9_.-]{20,}$'
  fi
fi
install -m 0644 "$src/scripts/oracle-auto-deploy.sh" "$lib/"
for file in preflight.py events.py regressions.py; do install -m 0644 "$src/scripts/oracle-deploy/$file" "$lib/"; done
install -m 0755 "$src/scripts/oracle-deploy/git-askpass.sh" "$lib/"
printf '%s\n' "$sha" | install -m 0644 /dev/stdin "$lib/baseline"
version=$(node -p 'require(process.argv[1]).packages["node_modules/wrangler"].version' "$src/package-lock.json")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
install -d -m 0755 "$lib/wrangler"
(umask 022; npm install --prefix "$lib/wrangler" --ignore-scripts --no-audit --no-fund --include=optional "wrangler@$version")
for user in jupiter-oracle-publish jupiter-oracle-qa; do
  printf 'u %s - "ERP release service" /nonexistent /usr/sbin/nologin\n' "$user" | systemd-sysusers -
done
install -m 0644 "$src"/scripts/oracle-deploy/*.service "$src"/scripts/oracle-deploy/*.timer /etc/systemd/system/
install -m 0644 "$src/scripts/oracle-deploy/70-jupiter-oracle-deploy.rules" /etc/polkit-1/rules.d/
(umask 022; python3 -I "$src/scripts/mikrotik/collector-node.py" --prepare https://erp.jupiterbd.net)
if [[ -s /etc/jupiter-collector-bridge/bridge.json ]]; then
  install -m 0644 "$src/scripts/mikrotik/collector-notification-bridge.mjs" /usr/local/lib/jupiter-collector-node/
  install -m 0644 "$src/scripts/mikrotik/jupiter-collector-bridge.service" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now jupiter-collector-bridge.service
fi
if [[ -s /etc/jupiter-collector-vault/vault.json ]]; then
  (umask 022; bash "$src/scripts/mikrotik/install-collector-vault.sh")
fi
systemctl daemon-reload
printf 'f /run/lock/jupiter-oracle-release.lock 0644 root root -\n' | install -m 0644 /dev/stdin /etc/tmpfiles.d/jupiter-oracle-release.conf
systemd-tmpfiles --create /etc/tmpfiles.d/jupiter-oracle-release.conf
# On first installation, use the owner's existing checkout identity to fast-forward
# main only after this precise revision passes the same isolated Linux tests.
owner=${SUDO_USER:?Run the bootstrap with sudo from the owner checkout}
owner_git() { runuser -u "$owner" -- git -C "$repo" "$@"; }
owner_git fetch --no-tags origin main
if ! owner_git merge-base --is-ancestor "$sha" FETCH_HEAD; then
  owner_git merge-base --is-ancestor FETCH_HEAD "$sha" || { echo "main diverged; merge and qualify its new head" >&2; exit 1; }
  install -d -m 0755 -o jupiter-oracle-publish -g jupiter-oracle-publish /var/lib/jupiter-oracle-publish
  pub=/var/lib/jupiter-oracle-publish
  # Serialize with any previously installed timer or ERP button.
  exec 8</run/lock/jupiter-oracle-release.lock
  flock 8
  for marker in request bootstrap; do
    printf '%s\n' "$sha" | runuser -u jupiter-oracle-publish -- tee "$pub/$marker" >/dev/null
    runuser -u jupiter-oracle-publish -- chmod 0644 "$pub/$marker"
  done
  trap 'runuser -u jupiter-oracle-publish -- rm -f -- "$pub/bootstrap"' EXIT
  systemctl start jupiter-oracle-qa.service
  [[ "$(cat /var/lib/jupiter-oracle-qa/qualified)" == "$sha" ]]
  owner_git push origin "$sha:refs/heads/main"
  runuser -u jupiter-oracle-publish -- rm -f -- "$pub/bootstrap"
  trap - EXIT
  flock -u 8
fi
systemctl enable --now jupiter-oracle-deploy.timer
systemctl is-active --quiet jupiter-oracle-deploy.timer
echo "Oracle timer active. Pair this host in Network > Ubuntu Collector using the printed ID."
