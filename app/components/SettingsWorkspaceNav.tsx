import { Link } from "react-router";

export type SettingsTabVisibility = { payments?: boolean; mfs?: boolean; roles?: boolean; settlements?: boolean };
const tabs = [
  { key: "payments", label: "Payment Gateways", to: "/settings/payments" },
  { key: "mfs", label: "MFS SMS", to: "/settings/payments?tab=mfs" },
  { key: "roles", label: "My ISP & Roles", to: "/staff-permissions" },
  { key: "settlements", label: "View Payment Settlements", to: "/billing/payment-settlements" },
] as const;

export function SettingsWorkspaceNav({ visible }: { visible: SettingsTabVisibility }) {
  const shown = tabs.filter(tab => visible[tab.key]);
  if (!shown.length) return null;
  return <nav aria-label="Settings sections" className="settings-workspace-tabs">
    {shown.map(tab => <Link key={tab.key} to={tab.to}>{tab.label}</Link>)}
  </nav>;
}
