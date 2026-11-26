import installerSource from "../../scripts/mikrotik/oracle-host-install.py?raw";
import launcherSource from "../../scripts/mikrotik/oracle-host-launcher.py?raw";
import { getOracleHostBundle } from "./oracle-host-bundle";

export type OracleHostInstallerPayload = {
  oracle_key: string | null;
  key_from_existing_host_required: boolean;
  version?: string;
  capabilities?: string[];
};

export type OracleHostInstallerOptions = {
  origin: string;
  payload: OracleHostInstallerPayload;
  private_networks?: string[];
  allow_public_api_ssl?: boolean;
  allow_public_plain_api?: boolean;
  allow_router_collection?: boolean;
};

const approvedNetworks = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"];

function ipv4(value: string): number {
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) {
    throw new Error("A canonical private IPv4 CIDR is required.");
  }
  return parts.reduce((result, part) => result * 256 + Number(part), 0);
}

function cidr(value: string): [number, number] {
  if (typeof value !== "string") throw new Error("A private IPv4 CIDR is required.");
  const parts = value.split("/");
  if (parts.length !== 2 || !/^(0|[1-9]\d?)$/.test(parts[1]) || Number(parts[1]) > 32) {
    throw new Error("A canonical private IPv4 CIDR is required.");
  }
  const start = ipv4(parts[0]);
  const size = 2 ** (32 - Number(parts[1]));
  if (start % size !== 0) throw new Error("The private CIDR must use its network address.");
  return [start, start + size - 1];
}

function encode(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  if (bytes.length > 2 * 1024 * 1024) throw new Error("Oracle setup is larger than its allowed limit.");
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Build a one-time, central host setup only after an explicit admin download. */
export async function buildOracleHostInstaller(options: OracleHostInstallerOptions): Promise<{ filename: string; script: string }> {
  const { origin, payload } = options;
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) {
    throw new Error("Open the ERP through its HTTPS origin before downloading Oracle setup.");
  }
  if (!payload || typeof payload.key_from_existing_host_required !== "boolean"
      || (payload.oracle_key === null ? payload.key_from_existing_host_required !== true
        : typeof payload.oracle_key !== "string" || !/^[0-9a-f]{64}$/.test(payload.oracle_key)
          || payload.key_from_existing_host_required !== false)) {
    throw new Error("The Oracle setup key response is invalid.");
  }
  const networks = options.private_networks ?? approvedNetworks;
  const publicTls = options.allow_public_api_ssl ?? true;
  if (!Array.isArray(networks) || networks.length < 1 || networks.length > 32 || typeof publicTls !== "boolean" || (options.allow_public_plain_api !== undefined && typeof options.allow_public_plain_api !== "boolean") ||
      (options.allow_router_collection !== undefined && typeof options.allow_router_collection !== "boolean")) {
    throw new Error("The global Oracle network policy is invalid.");
  }
  const approved = approvedNetworks.map(cidr);
  for (const network of networks) {
    const [start, end] = cidr(network);
    if (!approved.some(([low, high]) => start >= low && end <= high)) {
      throw new Error("The Oracle private network policy must stay within approved private address ranges.");
    }
  }
  const bundle = await getOracleHostBundle();
  const encoded = encode({
    origin, oracle_key: payload.oracle_key,
    key_from_existing_host_required: payload.key_from_existing_host_required,
    policy: { private_networks: [...networks], allow_public_api_ssl: publicTls,
      ...(options.allow_public_plain_api !== undefined ? { allow_public_plain_api: options.allow_public_plain_api } : {}),
      ...(options.allow_router_collection !== undefined ? { allow_router_collection: options.allow_router_collection } : {}) },
    launcher: launcherSource, bundle,
  });
  // All variable data stays inside base64 JSON. It is never shell/Python syntax.
  const script = `#!/usr/bin/env bash
set -euo pipefail
umask 077
# This private download may contain the Oracle host key. Delete it after setup.
# One host service discovers later authorized ERP routers and approved code updates.
if [ "$(id -u)" -ne 0 ]; then
  echo 'Run this downloaded file with sudo bash.' >&2
  exit 2
fi
python3 -I - <<'JUPITER_ORACLE_INSTALL_PY'
INSTALL_PAYLOAD = '${encoded}'
${installerSource}
JUPITER_ORACLE_INSTALL_PY
`;
  return { filename: "jupiterbd-oracle-host-install.sh", script };
}

export default buildOracleHostInstaller;
