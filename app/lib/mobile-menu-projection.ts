import type { UiNavItem } from "./ui-types";

// These are the only native destinations implemented by the existing app.
// Published ERP routes never become arbitrary mobile routes or web links.
export const mobileMenuKeys = [
  "customers", "billing", "collection", "support", "network", "hrm",
  "branches", "reports", "btrc", "olt", "accounting", "paymentSettings"
] as const;
export type MobileMenuKey = (typeof mobileMenuKeys)[number];
export type MobileMenuItem = { key: MobileMenuKey; label: { en: string; bn: string } };

// These are routeKey(path) values from the existing ERP UI catalog.
const nativeRouteKeys: Record<string, MobileMenuKey> = {
  "customers": "customers",
  "billing-list": "billing",
  "billing-collections": "collection",
  "support": "support",
  "network": "network",
  "network-nms": "network",
  "modules-hr-payroll": "hrm",
  "modules-hrm-my-attendance": "hrm",
  "branches": "branches",
  "pop-list": "branches",
  "modules-reports": "reports",
  "reports-btrc-dis": "btrc",
  "modules-olts": "olt",
  "network-accounting": "accounting",
  "settings-payments": "paymentSettings"
};

/** An absent/empty published navigation means the legacy native menu remains.
 * For a published custom navigation, visibility/ordering is authoritative.
 * Hidden parents suppress children; capability grants and server permissions
 * are additional filters. Never infer any native action from a user label.
 */
export function projectVisibleMobileMenu(
  items: readonly UiNavItem[],
  canReadMenu: (uiKey: string) => boolean,
  canReadModule: (mobileKey: MobileMenuKey) => boolean
): MobileMenuItem[] {
  const output: MobileMenuItem[] = [];
  const seen = new Set<MobileMenuKey>();
  function walk(nodes: readonly UiNavItem[], depth = 0) {
    if (depth > 6) return;
    for (const node of nodes) {
      if (!node.visible || !canReadMenu(node.key)) continue;
      const key = node.routeKey ? nativeRouteKeys[node.routeKey] : undefined;
      if (key && !seen.has(key) && canReadModule(key)) {
        seen.add(key);
        output.push({key, label: {en: node.label.en, bn: node.label.bn}});
      }
      walk(node.children, depth + 1);
    }
  }
  walk(items);
  return output;
}
