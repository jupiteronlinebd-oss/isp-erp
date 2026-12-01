import type { UiNavItem } from "./ui-types";

// Menu identities only. Bookmarks still reach the original HTTP routes, queries and fragments.
export function canonicalRoute(route: string): string {
  switch (route) {
    case "network-packet-loss-targets": return "network-packet-loss";
    case "modules-network": return "network-olt-router-discovery";
    case "modules-network-router-topology":
    case "network-olt-router-discovery-router-topology": return "network-router-topology";
    case "modules-mikrotik-telemetry-setup-mikrotik-agent-setup": return "modules-mikrotik-telemetry-setup";
    case "modules-mikrotik-telemetry-live-mikrotik-operations": return "modules-mikrotik-telemetry-live";
    case "sms-management": return "sms-management";
    default: return route;
  }
}

export type MenuAliases = Record<string, string[]>;

export function isRetiredSidebarRoute(route:string|null){
  const key=route&&canonicalRoute(route);
  return key==="network-devices"||key==="modules-mikrotik-telemetry-live"||key==="modules-mikrotik-telemetry-setup";
}

export function menuNodes(items: UiNavItem[]): UiNavItem[] {
  return items.flatMap((item) => [item, ...menuNodes(item.children)]);
}

// The first occurrence owns the destination and its configured position.
// When duplicate folders contain different children, retain both sets.
export function canonicalMenu(items: UiNavItem[]): UiNavItem[] {
  const byKey = new Map<string, UiNavItem>();
  const byRoute = new Map<string, UiNavItem>();
  const roots: UiNavItem[] = [];
  const hiddenOccurrences = new Set<UiNavItem>();
  function visit(
    nodes: UiNavItem[],
    parent: UiNavItem | undefined,
    inherited: boolean,
  ) {
    for (const entry of nodes) {
      const source=entry.routeKey?{...entry,routeKey:canonicalRoute(entry.routeKey)}:entry;
      let node =
        byKey.get(source.key) ||
        (source.routeKey ? byRoute.get(source.routeKey) : undefined);
      const visible = inherited && source.visible === true;
      if (!node) {
        node = { ...source, children: [] };
        (parent ? parent.children : roots).push(node);
      } else if (!visible || hiddenOccurrences.has(node)) {
        node.visible = false;
      }
      if (!visible) hiddenOccurrences.add(node);
      byKey.set(source.key, node);
      if (source.routeKey) byRoute.set(source.routeKey, node);
      visit(source.children, node, visible);
    }
  }
  visit(items, undefined, true);
  return roots;
}

// Retired keys can still carry an administrator's role or central policy.
export function menuAliases(
  items: UiNavItem[],
  previous: MenuAliases = {},
): MenuAliases {
  const aliases = new Map<string,Set<string>>();
  for(const [route,keys] of Object.entries(previous)){
    const key=canonicalRoute(route);aliases.set(key,new Set([...(aliases.get(key)??[]),...keys]));
  }
  for (const n of menuNodes(items)) {
    if (!n.routeKey) continue;
    const route=canonicalRoute(n.routeKey);
    const keys = aliases.get(route) || new Set<string>();
    keys.add(n.key);
    aliases.set(route, keys);
  }
  return Object.fromEntries(
    [...aliases].map(([route, keys]) => [route, [...keys]]),
  );
}
