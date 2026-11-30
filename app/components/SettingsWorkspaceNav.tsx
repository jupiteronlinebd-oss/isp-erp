import type { loader as rootLoader } from "../root";
import { Link, useLocation, useRouteLoaderData } from "react-router";

export type SettingsTabVisibility = { payments?: boolean; mfs?: boolean; roles?: boolean; settlements?: boolean };
const tabs = [
  { key: "payments", label: "Payment Gateways", to: "/settings/payments" },
  { key: "mfs", label: "MFS SMS", to: "/settings/payments?tab=mfs" },
  { key: "roles", label: "My ISP & Roles", to: "/staff-permissions" },
  { key: "settlements", label: "View Payment Settlements", to: "/billing/payment-settlements" },
] as const;

export function useIspRolesLabel() {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const name = root?.brand?.companyName?.trim();
  return name ? `${name} & Roles` : "My ISP & Roles";
}

export function useSettingsMenu() {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const hidden = root && "hiddenMenuPaths" in root ? root.hiddenMenuPaths : undefined;
  const tokens = root && "menuTokens" in root ? root.menuTokens : undefined;
  return {
    visible: (to:string) => !hidden?.includes(to) && !hidden?.includes(to.split(/[?#]/)[0]),
    token: (to:string) => tokens?.[to] ?? tokens?.[to.split(/[?#]/)[0]]
  };
}

export function SettingsWorkspaceNav({ visible, paymentView = false }: { visible: SettingsTabVisibility; paymentView?: boolean }) {
  const { pathname, search } = useLocation();
  const currentTab = new URLSearchParams(search).get("tab");
  const rolesLabel = useIspRolesLabel();
  const menu = useSettingsMenu();
  const shown = tabs.filter(tab => visible[tab.key] && menu.visible(tab.to));
  if (!shown.length) return null;
  return <nav aria-label="Settings sections" className="settings-workspace-tabs">
    {shown.map(tab => {
      const destination = paymentView && tab.key === "roles" ? "/settings/payments?tab=permissions" : tab.to;
      const [targetPath, query] = destination.split("?");
      const selected = targetPath === pathname &&
        (pathname !== "/settings/payments" || currentTab === new URLSearchParams(query).get("tab"));
      return <Link key={tab.key} to={destination} data-menu-key={menu.token(tab.to)?.key ?? `settings-${tab.key}`}
        aria-current={selected ? "page" : undefined}><span aria-hidden="true">{menu.token(tab.to)?.icon}</span>{tab.key === "roles" ? rolesLabel : tab.label}</Link>;
    })}
  </nav>;
}
