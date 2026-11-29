import type { UiBrand } from "./ui-types";

/**
 * Pure projection of existing authorized branding and verified network inventory.
 * No storage, collector, API, or customer identity matching is introduced here.
 * Callers must enforce tenant/branch/POP authorization before loading observations,
 * and reuse the existing verified customer/ONU identity guard.
 */
export type NetworkScope = Readonly<{ tenantId: string; branchId: string | null; popId: string | null }>;
export type NetworkBrandOverride = Readonly<{
  scope: NetworkScope;
  appName?: string;
  subtitle?: string;
  logoAsset?: string | null;
}>;
const sameScope = (a: NetworkScope, b: NetworkScope): boolean =>
  !!a.tenantId.trim() && a.tenantId === b.tenantId &&
  a.branchId === b.branchId && a.popId === b.popId;

export function resolveNetworkBrand(
  scope: NetworkScope,
  published: Readonly<{ scope: NetworkScope; branding: UiBrand }>,
  override?: NetworkBrandOverride,
  locale: "en" | "bn" = "en",
) {
  if (!sameScope(scope, published.scope)) throw new Error("Brand scope mismatch");
  if (override && !sameScope(scope, override.scope)) throw new Error("Brand override scope mismatch");
  const base = published.branding;
  const name = override?.appName?.trim() || base.companyName.trim();
  if (!name) throw new Error("Published tenant brand required");
  return {
    appName: name,
    subtitle: override?.subtitle?.trim() || base.tagline[locale],
    // Asset identifiers only; callers must resolve authorized tenant-owned assets.
    logoAsset: override?.logoAsset !== undefined ? override.logoAsset :
      base.logoMode === "uploaded" ? base.logoAsset : null,
    logoMode: override?.logoAsset !== undefined ?
      (override.logoAsset ? "uploaded" as const : "hidden" as const) : base.logoMode,
  };
}

export type FttxKind = "router" | "switch" | "olt" | "pon" | "primary_splitter" |
  "secondary_splitter" | "tj_box" | "onu" | "client";
export type FttxStatus = "online" | "offline" | "unknown";
export type FttxNode = Readonly<{
  id: string;
  scope: NetworkScope;
  kind: FttxKind;
  observedAt?: number;
  status?: FttxStatus;
  alarm?: "dying_gasp" | "los";
  totalPorts?: number;
  inventoryComplete?: boolean;
  poleId?: string;
  boxId?: string;
  fiberCoreColor?: string;
  gps?: Readonly<{ latitude: number; longitude: number }>;
  serial?: string;
  mac?: string;
  rxDbm?: number;
  distanceMeters?: number;
  pppoeUsername?: string;
  billingStatus?: string;
  packageName?: string;
  rxMbps?: number;
  txMbps?: number;
  // Signals are advisory, not proof of unauthorized use.
  sharingSignals?: readonly ("nat" | "ttl" | "traffic")[];
}>;
export type FttxLink = Readonly<{
  scope: NetworkScope;
  parentId: string;
  childId: string;
  evidence: "field_verified" | "collector_verified" | "customer_identity_verified" | "unverified";
  outputPort?: number;
}>;
const allowedParents: Record<FttxKind, readonly FttxKind[]> = {
  router: [], switch: ["router"], olt: ["router", "switch"], pon: ["olt"],
  primary_splitter: ["pon"], secondary_splitter: ["primary_splitter"],
  tj_box: ["primary_splitter", "secondary_splitter", "pon"],
  onu: ["pon", "primary_splitter", "secondary_splitter", "tj_box"], client: ["onu"],
};
const passive = (kind: FttxKind) =>
  kind === "primary_splitter" || kind === "secondary_splitter" || kind === "tj_box";
const fresh = (node: FttxNode, now: number): boolean =>
  Number.isFinite(now) && typeof node.observedAt === "number" &&
  Number.isFinite(node.observedAt) && node.observedAt <= now &&
  now - node.observedAt <= 5 * 60 * 1000;
export function observationStatus(node: FttxNode, now: number): FttxStatus {
  return fresh(node, now) ? node.status ?? "unknown" : "unknown";
}

export function mapVerifiedFttx(scope: NetworkScope, nodes: readonly FttxNode[], links: readonly FttxLink[]) {
  if (!scope.tenantId.trim() || nodes.some(n => !sameScope(scope, n.scope)) ||
      links.some(l => !sameScope(scope, l.scope))) throw new Error("Topology scope mismatch");
  const byId = new Map<string, FttxNode>();
  for (const node of nodes) {
    if (!node.id.trim() || byId.has(node.id)) throw new Error("Duplicate or empty topology ID");
    byId.set(node.id, node);
  }
  const candidates = new Map<string, FttxLink[]>();
  for (const link of links) {
    const parent = byId.get(link.parentId), child = byId.get(link.childId);
    if (!parent || !child || !allowedParents[child.kind].includes(parent.kind)) continue;
    if (link.evidence === "unverified") continue;
    if (child.kind === "client" && link.evidence !== "customer_identity_verified") continue;
    if (child.kind !== "client" && link.evidence === "customer_identity_verified") continue;
    if ((passive(parent.kind) || passive(child.kind)) && link.evidence !== "field_verified") continue;
    if (passive(parent.kind) && (!Number.isSafeInteger(link.outputPort) ||
      (link.outputPort ?? 0) < 1 || !Number.isSafeInteger(parent.totalPorts) ||
      (link.outputPort ?? 0) > (parent.totalPorts ?? 0))) continue;
    const list = candidates.get(child.id) ?? [];
    if (!list.some(l => l.parentId === link.parentId && l.outputPort === link.outputPort)) list.push(link);
    candidates.set(child.id, list);
  }
  const selected = [...candidates.values()].filter(list => list.length === 1).map(list => list[0]);
  const occupied = new Map<string, Set<number>>();
  const conflictPorts = new Map<string, Set<number>>();
  for (const link of selected) {
    if (link.outputPort === undefined || !passive(byId.get(link.parentId)!.kind)) continue;
    const used = occupied.get(link.parentId) ?? new Set<number>();
    if (used.has(link.outputPort)) {
      const conflicts = conflictPorts.get(link.parentId) ?? new Set<number>();
      conflicts.add(link.outputPort); conflictPorts.set(link.parentId, conflicts);
    }
    used.add(link.outputPort); occupied.set(link.parentId, used);
  }
  const verifiedLinks = selected.filter(l => l.outputPort === undefined ||
    !conflictPorts.get(l.parentId)?.has(l.outputPort));
  const parents = new Map(verifiedLinks.map(l => [l.childId, l.parentId]));
  const inventory = nodes.filter(n => passive(n.kind)).map(n => {
    const total = Number.isSafeInteger(n.totalPorts) && (n.totalPorts ?? 0) > 0 ? n.totalPorts! : null;
    const used = new Set(verifiedLinks.filter(l => l.parentId === n.id).map(l => l.outputPort)).size;
    const complete = n.inventoryComplete === true && !conflictPorts.has(n.id) &&
      !links.some(l => l.parentId === n.id && !verifiedLinks.includes(l));
    return { nodeId: n.id, totalPorts: total, verifiedUsedPorts: used,
      freePorts: complete && total !== null ? total - used : null };
  });
  return { nodes: nodes.map(n => ({ ...n, parentId: parents.get(n.id) ?? null,
    mapping: parents.has(n.id) ? "verified" as const :
      allowedParents[n.kind].length ? "unknown" as const : "root" as const })),
    links: verifiedLinks, inventory };
}

export type FaultKind = "possible_power_off" | "possible_fiber_fault" |
  "possible_splitter_common_fiber_fault" | "possible_pon_feeder_fault" | "suspected_line_sharing";
export type FaultFinding = Readonly<{ nodeId: string; kind: FaultKind; advisory: true }>;
export function diagnoseFttx(scope: NetworkScope, nodes: readonly FttxNode[],
  links: readonly FttxLink[], now: number): FaultFinding[] {
  const graph = mapVerifiedFttx(scope, nodes, links);
  const findings: FaultFinding[] = [];
  const add = (nodeId: string, kind: FaultKind) => findings.push({ nodeId, kind, advisory: true });
  for (const n of graph.nodes) {
    if (!fresh(n, now)) continue;
    if (n.kind === "onu" && observationStatus(n, now) === "offline") {
      if (n.alarm === "dying_gasp") add(n.id, "possible_power_off");
      if (n.alarm === "los") add(n.id, "possible_fiber_fault");
    }
    if ((n.kind === "client" || n.kind === "onu") && n.sharingSignals?.length)
      add(n.id, "suspected_line_sharing");
  }
  for (const root of graph.nodes.filter(n => passive(n.kind) || n.kind === "pon")) {
    // Only a complete, verified subtree can support an all-ONUs-down finding.
    if (!root.inventoryComplete) continue;
    const queue = [root.id], visited = new Set<string>();
    const descendants: FttxNode[] = [];
    let complete = true;
    while (queue.length) {
      const id = queue.pop()!;
      if (visited.has(id)) { complete = false; break; }
      visited.add(id);
      const current = graph.nodes.find(n => n.id === id)!;
      if ((passive(current.kind) || current.kind === "pon") && !current.inventoryComplete) complete = false;
      if (current.kind === "onu") { descendants.push(current); continue; }
      if (links.some(l => l.parentId === id && !graph.links.includes(l))) complete = false;
      for (const link of graph.links) if (link.parentId === id) queue.push(link.childId);
    }
    if (complete && descendants.length > 1 &&
      descendants.every(n => observationStatus(n, now) === "offline" && n.alarm !== "dying_gasp")) {
      add(root.id, root.kind === "pon" ? "possible_pon_feeder_fault" : "possible_splitter_common_fiber_fault");
    }
  }
  return findings;
}
