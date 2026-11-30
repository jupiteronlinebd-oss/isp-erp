# ERP menu and destination inventory

The names below are the English catalog labels. Published translations, tenant settings, role permissions and Branch/POP scope determine what a user sees. The same destination can also be presented as a contextual action on a record.

## Sidebar

A group with children expands in the sidebar. Its catalog path identifies the group home. The leaf opens the page. Published menus can give a group a separate landing link.

- Dashboard · `/`
- Clients · `/customers`
  - New Request · `/customers/requests`
  - Add New Client · `/customers/new`
  - Client List · `/customers`
  - Left Client · `/customers/left`
  - Scheduler · `/customers/scheduler`
  - Change Request · `/customers/change-requests`
  - Portal Manage · `/modules/client-portal-manage`
- Billing · `/billing/list`
  - Billing List · `/billing/list`
  - Daily Bill Collection · `/billing/collections`
  - Payment Settlements · `/billing/payment-settlements`
- HR & Payroll · `/modules/hr-payroll`
  - My Mobile Attendance · `/modules/hrm-my-attendance`
  - My Payslips · `/modules/hrm-my-payslips`
  - Salary Payment Ledger · `/modules/hrm-payroll-payments`
  - Final Settlement · `/modules/hrm-final-settlements`
  - Leave Management · `/modules/leave`
  - Attendance Report · `/modules/hrm-attendance-report`
  - Weekly Off & Comp Off · `/modules/hrm-weekly-offs`
  - Staff Directory · `/modules/hrm-staff`
  - Attendance Locations · `/modules/hrm-locations`
  - Attendance Devices · `/modules/hrm-attendance-devices`
  - Biometric Device Enrollment · `/modules/hrm-device-enrollment`
  - Events & Holidays · `/modules/events`
  - Affiliation · `/modules/affiliation`
- Network (see the vertical sections below)
- Branch & POPs · `/branches`
  - Branch · `/branches`
  - Branch Package · `/pop/package`
  - Package Tariff Matrix · `/pop/tariff-config`
  - Add Branch · `/pop/add`
  - Branch List · `/pop/list`
  - Branch Funding · `/pop/funding`
  - Client PGW Payments · `/pop/payments`
  - PGW Transaction Settlement · `/pop/settlement`
  - Branch Notice · `/pop/notice`
  - Prepaid/Postpaid Minus Balance · `/finance/reseller-wallets`
- Support & Ticketing · `/support`
  - Task Management · `/modules/tasks`
- Bandwidth Management · `/modules/bandwidth-buy`
  - Bandwidth Buy · `/modules/bandwidth-buy`
  - Bandwidth Sale · `/modules/bandwidth-sale`
- Inventory · `/modules/inventory`
  - Inventory Overview · `/modules/inventory`
  - Purchase · `/modules/purchase`
  - Assets · `/modules/assets`
  - Sales & Service · `/modules/sales-service`
- Accounting · `/modules/accounting`
  - Accounting Overview · `/modules/accounting`
  - Income · `/modules/income`
  - Expense · `/modules/expense`
  - Daily Account · `/modules/daily-account`
- Report
  - Report Overview (`/modules/reports`)
  - BTRC
    - BTRC Detailed Client Report (`/reports/btrc-client-detail`)
    - BTRC Monthly DIS Upstream Report (`/reports/btrc-upstream`)
    - BTRC Log (`/network/accounting`)
    - Cloud IP Log Report (`/reports/btrc-ip-log`)
    - BTRC Traffic Graph (`/reports/btrc-traffic-graph`)
    - BTRC Settings (`/btrc/settings`)
- Settings · `/modules/settings`
  - General Settings · `/settings`
  - Menu Organizer · `/settings/customizer`
  - Invoice settings · `/settings/invoice-brand`
  - Default grace period · `/settings/billing-grace`
  - Software Subscription · `/settings/software-subscription`
  - Payment Gateways · `/settings/payments`
  - Automatic Activity · `/settings/automatic-activity`
  - Configuration · `/modules/configuration`
    - Zone · `/configuration/zone`
    - Sub Zone · `/configuration/sub-zone`
    - Box · `/configuration/box`
    - Connection Type · `/configuration/connection-type`
    - Client Type · `/configuration/client-type`
    - Protocol Type · `/configuration/protocol-type`
    - Billing Status · `/configuration/billing-status`
    - Package · `/configuration/package`
    - District · `/configuration/district`
    - Upazila · `/configuration/upazila`
  - VAS · `/modules/vas`
  - SMS Service · `/modules/sms`
  - Customer Portal Notices · `/portal-notices`
  - Staff & Permissions · `/staff-permissions`
  - Security Activity · `/security-activity`
  - Employee Geo Security · `/security-geofence`
  - Client List Settings · `/settings/list-layout/clients`
  - Billing List Settings · `/settings/list-layout/billing`

## Router and collector sidebar

The Network group uses the following vertical sections. Published menus keep their configured labels and positions.

- **MikroTik Servers**
  - MikroTik · `/modules/mikrotik`
- **OLT & Switch**
  - Network & Device Management · `/network/devices`
  - OLT & Switch Management · `/network/olt-switch`
  - OLT Router Auto Discovery · `/network/olt-router-discovery`
  - OLT Dashboard · `/network/olt-dashboard`
  - OLT Optical Monitoring · `/network/olt-snmp-monitoring`
  - OLT Settings & Devices · `/modules/olts`
  - Switch Inventory · `/modules/switches`
- **Network Topology**
  - Router Topology · `/network/router-topology`
  - Network Diagram · `/network`
  - PON / Splitter / ONU Topology · `/network#olt-topology-details`
  - Enterprise NMS & FTTH · `/network/nms`
- **Clients & ONU**
  - Clients & ONU · `/network/online-clients`
- **Traffic & Ping**
  - Network Traffic Analytics · `/network/traffic-analytics`
  - Traffic Graph · `/network/traffic-graphs`
  - Packet Loss History · `/network/packet-loss`
  - Ping Targets · `/network/packet-loss/targets`
- **IP Management**
  - IP Management · `/network/ip-management`
- **Collector** (platform Super Admin)
  - Ubuntu Collector · `/network/collector/ubuntu`
  - Vendor MIB & device profiles · `/network/collector`

Other sidebar controls include Smart NOC & Live Chat, Backup & Recovery, Open Mobile App, Download Android APK, Logout and a configurable Appearance shortcut.

## Top header and account

| Control | Action or destination |
|---|---|
| Open/close menu | Toggles the desktop sidebar or mobile drawer |
| ERP search / Ctrl+K | Focuses global search. Enter opens `/search` |
| Display & language | Light/dark appearance, English/Bangla and configured display shortcuts |
| Ticket inbox | `/support` and its count when the route is available |
| Unpaid invoices | `/billing/list?payment_status=due` |
| Account | `/my-profile` and sign out |
| Mobile app | `/mobile-app/` and the published Android download |

## Master Settings

| Section | Destination |
|---|---|
| General & Tenant Setup | `/modules/settings` |
| Payment Gateways | `/settings/payments` |
| MFS SMS | `/settings/payments?tab=mfs` |
| My ISP & Roles | `/staff-permissions` |
| Payment Settlements | `/billing/payment-settlements` |
| Appearance & Display | `/settings/customizer` |
| Billing & Documents | `/settings/invoice-brand` |
| Storage & Compliance | `/storage-governance` |

Client List Settings and Billing List Settings open the respective column and action editors. Other authorized controls on the page include export policy, enterprise features, journal, shifts, field dispatch, wallets, upstream failover, mobile presentation and network connectors.

## Page links, subnavigation and configured navigation entries

This index groups literal internal destinations by the component or route that declares them. Labels assembled at runtime are represented by their destination. Line numbers refer to the audited source. The final section lists parameterized link templates.

### `app/components/CustomerOnboardingExtras.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Admin: manage JupiterBD terms · শর্ত পরিচালনা | `/settings/customer-service-terms` | 278 |

### `app/components/MikrotikPppoeAgentSetup.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/modules/mikrotik/telemetry/setup#mikrotik-agent-setup` | 188 |

### `app/components/NetworkManagementNav.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| MikroTik | `/modules/mikrotik` | 8 |
| Network & Device Management | `/network/devices` | 11 |
| OLT & Switch Management | `/network/olt-switch` | 12 |
| OLT Router Auto Discovery | `/network/olt-router-discovery` | 13 |
| OLT Dashboard | `/network/olt-dashboard` | 14 |
| OLT Optical Monitoring | `/network/olt-snmp-monitoring` | 15 |
| OLT Settings & Devices | `/modules/olts` | 16 |
| Switch Inventory | `/modules/switches` | 17 |
| Router Topology | `/network/router-topology` | 20 |
| Network Diagram | `/network` | 21 |
| PON / Splitter / ONU Topology | `/network#olt-topology-details` | 22 |
| Enterprise NMS & FTTH | `/network/nms` | 23 |
| Clients & ONU | `/network/online-clients` | 26 |
| Network Traffic Analytics | `/network/traffic-analytics` | 29 |
| Traffic Graph | `/network/traffic-graphs` | 30 |
| Packet Loss History | `/network/packet-loss` | 31 |
| Ping Targets | `/network/packet-loss/targets` | 32 |
| IP Management | `/network/ip-management` | 35 |

### `app/components/NetworkWorkspace.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/network/ip-management` | 303 |
| href | `/modules/network` | 304 |
| href | `/modules/mikrotik#https-router-setup` | 312 |

### `app/components/PortalSignIn.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/forgot-password` | 57 |

### `app/components/PublicAuthFrame.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/client/register` | 25 |

### `app/components/RouterTopologyPanel.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ↗ | `/network/nms` | 87 |

### `app/components/SettingsWorkspaceNav.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Payment Gateways | `/settings/payments` | 6 |
| MFS SMS | `/settings/payments?tab=mfs` | 7 |
| My ISP & Roles | `/staff-permissions` | 8 |
| View Payment Settlements | `/billing/payment-settlements` | 9 |

### `app/components/StaffAccountMenu.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/my-profile` | 34 |

### `app/components/StaffAttendancePunch.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/modules/hrm-attendance-history` | 171 |
| href | `/modules/leave` | 172 |

### `app/components/SupportLauncher.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/client/jos-ai` | 12 |

### `app/components/UiRoles.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/staff-permissions` | 9 |

### `app/lib/dashboard-layout.ts`

| Label or control | Destination | Line |
|---|---|---:|
| Routers Online | `/modules/mikrotik` | 7 |
| New Client | `/customers/new` | 8 |
| Quick Receive | `/billing/collections` | 9 |
| Open Ticket | `/support` | 10 |
| Billing List | `/billing/list` | 11 |
| Customers | `/customers` | 12 |
| Online Clients | `/network/online-clients` | 13 |
| OLT Dashboard | `/network/olt-dashboard` | 14 |
| Inventory | `/modules/inventory` | 15 |
| Reports | `/modules/reports` | 16 |

### `app/lib/ui-navigation.ts`

| Label or control | Destination | Line |
|---|---|---:|
| Router Agent Create / Manage | `/modules/mikrotik` | 4 |
| Router Telemetry Setup | `/modules/mikrotik/telemetry/setup` | 5 |
| Live Telemetry & Ping | `/modules/mikrotik/telemetry/live` | 6 |
| Packet Loss History | `/network/packet-loss` | 7 |
| Dashboard | `/` | 14 |
| Clients | `/customers` | 15 |
| New Request | `/customers/requests` | 16 |
| Add New Client | `/customers/new` | 17 |
| Client List | `/customers` | 18 |
| Left Client | `/customers/left` | 19 |
| Scheduler | `/customers/scheduler` | 20 |
| Change Request | `/customers/change-requests` | 21 |
| Portal Manage | `/modules/client-portal-manage` | 22 |
| Billing | `/billing/list` | 24 |
| Billing List | `/billing/list` | 25 |
| Daily Bill Collection | `/billing/collections` | 26 |
| Payment Settlements | `/billing/payment-settlements` | 27 |
| HR & Payroll | `/modules/hr-payroll` | 29 |
| My Mobile Attendance | `/modules/hrm-my-attendance` | 30 |
| My Payslips | `/modules/hrm-my-payslips` | 31 |
| Salary Payment Ledger | `/modules/hrm-payroll-payments` | 32 |
| Final Settlement | `/modules/hrm-final-settlements` | 33 |
| Leave Management | `/modules/leave` | 34 |
| Attendance Report | `/modules/hrm-attendance-report` | 35 |
| Weekly Off & Comp Off | `/modules/hrm-weekly-offs` | 36 |
| Staff Directory | `/modules/hrm-staff` | 37 |
| Attendance Locations | `/modules/hrm-locations` | 38 |
| Attendance Devices | `/modules/hrm-attendance-devices` | 39 |
| Biometric Device Enrollment | `/modules/hrm-device-enrollment` | 40 |
| Events & Holidays | `/modules/events` | 42 |
| Affiliation | `/modules/affiliation` | 43 |
| Network | `/network` | 45 |
| Network & Device Management | `/network/devices` | 46 |
| Network Diagram | `/network` | 47 |
| IP Management | `/network/ip-management` | 48 |
| MikroTik | `/modules/mikrotik` | 49 |
| OLT Management | `/modules/olts` | 50 |
| Enterprise NMS & FTTH | `/network/nms` | 51 |
| OLT Dashboard | `/network/olt-dashboard` | 52 |
| OLT Optical Monitoring | `/network/olt-snmp-monitoring` | 53 |
| OLT Router Auto Discovery | `/network/olt-router-discovery` | 54 |
| Router Topology | `/network/router-topology` | 54 |
| OLT Settings & Devices | `/modules/olts` | 55 |
| PON / Splitter / ONU Topology | `/network#olt-topology-details` | 56 |
| Shared OLT / Switch Device Tools | `/modules/network` | 57 |
| OLT & Switch | `/network/olt-switch` | 58 |
| Switch Management | `/modules/switches` | 60 |
| Switch Inventory | `/modules/switches` | 61 |
| Shared OLT / Switch Device Tools | `/modules/network` | 62 |
| Network Traffic Analytics | `/network/traffic-analytics` | 64 |
| Traffic Graph | `/network/traffic-graphs` | 65 |
| Clients & ONU | `/network/online-clients` | 67 |
| Branch & POPs | `/branches` | 69 |
| Branch | `/branches` | 70 |
| Branch Package | `/pop/package` | 71 |
| Package Tariff Matrix | `/pop/tariff-config` | 72 |
| Add Branch | `/pop/add` | 73 |
| Branch List | `/pop/list` | 74 |
| Branch Funding | `/pop/funding` | 75 |
| Client PGW Payments | `/pop/payments` | 76 |
| PGW Transaction Settlement | `/pop/settlement` | 77 |
| Branch Notice | `/pop/notice` | 78 |
| Prepaid/Postpaid Minus Balance | `/finance/reseller-wallets` | 79 |
| Support & Ticketing | `/support` | 81 |
| Task Management | `/modules/tasks` | 82 |
| Bandwidth Management | `/modules/bandwidth-buy` | 84 |
| Bandwidth Buy | `/modules/bandwidth-buy` | 85 |
| Bandwidth Sale | `/modules/bandwidth-sale` | 86 |
| Inventory | `/modules/inventory` | 88 |
| Inventory Overview | `/modules/inventory` | 89 |
| Purchase | `/modules/purchase` | 90 |
| Assets | `/modules/assets` | 91 |
| Sales & Service | `/modules/sales-service` | 92 |
| Accounting | `/modules/accounting` | 94 |
| Accounting Overview | `/modules/accounting` | 95 |
| Income | `/modules/income` | 96 |
| Expense | `/modules/expense` | 97 |
| Daily Account | `/modules/daily-account` | 98 |
| Report | `/modules/reports` | 100 |
| Settings | `/modules/settings` | 101 |
| General Settings | `/settings` | 102 |
| Menu Organizer | `/settings/customizer` | 103 |
| Invoice settings | `/settings/invoice-brand` | 104 |
| Default grace period | `/settings/billing-grace` | 105 |
| Software Subscription | `/settings/software-subscription` | 106 |
| Payment Gateways | `/settings/payments` | 107 |
| Automatic Activity | `/settings/automatic-activity` | 108 |
| Configuration | `/modules/configuration` | 109 |
| Zone | `/configuration/zone` | 110 |
| Sub Zone | `/configuration/sub-zone` | 111 |
| Box | `/configuration/box` | 112 |
| Connection Type | `/configuration/connection-type` | 113 |
| Client Type | `/configuration/client-type` | 114 |
| Protocol Type | `/configuration/protocol-type` | 115 |
| Billing Status | `/configuration/billing-status` | 116 |
| Package | `/configuration/package` | 117 |
| District | `/configuration/district` | 118 |
| Upazila | `/configuration/upazila` | 119 |
| VAS | `/modules/vas` | 121 |
| SMS Service | `/modules/sms` | 122 |
| Customer Portal Notices | `/portal-notices` | 123 |
| Staff & Permissions | `/staff-permissions` | 124 |
| Security Activity | `/security-activity` | 125 |
| Employee Geo Security | `/security-geofence` | 126 |
| Client List Settings | `/settings/list-layout/clients` | 127 |
| Billing List Settings | `/settings/list-layout/billing` | 128 |

### `app/root.tsx`

| Label or control | Destination | Line |
|---|---|---:|
|  | `/` | 393 |
| Smart NOC &amp; Live Chat | `/support/noc` | 398 |
| to | `/modules/reports` | 409 |
| to | `/reports/btrc-client-detail` | 414 |
| to | `/reports/btrc-upstream` | 414 |
| to | `/network/accounting` | 415 |
| to | `/reports/btrc-ip-log` | 415 |
| to | `/reports/btrc-traffic-graph` | 416 |
| to | `/btrc/settings` | 417 |
|  | `/` | 495 |
| to | `/network/collector/ubuntu` | 509 |
| to | `/network/collector` | 510 |
| to | `/backup-settings` | 515 |
| Open Mobile App | `/mobile-app/` | 519 |
| Download Android APK | `/mobile-app/android.apk` | 520 |
| href | `/` | 531 |
| to | `/support` | 549 |
| to | `/billing/list?payment_status=due` | 549 |
| → | `/login` | 551 |
| Sign in → | `/login` | 588 |
| Return to Dashboard | `/` | 590 |

### `app/routes/$.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Return to Dashboard | `/` | 8 |
| Return to Dashboard | `/` | 12 |

### `app/routes/_index.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/modules/hrm-my-attendance` | 1022 |
| to | `/customers?status=active` | 1028 |
| to | `/billing/collections` | 1029 |
|  | `/billing/collections` | 1030 |
| to | `/billing/list?payment_status=due` | 1036 |
| to | `/billing/daily-operations` | 1046 |
|  | `/network/olt-dashboard` | 1047 |
| to | `/support` | 1050 |
|  | `/pop/funding` | 1051 |
| to | `/modules/expense` | 1053 |
| to | `/modules/sms` | 1054 |
| → | `/billing/collections` | 1058 |
| → | `/network/packet-loss` | 1075 |
|  | `/network/olt-dashboard` | 1089 |
| to | `/payments/approvals` | 1096 |
| to | `/billing/payment-matching` | 1096 |
| to | `/customers/requests` | 1097 |
| to | `/customers/change-requests` | 1097 |
| to | `/modules/hrm-attendance-history` | 1098 |
| to | `/modules/inventory` | 1099 |
| to | `/modules/switches` | 1100 |
| to | `/network/olt-dashboard` | 1100 |
| to | `/billing/collections` | 1104 |
| to | `/support` | 1105 |
| to | `/settings/customizer?tab=menu` | 1117 |
| to | `/` | 1179 |
| to | `/customers` | 1180 |
| to | `/billing` | 1181 |
| to | `/network` | 1182 |
| to | `/modules/reports` | 1183 |
| to | `/modules/settings` | 1184 |

### `app/routes/automatic-activity.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/billing/daily-operations` | 81 |

### `app/routes/backup-settings.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Disaster recovery | `/settings/disaster-recovery` | 39 |
| to | `/storage-governance` | 39 |

### `app/routes/billing-daily-operations.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/billing` | 113 |
| to | `/billing/daily-operations` | 137 |

### `app/routes/billing-invoices-print.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/settings/invoice-brand` | 51 |

### `app/routes/billing-list.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/settings/list-layout/billing` | 395 |
| to | `/settings/list-layout/billing?tab=row-actions` | 395 |
| to | `/billing/list` | 505 |

### `app/routes/billing-payment-receipt.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ← | `/billing/collections` | 74 |

### `app/routes/billing-run.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/billing` | 123 |
| Automatic disconnection | `/settings/automatic-activity` | 160 |
| Promise-to-pay settings | `/settings/expired-access` | 160 |

### `app/routes/billing.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/billing/collections` | 93 |
| href | `/billing/payment-settlements` | 93 |
| href | `/billing/daily-operations` | 93 |

### `app/routes/btrc-client-detail.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/reports/btrc-client-detail` | 63 |

### `app/routes/btrc-log-control.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| BTRC Accounting | `/btrc/settings` | 37 |
| to | `/downloads/log-agent` | 40 |

### `app/routes/btrc-settings.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/btrc/log-control` | 28 |

### `app/routes/client-jos-ai.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/client` | 70 |
| to | `/client/jos-ai` | 70 |

### `app/routes/client-portal-manage.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/modules/client-portal-manage` | 41 |

### `app/routes/client-portal.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/mobile-app/android.apk` | 147 |
| href | `/client/usage` | 195 |

### `app/routes/client-register.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/login` | 51 |

### `app/routes/client-usage-graph.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ← | `/client` | 73 |

### `app/routes/cloud-ip-log-report.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/network/accounting` | 28 |
| to | `/reports/btrc-ip-log` | 37 |

### `app/routes/customer-billing-date.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/customers` | 214 |

### `app/routes/customer-change-requests.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/customers` | 42 |

### `app/routes/customer-requests.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/customers/requests` | 43 |

### `app/routes/customers-left.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/customers` | 108 |
| to | `/customers/left` | 121 |

### `app/routes/customers.$customerId.edit.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/customers` | 857 |
| Go to Client List | `/customers` | 882 |

### `app/routes/customers.$customerId.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/customers` | 527 |
| to | `/billing` | 528 |
| to | `/billing/list` | 528 |
| to | `/support` | 528 |
| to | `/customers` | 528 |

### `app/routes/customers._index.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ⌂ | `/` | 397 |
| to | `/customers` | 421 |
| to | `/customers?connection_status=online` | 422 |
| to | `/customers?connection_status=offline` | 423 |
| to | `/customers?status=active` | 424 |
| to | `/customers?connection_status=unknown` | 426 |
| to | `/customers` | 484 |

### `app/routes/customers.bulk-import.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Client list | `/customers` | 322 |

### `app/routes/customers.new.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/customers` | 748 |
| Go to Client List | `/customers` | 765 |

### `app/routes/daily-collection.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ↗ | `/billing/collections` | 367 |

### `app/routes/downloads.log-agent.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Log Servers & Failover | `/btrc/log-control` | 34 |
| BTRC Forensic Search | `/btrc/log-control?tab=forensic` | 34 |
| Built-in & VPS Disk Settings | `/btrc/log-control?tab=disk` | 34 |
| Download Portable Agent | `/downloads/log-agent` | 34 |
| Download agent.mjs | `/downloads/log-agent?asset=agent` | 36 |
| Download install-windows.ps1 | `/downloads/log-agent?asset=windows` | 36 |
| Download install-ubuntu.sh | `/downloads/log-agent?asset=ubuntu` | 37 |
| Download agent.mjs | `/downloads/log-agent?asset=agent` | 38 |
| Download Dockerfile | `/downloads/log-agent?asset=dockerfile` | 38 |
| Download docker-compose.yml | `/downloads/log-agent?asset=compose` | 38 |

### `app/routes/expiry-information.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| বিল অনুসন্ধান | `/billing/lookup` | 17 |

### `app/routes/forgot-password.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/login` | 41 |

### `app/routes/hrm-attendance-devices.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/modules/hrm-device-enrollment` | 116 |

### `app/routes/hrm-attendance-report.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Manage Weekly Off &amp; Comp Off → | `/modules/hrm-weekly-offs` | 82 |
| href | `/modules/hrm-weekly-offs` | 123 |

### `app/routes/hrm-leave.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/modules/hrm-weekly-offs` | 42 |

### `app/routes/hrm-staff.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/modules/hrm-my-attendance` | 50 |

### `app/routes/hrm-weekly-offs.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Staff &amp; Permissions | `/staff-permissions` | 118 |
| href | `/staff-permissions` | 137 |
| href | `/modules/hrm-attendance-report` | 151 |
| href | `/modules/leave` | 151 |

### `app/routes/install.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Sign in | `/login` | 41 |

### `app/routes/inventory-items.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/customers/new` | 39 |

### `app/routes/inventory-pos.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| New transaction | `/inventory/pos` | 57 |

### `app/routes/ip-management.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ‹ | `/network` | 38 |

### `app/routes/jos-inventory.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Point of sale &amp; stock receipts | `/inventory/pos` | 85 |

### `app/routes/module-placeholder.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/modules/hrm-staff` | 762 |
| href | `/modules/hrm-attendance-report` | 762 |
| href | `/modules/hrm-locations` | 762 |
| href | `/modules/hrm-my-attendance` | 762 |
| href | `/modules/hrm-attendance-history` | 762 |
| href | `/modules/hrm-device-enrollment` | 762 |
| href | `/modules/hrm-my-payslips` | 762 |
| href | `/modules/hrm-payroll-payments` | 762 |
| href | `/modules/hrm-final-settlements` | 762 |
| href | `/modules/leave` | 763 |
| href | `/modules/network` | 822 |
| href | `/network/olt-dashboard` | 826 |
| href | `/network/olt-snmp-monitoring` | 827 |
| href | `/network/olt-router-discovery` | 828 |
| href | `/network` | 829 |
| href | `/network/traffic-graphs` | 830 |

### `app/routes/my-profile.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/login` | 431 |
| I have saved the codes — sign in again | `/login` | 455 |

### `app/routes/network-accounting.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/btrc/settings` | 86 |

### `app/routes/network-collector.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Ubuntu Collector | `/network/collector/ubuntu` | 58 |

### `app/routes/network-olt-dashboard.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/network/olt-router-discovery` | 208 |
| to | `/network/olt-snmp-monitoring` | 209 |
| to | `/modules/olts` | 210 |
| to | `/modules/olts` | 220 |
| to | `/network/olt-router-discovery` | 221 |

### `app/routes/network-olt-router-discovery.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/modules/olts` | 303 |
| to | `/network/olt-dashboard` | 304 |
| to | `/modules/mikrotik` | 340 |

### `app/routes/network-olt-snmp-monitoring.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/network/olt-dashboard` | 132 |
| to | `/network/olt-router-discovery` | 133 |
| to | `/modules/olts` | 134 |

### `app/routes/network-online-clients.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/network/olt-dashboard` | 344 |
| to | `/network/accounting` | 374 |

### `app/routes/network-switch-details.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/modules/switches` | 51 |

### `app/routes/network-ubuntu-collector.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/network/collector` | 16 |

### `app/routes/payment-matching.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ← Daily Bill Collection | `/billing/collections` | 13 |

### `app/routes/payment-settlements.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/settings/payments` | 84 |

### `app/routes/public-billing-lookup.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Customer sign-in | `/login` | 20 |

### `app/routes/reseller-wallets.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Funding register / আগের তহবিলের হিসাব | `/pop/funding?view=register` | 159 |

### `app/routes/security-geofence.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/security-activity` | 45 |

### `app/routes/settings-customizer.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/settings/invoice-brand` | 91 |
| to | `/settings/list-layout/clients` | 92 |
| to | `/settings/list-layout/billing` | 92 |
| to | `/customers/new` | 92 |
| to | `/backup-settings` | 95 |

### `app/routes/settings-list-layout.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ↗ | `/customers/new` | 77 |

### `app/routes/settings-payments.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Manage POP | `/pop/list` | 342 |
| to | `/billing/payment-settlements` | 549 |
| Manage staff roles | `/staff-permissions` | 551 |

### `app/routes/settings.customer-service-terms.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| ← Customer Registration | `/customers/new` | 59 |

### `app/routes/settings.expired-access.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Payment gateways | `/settings/payments` | 72 |
| Expired PPPoE access | `/settings/expired-access` | 72 |

### `app/routes/settings.master.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| General & Tenant Setup | `/modules/settings` | 41 |
| Payment Gateways | `/settings/payments` | 42 |
| MFS SMS | `/settings/payments?tab=mfs` | 43 |
| My ISP & Roles | `/staff-permissions` | 44 |
| Payment Settlements | `/billing/payment-settlements` | 45 |
| Appearance & Display | `/settings/customizer` | 46 |
| Billing & Documents | `/settings/invoice-brand` | 47 |
| Storage & Compliance | `/storage-governance` | 48 |
| Accounting &amp; VAT journal | `/finance/journal` | 67 |
| Attendance modes | `/settings/attendance-shifts` | 68 |
| Field dispatch | `/field/tasks` | 69 |
| POP &amp; reseller wallets | `/finance/reseller-wallets` | 70 |
| Upstream traffic &amp; failover | `/settings/upstream-failover` | 71 |
| Mobile app settings | `/settings/mobile-presentation` | 72 |
| Network &amp; Connectors | `/settings/network-connectors` | 73 |
| to | `/settings/list-layout/clients` | 75 |
| to | `/settings/list-layout/billing` | 76 |

### `app/routes/settings.network-connectors.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Settings | `/settings` | 42 |
| Network &amp; Connectors | `/settings/network-connectors` | 42 |

### `app/routes/staff-permissions.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/modules/client-portal-manage` | 109 |
| Open HR Staff | `/modules/hrm-staff` | 150 |

### `app/routes/storage-governance.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| to | `/backup-settings` | 25 |

### `app/routes/support.noc.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Support tickets | `/support` | 71 |
| Smart NOC &amp; Live Chat | `/support/noc` | 71 |
| Network &amp; Connectors | `/settings/network-connectors` | 71 |

### `app/routes/support.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| Support tickets | `/support` | 65 |
| Smart NOC &amp; Live Chat | `/support/noc` | 65 |

### `apps/mobile/src/app/+html.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/mobile-app/manifest.json` | 7 |
| href | `/mobile-app/icon-192.png` | 7 |

### `apps/mobile/src/app/attendance.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/` | 20 |

### `apps/mobile/src/app/field.tsx`

| Label or control | Destination | Line |
|---|---|---:|
| href | `/` | 19 |

## Parameterized calls and destinations

| Source | Kind | Expression |
|---|---|---|
| `app/components/BillingStatusAction.tsx:47` | href | /billing/payment-receipt?payment_id=${data.receipt_payment_id} |
| `app/components/BillingStatusAction.tsx:85` | href | /billing/payment-receipt?payment_id=${props.receiptPaymentId} |
| `app/components/BillingStatusAction.tsx:268` | href | /billing/payment-receipt?payment_id=${props.receiptPaymentId} |
| `app/components/BillingStatusAction.tsx:335` | href | /billing/invoices/print?invoice_id=${selected.id}&customer_id=${props.customerId} |
| `app/components/CustomerBillsPanel.tsx:44` | fetch | /api/invoices?view=profile&customer_id=${customerId} |
| `app/components/CustomerBillsPanel.tsx:96` | to | /customers/${customerId}?tab=payments |
| `app/components/CustomerBillsPanel.tsx:168` | to | /customers/${customerId}/edit |
| `app/components/ListColumns.tsx:188` | fetch | /api/customers?view=profile&customer_id=${customerId} |
| `app/components/ListColumns.tsx:206` | fetch | /api/sms-send?customer_id=${customerId} |
| `app/routes/customers-left.tsx:127` | to | /customers/${r.customer_id} |
| `app/routes/customers.$customerId.edit.tsx:461` | redirect | /customers/${id} |
| `app/routes/customers.$customerId.edit.tsx:537` | redirect | /customers/${id}?tab=logs |
| `app/routes/customers.$customerId.edit.tsx:769` | href | /api/customer-documents/${c.id}/photo |
| `app/routes/customers.$customerId.edit.tsx:770` | href | /api/customer-documents/${c.id}/registration |
| `app/routes/customers.$customerId.tsx:527` | to | /customers/${c.id}/edit |
| `app/routes/customers.$customerId.tsx:538` | href | /api/customer-documents/${c.id}/${kind} |
| `app/routes/customers.$customerId.tsx:544` | to | /customers/${c.id}?tab=${active} |
| `app/routes/customers._index.tsx:463` | to | /customers?${current.toString()} |
| `app/routes/customers._index.tsx:551` | to | /customers/${customer.id} |

## In-page tab and section declarations

These controls change the view without navigating to a different route. The link index above also covers tabs with their own destinations.

| Source | Controls |
|---|---|
| `app/routes/btrc-log-control.tsx:35` | servers · Log Servers & Failover, forensic · BTRC Forensic Search, disk · Built-in & VPS Disk Settings |
| `app/routes/customers.$customerId.tsx:352` | monitoring · Overview / Live Traffic, usage · Usage & Sessions, devices · Connected Devices |
| `app/routes/module-placeholder.tsx:867` | Individual SMS, SMS Template, SMS Group, Send SMS, SMS Gateway |
| `app/routes/module-placeholder.tsx:922` | SMS Gateways, Send SMS, Auto Triggers & Templates, Delivery Logs |
| `app/routes/payment-settlements.tsx:74` | Pending Manual Settlements, Auto-Settled History, Rejected |
| `app/routes/traffic-analytics-live.tsx:40` | overview, routers, customers, zones, history |

## Route manifest

| Route | Handler |
|---|---|
| `/` | `app/routes/_index.tsx` |
| `/search` | `app/routes/search.tsx` |
| `/settings/network-connectors` | `app/routes/settings.network-connectors.tsx` |
| `/settings/disaster-recovery` | `app/routes/recovery-console.tsx` |
| `/api/recovery-agent` | `app/routes/api.recovery-agent.ts` |
| `/finance/journal` | `app/routes/finance-journal.tsx` |
| `/settings/attendance-shifts` | `app/routes/settings.attendance-shifts.tsx` |
| `/field/tasks` | `app/routes/field-tasks.tsx` |
| `/api/field-tasks` | `app/routes/api.field-tasks.ts` |
| `/inventory/pos` | `app/routes/inventory-pos.tsx` |
| `/finance/reseller-wallets` | `app/routes/reseller-wallets.tsx` |
| `/settings/upstream-failover` | `app/routes/settings.upstream-failover.tsx` |
| `/api/upstream-agent` | `app/routes/api.upstream-agent.ts` |
| `/api/mobile/presentation` | `app/routes/api.mobile.presentation.ts` |
| `/settings/mobile-presentation` | `app/routes/settings.mobile-presentation.tsx` |
| `/api/client/expired-portal` | `app/routes/api.client.expired-portal.ts` |
| `/api/client/support-assistant` | `app/routes/api.client.support-assistant.ts` |
| `/api/mobile/support-assistant` | `app/routes/api.mobile.support-assistant.ts` |
| `/api/global-search` | `app/routes/api.global-search.ts` |
| `/my-profile` | `app/routes/my-profile.tsx` |
| `/api/my-profile` | `app/routes/api.my-profile.tsx` |
| `/api/erp-appearance` | `app/routes/api.erp-appearance.tsx` |
| `/customers` | `app/routes/customers._index.tsx` |
| `/billing` | `app/routes/billing.tsx` |
| `/billing/run` | `app/routes/billing-run.tsx` |
| `/billing/daily-operations` | `app/routes/billing-daily-operations.tsx` |
| `/settings` | `app/routes/settings.master.tsx` |
| `/settings/automatic-activity` | `app/routes/automatic-activity.tsx` |
| `/billing/list` | `app/routes/billing-list.tsx` |
| `/billing/payment-receipt` | `app/routes/billing-payment-receipt.tsx` |
| `/billing/invoices/print` | `app/routes/billing-invoices-print.tsx` |
| `/billing/collections` | `app/routes/daily-collection.tsx` |
| `/billing/payment-matching` | `app/routes/payment-matching.tsx` |
| `/payments/approvals` | `app/routes/payments-approvals.tsx` |
| `/billing/payment-settlements` | `app/routes/payment-settlements.tsx` |
| `/settings/payments` | `app/routes/settings-payments.tsx` |
| `/settings/software-subscription` | `app/routes/settings-software-subscription.tsx` |
| `/api/support/consent` | `app/routes/api.support-consent.ts` |
| `/api/support/consent-diagnostics` | `app/routes/api.support-consent-diagnostics.ts` |
| `/api/ui-settings` | `app/routes/api.ui-settings.ts` |
| `/api/ui-settings/roles` | `app/routes/api.ui-roles.ts` |
| `/settings/customizer` | `app/routes/settings-customizer.tsx` |
| `/api/ui-settings/assets` | `app/routes/ui-asset-upload.ts` |
| `/ui-assets/:asset` | `app/routes/ui-asset.tsx` |
| `/settings/invoice-brand` | `app/routes/settings-invoice-brand.tsx` |
| `/settings/billing-grace` | `app/routes/settings-billing-grace.tsx` |
| `/customers/:customerId/billing-date/:mode` | `app/routes/customer-billing-date.tsx` |
| `/settings/list-layout/:list` | `app/routes/settings-list-layout.tsx` |
| `/payments/transfers` | `app/routes/payments-transfers.tsx` |
| `/finance-controls` | `app/routes/finance-controls.tsx` |
| `/demo-finance` | `app/routes/demo-finance.tsx` |
| `/support/noc` | `app/routes/support.noc.tsx` |
| `/support` | `app/routes/support.tsx` |
| `/portal-notices` | `app/routes/portal-notices.tsx` |
| `/backup-settings` | `app/routes/backup-settings.tsx` |
| `/storage-governance` | `app/routes/storage-governance.tsx` |
| `/api/backup-settings` | `app/routes/api.backup-settings.tsx` |
| `/api/backup-preflight` | `app/routes/api.backup-preflight.tsx` |
| `/inventory/items` | `app/routes/inventory-items.tsx` |
| `/customers/new` | `app/routes/customers.new.tsx` |
| `/customers/bulk-import` | `app/routes/customers.bulk-import.tsx` |
| `/api/customers-bulk-preview` | `app/routes/api.customers-bulk-preview.tsx` |
| `/settings/customer-service-terms` | `app/routes/settings.customer-service-terms.tsx` |
| `/customers/left` | `app/routes/customers-left.tsx` |
| `/customers/requests` | `app/routes/customer-requests.tsx` |
| `/api/website-connection-requests` | `app/routes/api.website-connection-requests.tsx` |
| `/customers/change-requests` | `app/routes/customer-change-requests.tsx` |
| `/customers/scheduler` | `app/routes/customer-scheduler.tsx` |
| `/customers/:customerId/edit` | `app/routes/customers.$customerId.edit.tsx` |
| `/customers/:customerId` | `app/routes/customers.$customerId.tsx` |
| `/network` | `app/routes/network.tsx` |
| `/network/collector` | `app/routes/network-collector.tsx` |
| `/network/collector/ubuntu` | `app/routes/network-ubuntu-collector.tsx` |
| `/api/collector/profiles` | `app/routes/api.collector-profiles.ts` |
| `/network/olt-switch` | `app/routes/network-olt-switch.tsx` |
| `/api/olt-switches/*` | `app/routes/api.olt-switches.ts` |
| `/api/collector/olt-telemetry` | `app/routes/api.collector-olt-telemetry.ts` |
| `/api/network/devices/collector` | `app/routes/api.network-device-collector.ts` |
| `/api/network/devices` | `app/routes/api.network-devices.ts` |
| `/network/devices` | `app/routes/network-devices.tsx` |
| `/network/nms` | `app/routes/nms.tsx` |
| `/network/olt-dashboard` | `app/routes/network-olt-dashboard.tsx` |
| `/network/online-clients` | `app/routes/network-online-clients.tsx` |
| `/network/olt-snmp-monitoring` | `app/routes/network-olt-snmp-monitoring.tsx` |
| `/api/olt/collector` | `app/routes/api.olt-collector.tsx` |
| `/api/universal-olt` | `app/routes/api.universal-olt.tsx` |
| `/api/mikrotik/workspace` | `app/routes/api.mikrotik.workspace.ts` |
| `/api/mikrotik/connection-modes` | `app/routes/api.mikrotik.connection-modes.tsx` |
| `/network/olt-router-discovery` | `app/routes/network-olt-router-discovery.tsx` |
| `/network/router-topology` | `app/routes/network-router-topology.tsx` |
| `/network/switch/:switchId` | `app/routes/network-switch-details.tsx` |
| `/api/switch/collector` | `app/routes/api.switch-collector.tsx` |
| `/api/network/discovery` | `app/routes/api.network-discovery.tsx` |
| `/modules/network` | `app/routes/modules-network.tsx` |
| `/network/accounting` | `app/routes/network-accounting.tsx` |
| `/btrc/settings` | `app/routes/btrc-settings.tsx` |
| `/btrc/log-control` | `app/routes/btrc-log-control.tsx` |
| `/downloads/log-agent` | `app/routes/downloads.log-agent.tsx` |
| `/api/dnsb-collectors` | `app/routes/api.dnsb-collectors.tsx` |
| `/network/traffic-analytics` | `app/routes/traffic-analytics.tsx` |
| `/network/traffic-graphs` | `app/routes/network-traffic-graphs.tsx` |
| `/api/network-traffic-graphs` | `app/routes/api.traffic-graphs.tsx` |
| `/network/packet-loss` | `app/routes/network.packet-loss.tsx` |
| `/network/packet-loss/targets` | `app/routes/network.packet-loss.targets.tsx` |
| `/network/ip-management` | `app/routes/ip-management.tsx` |
| `/pop/:section` | `app/routes/pop.$section.tsx` |
| `/branches` | `app/routes/branches.tsx` |
| `/invoice/view/:token` | `app/routes/invoice-view.$token.tsx` |
| `/configuration/:type` | `app/routes/configuration.$type.tsx` |
| `/modules/vas` | `app/routes/vas.tsx` |
| `/modules/client-portal-manage` | `app/routes/client-portal-manage.tsx` |
| `/staff-permissions` | `app/routes/staff-permissions.tsx` |
| `/security-activity` | `app/routes/security-activity.tsx` |
| `/security-geofence` | `app/routes/security-geofence.tsx` |
| `/api/reports` | `app/routes/api.reports.tsx` |
| `/modules/reports` | `app/routes/reports.tsx` |
| `/reports/btrc-dis` | `app/routes/btrc-dis-report.tsx` |
| `/reports/btrc-ip-log` | `app/routes/cloud-ip-log-report.tsx` |
| `/reports/btrc-ip-log.csv` | `app/routes/cloud-ip-log-download.ts` |
| `/reports/btrc-ip-log.xlsx` | `app/routes/cloud-ip-log-xlsx.ts` |
| `/reports/btrc-ip-log.print` | `app/routes/cloud-ip-log-print.ts` |
| `/reports/btrc-traffic-graph` | `app/routes/btrc-traffic-graph.tsx` |
| `/reports/btrc-client-detail` | `app/routes/btrc-client-detail.tsx` |
| `/reports/btrc-client-detail.csv` | `app/routes/btrc-client-detail-download.ts` |
| `/reports/btrc-upstream` | `app/routes/btrc-upstream-report.tsx` |
| `/jos-ai` | `app/routes/jos-ai.tsx` |
| `/api/jos-ai` | `app/routes/api.jos-ai.tsx` |
| `/jos-ai-logs` | `app/routes/jos-ai-logs.tsx` |
| `/api/jos-ai-logs` | `app/routes/api.jos-ai-logs.tsx` |
| `/api/jos-inventory` | `app/routes/api.jos-inventory.tsx` |
| `/api/jos-inventory/serials` | `app/routes/api.jos-inventory-serials.tsx` |
| `/api/jos-inventory/categories` | `app/routes/api.jos-inventory-categories.tsx` |
| `/modules/inventory` | `app/routes/jos-inventory.tsx` |
| `/modules/leave` | `app/routes/hrm-leave.tsx` |
| `/modules/hrm-attendance-report` | `app/routes/hrm-attendance-report.tsx` |
| `/modules/hrm-weekly-offs` | `app/routes/hrm-weekly-offs.tsx` |
| `/modules/hrm-attendance-history` | `app/routes/hrm-attendance-history.tsx` |
| `/modules/hrm-my-attendance` | `app/routes/hrm-my-attendance.tsx` |
| `/modules/hrm-my-payslips` | `app/routes/hrm-my-payslips.tsx` |
| `/modules/hrm-payroll-payments` | `app/routes/hrm-payroll-payments.tsx` |
| `/modules/hrm-final-settlements` | `app/routes/hrm-final-settlements.tsx` |
| `/api/hrm/final-settlements` | `app/routes/api.hrm.final-settlements.tsx` |
| `/modules/hrm-payslip/:payrollId` | `app/routes/hrm-payslip.tsx` |
| `/api/hrm/payroll-payments` | `app/routes/api.hrm.payroll-payments.tsx` |
| `/modules/events` | `app/routes/hrm-events.tsx` |
| `/api/hrm/calendar` | `app/routes/api.hrm.calendar.tsx` |
| `/modules/hrm-device-enrollment` | `app/routes/hrm-device-enrollment.tsx` |
| `/modules/hrm-attendance-devices` | `app/routes/hrm-attendance-devices.tsx` |
| `/modules/hrm-locations` | `app/routes/hrm-attendance-locations.tsx` |
| `/modules/hrm-staff` | `app/routes/hrm-staff.tsx` |
| `/api/mikrotik/collection` | `app/routes/api.mikrotik.collection.ts` |
| `/modules/mikrotik/telemetry/:section` | `app/routes/modules-mikrotik-telemetry.tsx` |
| `/modules/:module` | `app/routes/module-placeholder.tsx` |
| `/billing/lookup` | `app/routes/public-billing-lookup.tsx` |
| `/settings/expired-access` | `app/routes/settings.expired-access.tsx` |
| `/internet-expired` | `app/routes/expiry-information.tsx` |
| `/login` | `app/routes/login.tsx` |
| `/install` | `app/routes/install.tsx` |
| `/forgot-password` | `app/routes/forgot-password.tsx` |
| `/client/register` | `app/routes/client-register.tsx` |
| `/client/login` | `app/routes/client-login.tsx` |
| `/client` | `app/routes/client-portal.tsx` |
| `/client/usage` | `app/routes/client-usage-graph.tsx` |
| `/client/jos-ai` | `app/routes/client-jos-ai.tsx` |
| `/api/portal/login` | `app/routes/api.portal.login.tsx` |
| `/api/client/login` | `app/routes/api.client.login.tsx` |
| `/api/hrm/devices` | `app/routes/api.hrm.devices.tsx` |
| `/api/hrm/adapters` | `app/routes/api.hrm.adapters.tsx` |
| `/api/hrm/payroll` | `app/routes/api.hrm.payroll.tsx` |
| `/api/hrm/attendance` | `app/routes/api.hrm.attendance.tsx` |
| `/api/hrm/device-enrollment` | `app/routes/api.hrm.device-enrollment.tsx` |
| `/api/hrm/events` | `app/routes/api.hrm.events.tsx` |
| `/api/hrm/selfie/:eventId` | `app/routes/api.hrm.selfie.$eventId.ts` |
| `/api/hrm/attendance-report` | `app/routes/api.hrm.attendance-report.tsx` |
| `/api/hrm/employee-tracking` | `app/routes/api.hrm.employee-tracking.tsx` |
| `/api/hrm/erp-page-view` | `app/routes/api.hrm.erp-page-view.tsx` |
| `/api/hrm/my-overview` | `app/routes/api.hrm.my-overview.tsx` |
| `/api/hrm/payroll-rules` | `app/routes/api.hrm.payroll-rules.tsx` |
| `/api/hrm/weekly-offs` | `app/routes/api.hrm.weekly-offs.tsx` |
| `/api/hrm/locations` | `app/routes/api.hrm.locations.tsx` |
| `/api/hrm/staff` | `app/routes/api.hrm.staff.tsx` |
| `/api/hrm/staff-documents` | `app/routes/api.hrm.staff-documents.tsx` |
| `/api/hrm/staff-document/:id` | `app/routes/api.hrm.staff-document.$id.tsx` |
| `/api/hrm/staff-permissions` | `app/routes/api.hrm.staff-permissions.tsx` |
| `/api/hrm/staff-account` | `app/routes/api.hrm.staff-account.tsx` |
| `/api/hrm/staff-activity` | `app/routes/api.hrm.staff-activity.tsx` |
| `/api/hrm/legacy-employee-imports` | `app/routes/api.hrm.legacy-employee-imports.tsx` |
| `/api/hrm/staff-onboarding` | `app/routes/api.hrm.staff-onboarding.tsx` |
| `/api/hrm/staff-lifecycle` | `app/routes/api.hrm.staff-lifecycle.tsx` |
| `/api/hrm/leave` | `app/routes/api.hrm.leave.tsx` |
| `/api/hrm/payroll/approve` | `app/routes/api.hrm.payroll.approve.tsx` |
| `/api/client/logout` | `app/routes/api.client.logout.tsx` |
| `/api/client/session-heartbeat` | `app/routes/api.client.session-heartbeat.tsx` |
| `/api/client/me` | `app/routes/api.client.me.tsx` |
| `/api/mobile/client` | `app/routes/api.mobile.client.tsx` |
| `/api/client/nid` | `app/routes/api.client.nid.tsx` |
| `/api/client-portal/credentials` | `app/routes/api.client-portal-credentials.tsx` |
| `/api/bandwidth` | `app/routes/api.bandwidth.tsx` |
| `/api/change-package` | `app/routes/api.change-package.tsx` |
| `/api/change-password` | `app/routes/api.change-password.tsx` |
| `/api/customers` | `app/routes/api.customers.tsx` |
| `/api/customer-documents/:customerId/:kind` | `app/routes/api.customer-documents.$customerId.$kind.ts` |
| `/api/customer-kyc-documents/:documentId` | `app/routes/api.customer-kyc-document.$documentId.ts` |
| `/api/customer-kyc-extra-documents/:documentId` | `app/routes/api.customer-kyc-extra-document.$documentId.ts` |
| `/api/customer-onboarding-consents/:recordId/signature` | `app/routes/api.customer-onboarding-consent.$recordId.ts` |
| `/api/customer-onboarding-otp` | `app/routes/api.customer-onboarding-otp.tsx` |
| `/api/customer-onboarding-terms` | `app/routes/api.customer-onboarding-terms.tsx` |
| `/api/customers/bulk` | `app/routes/api.customers-bulk.tsx` |
| `/api/billing-notifications` | `app/routes/api.billing-notifications.tsx` |
| `/api/dashboard-layout` | `app/routes/api.dashboard-layout.tsx` |
| `/api/dashboard` | `app/routes/api.dashboard.tsx` |
| `/api/invoices` | `app/routes/api.invoices.tsx` |
| `/api/billing-runs` | `app/routes/api.billing-runs.tsx` |
| `/api/cron/daily-billing` | `app/routes/api.cron.daily-billing.tsx` |
| `/api/monthly-billing-settings` | `app/routes/api.monthly-billing-settings.tsx` |
| `/api/payments` | `app/routes/api.payments.tsx` |
| `/api/unmatched-payments` | `app/routes/api.unmatched-payments.tsx` |
| `/api/payment-reassignments` | `app/routes/api.payment-reassignments.tsx` |
| `/api/payment-reassignment-approvals` | `app/routes/api.payment-reassignment-approvals.tsx` |
| `/api/payments/approvals` | `app/routes/api.payment-approvals.tsx` |
| `/api/payment-transfers` | `app/routes/api.payment-transfers.tsx` |
| `/api/payment-transfers/approvals` | `app/routes/api.payment-transfer-approvals.tsx` |
| `/api/finance-accounts` | `app/routes/api.finance-accounts.tsx` |
| `/api/finance-ledger` | `app/routes/api.finance-ledger.tsx` |
| `/api/record-deletion-requests` | `app/routes/api.record-deletion-requests.tsx` |
| `/api/record-deletion-approvals` | `app/routes/api.record-deletion-approvals.tsx` |
| `/api/staff/roles` | `app/routes/api.staff-roles.tsx` |
| `/api/admin-users` | `app/routes/api.admin-users.tsx` |
| `/api/roles/permissions` | `app/routes/api.role-permissions.tsx` |
| `/api/login` | `app/routes/api.login.tsx` |
| `/api/mobile/session` | `app/routes/api.mobile.session.tsx` |
| `/api/mobile/staff` | `app/routes/api.mobile.staff.tsx` |
| `/api/mobile/unified-login` | `app/routes/api.mobile.unified-login.tsx` |
| `/api/password-reset/request` | `app/routes/api.password-reset.request.tsx` |
| `/api/password-reset/complete` | `app/routes/api.password-reset.complete.tsx` |
| `/api/bootstrap-admin` | `app/routes/api.bootstrap-admin.tsx` |
| `/api/logout` | `app/routes/api.logout.tsx` |
| `/api/session-heartbeat` | `app/routes/api.session-heartbeat.tsx` |
| `/api/session-location` | `app/routes/api.session-location.tsx` |
| `/api/security-activity` | `app/routes/api.security-activity.tsx` |
| `/api/security-geofence` | `app/routes/api.security-geofence.tsx` |
| `/api/map-coverage` | `app/routes/api.map-coverage.tsx` |
| `/api/map-customers` | `app/routes/api.map-customers.tsx` |
| `/api/map-devices` | `app/routes/api.map-devices.tsx` |
| `/api/map-fiber` | `app/routes/api.map-fiber.tsx` |
| `/api/nms` | `app/routes/api.nms.tsx` |
| `/api/nms/ingest` | `app/routes/api.nms.ingest.tsx` |
| `/api/nms/agent-config` | `app/routes/api.nms.agent-config.tsx` |
| `/api/network-topology` | `app/routes/api.network-topology.tsx` |
| `/api/network-accounting` | `app/routes/api.network-accounting.tsx` |
| `/api/btrc-accounting-settings` | `app/routes/api.btrc-accounting-settings.tsx` |
| `/api/btrc-ha-config` | `app/routes/api.btrc-ha-config.tsx` |
| `/api/ip-management` | `app/routes/api.ip-management.tsx` |
| `/api/customer-network-devices` | `app/routes/api.customer-network-devices.tsx` |
| `/api/ip-management/allocations` | `app/routes/api.ip-management-allocations.tsx` |
| `/api/olt-pon-power` | `app/routes/api.olt-pon-power.tsx` |
| `/api/olt-pons` | `app/routes/api.olt-pons.tsx` |
| `/api/olt-port-db` | `app/routes/api.olt-port-db.tsx` |
| `/api/orders-history` | `app/routes/api.orders-history.tsx` |
| `/api/orders` | `app/routes/api.orders.tsx` |
| `/api/package-history` | `app/routes/api.package-history.tsx` |
| `/api/pay` | `app/routes/api.pay.tsx` |
| `/api/mfs-personal-webhook` | `app/routes/api.mfs-personal-webhook.ts` |
| `/api/mfs-listener-management` | `app/routes/api.mfs-listener-management.ts` |
| `/api/bkash-billquery` | `app/routes/api.paybill-query.ts` |
| `/api/nagad-billquery` | `app/routes/api.paybill-query.ts` |
| `/api/bkash-billpayment` | `app/routes/api.paybill-payment.ts` |
| `/api/nagad-billpayment` | `app/routes/api.paybill-payment.ts` |
| `/api/merchant-payment/webhook` | `app/routes/api.paybill-payment.ts` |
| `/api/profile` | `app/routes/api.profile.tsx` |
| `/api/sms-logs` | `app/routes/api.sms-logs.tsx` |
| `/api/sms-send` | `app/routes/api.sms-send.tsx` |
| `/api/tickets-new` | `app/routes/api.tickets-new.tsx` |
| `/api/tickets-update` | `app/routes/api.tickets-update.tsx` |
| `/api/tickets` | `app/routes/api.tickets.tsx` |
| `/api/zones` | `app/routes/api.zones.tsx` |
| `/*` | `app/routes/$.tsx` |

The Worker also dispatches MikroTik, HTTPS ingest and client location API routes directly. Expo links to the mobile manifest and icon belong to the mobile export. APK delivery depends on the configured download bucket. Wallet and client records, portal entitlements, in-page buttons, and tenant-defined tabs can change at runtime.
