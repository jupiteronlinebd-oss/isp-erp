export const nodeServices = ["collector", "chr", "messaging-bridge", "genieacs"] as const;
export const instanceProfiles = ["radius", "syslog", "messaging"] as const;
export const cpeOperations = ["cpe-inspect", "cpe-reboot", "cpe-wifi"] as const;
export const hostOperations = [
  "start",
  "stop",
  "restart",
  "ping",
  "traceroute",
  "port-check",
  "deploy-now",
  "instance-create",
  "instance-start",
  "instance-stop",
  "instance-remove",
  "vault-sync",
  "vault-restore-drill",
  "rotate-logs",
  "clean-cache",
] as const;
export const nodeCapabilities = [...hostOperations, ...cpeOperations] as const;
export type HostOperation = (typeof hostOperations)[number];
export function validAction(op: string, target: string): boolean {
  if (["start", "stop", "restart"].includes(op)) return nodeServices.some((s) => s === target);
  if (["ping", "traceroute", "port-check"].includes(op)) return /^[1-9]\d{0,9}$/.test(target);
  if (op === "deploy-now") return target === "host";
  if (op.startsWith("instance-"))
    return hostOperations.some((s) => s === op) && instanceProfiles.some((s) => s === target);
  return (
    ["vault-sync", "vault-restore-drill", "rotate-logs", "clean-cache"].includes(op) && target === "host"
  );
}
