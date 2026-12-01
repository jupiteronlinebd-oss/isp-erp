export type NavItem = { to: string; label: string; icon?: string; catalogIndex?:number; menuKey?:string; end?: boolean; children?: NavItem[] };

export const mikrotikDestinations = [
  {to:"/modules/mikrotik", label:"Router Agent Create / Manage"},
  {to:"/modules/mikrotik/telemetry/setup", label:"Router Telemetry Setup", anchor:"#mikrotik-agent-setup"},
  {to:"/modules/mikrotik/telemetry/live", label:"Live Telemetry & Ping", anchor:"#mikrotik-operations"},
  {to:"/network/packet-loss", label:"Packet Loss History"}
] as const;

export const mikrotikMenuItems=mikrotikDestinations.filter(link=>link.to!=="/modules/mikrotik/telemetry/setup");

export const supportMasterKey = "smart-noc.master";
export const supportWorkspacePath = "/support/noc";
export const supportMenuItems:NavItem[] = [
  {to:"/support/noc?view=assistant",label:"ERP Assistant",menuKey:"smart-noc.assistant"},
  {to:"/support/noc?view=reports",label:"Reports",menuKey:"smart-noc.reports"},
  {to:"/support/noc?view=customers",label:"Customer Lookup",menuKey:"smart-noc.customers"},
  {to:"/support/noc?view=diagnostics",label:"Connection Diagnostics",menuKey:"smart-noc.diagnostics"},
  {to:"/support/noc",label:"Live Chat & NOC",menuKey:"link.support-noc"},
  {to:"/support",label:"Support Tickets",menuKey:"nav0.6"},
  {to:"/modules/tasks",label:"Task Management",menuKey:"nav0.6.0"},
  {to:"/settings/network-connectors",label:"Settings & Controls",menuKey:"link.settings-network-connectors"}
];

export const navGroups: { title: string; items: NavItem[] }[] = [
  { title: "MAIN MENU", items: [
    { to: "/", label: "Dashboard", icon: "⌂", end: true },
    { to: "/customers", label: "Clients", icon: "♙", children: [
      { to: "/customers/requests", label: "New Request" },
      { to: "/customers/new", label: "Add New Client" },
      { to: "/customers", label: "Client List" },
      { to: "/customers/left", label: "Left Client" },
      { to: "/customers/scheduler", label: "Scheduler" },
      { to: "/customers/change-requests", label: "Change Request" },
      { to: "/modules/client-portal-manage", label: "Portal Manage" }
    ] },
    { to: "/billing/list", label: "Billing", icon: "৳", children: [
      { to: "/billing/list", label: "Billing List" },
      { to: "/billing/collections", label: "Daily Bill Collection" },
      { to: "/billing/payment-settlements", label: "Payment Settlements" },
    ] },
    { to: "/modules/hr-payroll", label: "HR & Payroll", icon: "♧", children: [
      { to: "/modules/hrm-my-attendance", label: "My Mobile Attendance" },
      { to: "/modules/hrm-my-payslips", label: "My Payslips" },
      { to: "/modules/hrm-payroll-payments", label: "Salary Payment Ledger" },
      { to: "/modules/hrm-final-settlements", label: "Final Settlement" },
      { to: "/modules/leave", label: "Leave Management" },
      { to: "/modules/hrm-attendance-report", label: "Attendance Report" },
      { to: "/modules/hrm-weekly-offs", label: "Weekly Off & Comp Off" },
      { to: "/modules/hrm-staff", label: "Staff Directory" },
      { to: "/modules/hrm-locations", label: "Attendance Locations" },
      { to: "/modules/hrm-attendance-devices", label: "Attendance Devices" },
      { to: "/modules/hrm-device-enrollment", label: "Biometric Device Enrollment" },

      { to: "/modules/events", label: "Events & Holidays" },
      { to: "/modules/affiliation", label: "Affiliation" }
    ] },
    { to: "/network", label: "Network", icon: "⌘", children: [
      { to: "/network/devices", catalogIndex:7, label: "Network & Device Management" },
      { to: "/network", catalogIndex:0, label: "Network Diagram" },
      { to: "/network/ip-management", catalogIndex:2, label: "IP Management" },
      { to: "/modules/mikrotik", catalogIndex:4, label: "MikroTik", children: mikrotikMenuItems },
      { to: "/modules/olts", catalogIndex:5, label: "OLT Management", children: [
        { to: "/network/nms", label: "Enterprise NMS & FTTH" },
        { to: "/network/olt-dashboard", label: "OLT Dashboard" },
        { to: "/network/olt-snmp-monitoring", label: "OLT Optical Monitoring" },
        { to: "/network/olt-router-discovery", label: "OLT Router Auto Discovery", children:[{to:"/network/router-topology",label:"Router Topology"}] },
        { to: "/modules/olts", label: "OLT Settings & Devices" },
        { to: "/network#olt-topology-details", label: "PON / Splitter / ONU Topology" },
        { to: "/modules/network", label: "Shared OLT / Switch Device Tools" },
        { to: "/network/olt-switch", catalogIndex:7, label: "OLT & Switch" }
      ] },
      { to: "/modules/switches", catalogIndex:6, label: "Switch Management", children: [
        { to: "/modules/switches", label: "Switch Inventory" },
        { to: "/modules/network", label: "Shared OLT / Switch Device Tools" }
      ] },
      { to: "/network/traffic-analytics", catalogIndex:1, label: "Network Traffic Analytics", children: [
        { to: "/network/traffic-graphs", label: "Traffic Graph" },
      ] },
      { to: "/network/online-clients", catalogIndex:3, label: "Clients & ONU" }
    ] },
    { to: "/branches", label: "Branch & POPs", icon: "▥", children: [
      {to:"/branches",label:"Branch"},
      {to:"/pop/package",label:"Branch Package"},
      {to:"/pop/tariff-config",label:"Package Tariff Matrix"},
      {to:"/pop/add",label:"Add Branch"},
      {to:"/pop/list",label:"Branch List"},
      {to:"/pop/funding",label:"Branch Funding"},
      {to:"/pop/payments",label:"Client PGW Payments"},
      {to:"/pop/settlement",label:"PGW Transaction Settlement"},
      {to:"/pop/notice",label:"Branch Notice"},
      {to:"/finance/reseller-wallets",label:"Prepaid/Postpaid Minus Balance"}
    ] },
    { to: supportWorkspacePath, label: "Smart NOC & Support", icon: "✉", menuKey:supportMasterKey, children:supportMenuItems },
    { to: "/modules/bandwidth-buy", label: "Bandwidth Management", icon: "⇅", children: [
      { to: "/modules/bandwidth-buy", label: "Bandwidth Buy" },
      { to: "/modules/bandwidth-sale", label: "Bandwidth Sale" }
    ] },
    { to: "/modules/inventory", label: "Inventory", icon: "▦", children: [
      { to: "/modules/inventory", label: "Inventory Overview" },
      { to: "/modules/purchase", label: "Purchase" },
      { to: "/modules/assets", label: "Assets" },
      { to: "/modules/sales-service", label: "Sales & Service" }
    ] },
    { to: "/modules/accounting", label: "Accounting", icon: "৳", children: [
      { to: "/modules/accounting", label: "Accounting Overview" },
      { to: "/modules/income", label: "Income" },
      { to: "/modules/expense", label: "Expense" },
      { to: "/modules/daily-account", label: "Daily Account" }
    ] },
    { to: "/modules/reports", label: "Report", icon: "▥" },
    { to: "/modules/settings", label: "Settings", icon: "⚙", children: [
      {to:"/settings",label:"General Settings"},
      {to:"/settings/customizer",label:"Menu Organizer"},
      {to:"/settings/invoice-brand",label:"Invoice settings"},
      {to:"/settings/billing-grace",label:"Default grace period"},
      {to:"/settings/software-subscription",label:"Software Subscription"},
      {to:"/settings/payments",label:"Payment Gateways"},
      {to:"/settings/automatic-activity",label:"Automatic Activity"},
      {to:"/modules/configuration",label:"Configuration",children:[
        {to:"/configuration/zone",label:"Zone"},
        {to:"/configuration/sub-zone",label:"Sub Zone"},
        {to:"/configuration/box",label:"Box"},
        {to:"/configuration/connection-type",label:"Connection Type"},
        {to:"/configuration/client-type",label:"Client Type"},
        {to:"/configuration/protocol-type",label:"Protocol Type"},
        {to:"/configuration/billing-status",label:"Billing Status"},
        {to:"/configuration/package",label:"Package"},
        {to:"/configuration/district",label:"District"},
        {to:"/configuration/upazila",label:"Upazila"}
      ]},
      {to:"/modules/vas",label:"VAS"},
      {to:"/modules/sms",label:"SMS Service"},
      {to:"/portal-notices",label:"Customer Portal Notices"},
      {to:"/staff-permissions",label:"Staff & Permissions"},
      {to:"/security-activity",label:"Security Activity"},
      {to:"/security-geofence",label:"Employee Geo Security"},
      {to:"/settings/list-layout/clients",label:"Client List Settings",catalogIndex:30},
      {to:"/settings/list-layout/billing",label:"Billing List Settings",catalogIndex:31},

    ] },


  ]},
];

