import type { UiNavItem } from "./ui-types";

/** A disabled parent hides its whole subtree, even if a child is marked visible. */
export function visiblePublishedRouteKeys(items: readonly UiNavItem[]): ReadonlySet<string> {
  const visible = new Set<string>();
  const visit = (nodes: readonly UiNavItem[]) => {
    for (const item of nodes) {
      if (item.visible !== true) continue;
      if (item.routeKey) visible.add(item.routeKey);
      visit(item.children);
    }
  };
  visit(items);
  return visible;
}
