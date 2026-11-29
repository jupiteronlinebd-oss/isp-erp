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

export function SettingsWorkspaceNav({ visible, paymentView = false }: { visible: SettingsTabVisibility; paymentView?: boolean }) {
  const { pathname, search } = useLocation();
  const currentTab = new URLSearchParams(search).get("tab");
  const rolesLabel = useIspRolesLabel();
  const shown = tabs.filter(tab => visible[tab.key]);
  if (!shown.length) return null;
  return <nav aria-label="Settings sections" className="settings-workspace-tabs">
    {shown.map(tab => {
      const destination = paymentView && tab.key === "roles" ? "/settings/payments?tab=permissions" : tab.to;
      const [targetPath, query] = destination.split("?");
      const selected = targetPath === pathname &&
        (pathname !== "/settings/payments" || currentTab === new URLSearchParams(query).get("tab"));
      return <Link key={tab.key} to={destination} data-menu-key={`settings-${tab.key}`}
        aria-current={selected ? "page" : undefined}>{tab.key === "roles" ? rolesLabel : tab.label}</Link>;
    })}
  </nav>;
}
