export const transports = {
  api: "API",
  api_ssl: "API-SSL",
  direct_rest: "HTTPS / REST",
  outbound_agent: "2-Script Agent",
  snmp: "SNMP (read-only)",
  tunnel_rest: "VPN / Tunnel",
} as const;
export type Transport = keyof typeof transports;
export const workspaceTabs = {
  routers: "Routers & Setup",
  queue: "Pending Task Queue",
  discovery: "Discovery & Mapping",
  clients: "ERP Clients",
  unmapped: "Unmapped Clients",
} as const;
export type WorkspaceTab = keyof typeof workspaceTabs;
export const metricLabels = {
  version: "RouterOS version", publicIp: "Public IP", tunnelIp: "Tunnel IP",
  cpu: "CPU load", ram: "RAM used / total", uptime: "Uptime",
  active: "Active PPPoE", poll: "Last poll",
} as const;
export type RoutePreference = { key: Transport; enabled: boolean };
export type SyncPolicy = {
  routes: RoutePreference[]; tabs: WorkspaceTab[]; metrics: (keyof typeof metricLabels)[];
  neighbors?:boolean; tunnelInterface?:string; pull: boolean; push: boolean; interval: number | null; retries: number | null;
};
export function validPolicy(value: unknown): value is SyncPolicy {
  if (!value || typeof value !== "object") return false;
  const p = value as SyncPolicy;
  function subset(value: unknown, keys: object) {
    return Array.isArray(value) && new Set(value).size === value.length &&
      value.every(k => typeof k === "string" && Object.hasOwn(keys, k));
  }
  return Array.isArray(p.routes) && p.routes.length === Object.keys(transports).length &&
    p.routes.every(r => r && Object.hasOwn(transports, r.key) && typeof r.enabled === "boolean") &&
    new Set(p.routes.map(r => r.key)).size === p.routes.length &&
    subset(p.tabs, workspaceTabs) && p.tabs.includes("routers") && subset(p.metrics, metricLabels) &&
    (p.neighbors===undefined || typeof p.neighbors==="boolean") &&
    (p.tunnelInterface===undefined || typeof p.tunnelInterface==="string" && p.tunnelInterface.length<=64 && !/[\u0000-\u001f]/.test(p.tunnelInterface)) &&
    typeof p.pull === "boolean" && typeof p.push === "boolean" &&
    (p.interval === null || Number.isSafeInteger(p.interval) && p.interval > 0 && p.interval <= 86400) &&
    (p.retries === null || Number.isSafeInteger(p.retries) && p.retries >= 0 && p.retries <= 50);
}
export function legacyPolicy(legacy: {mode_key:string;enabled:number;priority:number}[], apiSsl: boolean): SyncPolicy {
  const routes: RoutePreference[] = [];
  for (const r of [...legacy].sort((a,b) => a.priority-b.priority)) {
    if (Object.hasOwn(transports,r.mode_key)) routes.push({key:r.mode_key as Transport,enabled:!!r.enabled});
  }
  for (const key of Object.keys(transports) as Transport[]) {
    if (!routes.some(r=>r.key===key)) routes.push({key,enabled:key==="api_ssl" && apiSsl});
  }
  return {routes,tabs:Object.keys(workspaceTabs) as WorkspaceTab[],metrics:Object.keys(metricLabels) as SyncPolicy["metrics"],
    pull:true,push:true,interval:null,retries:null};
}
/** Use only configured adapters for this operation, in the operator's saved order. */
export function orderedPaths(policy: SyncPolicy, supported: readonly Transport[]) {
  return policy.routes.filter(r => r.enabled && supported.includes(r.key)).map(r=>r.key);
}
