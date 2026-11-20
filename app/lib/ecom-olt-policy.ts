/** ECOM E08GP-2S+ monitoring policy. No database, credentials, or router changes. */
export const ECOM_OLT_POLICY = Object.freeze({
  model: "ECOM_GPON",
  monitoring: "auto" as const,
  connection: "fallback" as const,
  primaryTransport: "telnet" as const,
  fallbackTransport: "snmp-collector" as const,
  onuSyncIntervalMs: 5 * 60 * 1000,
  opticalRefresh: "manual" as const,
  preserveLastKnownOnFailure: true,
});

export type EcomTransportHealth = {
  telnetAvailable: boolean;
  collectorConfigured: boolean;
  collectorFresh: boolean;
};

/** Never mistake an unconfigured/stale SNMP collector for a working fallback. */
export function selectEcomTransport(health: EcomTransportHealth): "telnet" | "snmp-collector" | "unavailable" {
  if (health.telnetAvailable) return "telnet";
  if (health.collectorConfigured && health.collectorFresh) return "snmp-collector";
  return "unavailable";
}

/** No per-ONU optical polling is allowed in automatic monitoring. */
export function canRefreshEcomOptical(requestedManually: boolean, authorized: boolean): boolean {
  return requestedManually && authorized;
}
