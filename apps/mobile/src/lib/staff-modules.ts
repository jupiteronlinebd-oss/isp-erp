import type { MobileIdentity } from './api';

// Match the permission enforced by each API, not the web menu's legacy aliases.
export const STAFF_MODULES = [
  { key: 'customers', label: 'Clients', permissions: ['customers.view'], icon: '♙' },
  { key: 'billing', label: 'Billing & collections', permissions: ['billing.view', 'payments.view'], icon: '৳' },
  { key: 'support', label: 'Support tickets', permissions: ['customers.view'], icon: '◌' },
  { key: 'onlineClients', label: 'Online Client Monitoring', permissions: ['customers.view', 'customers.list'], icon: '⌁' },
  { key: 'network', label: 'Network monitoring', permissions: ['network.nms.view'], icon: '⌁' },
  { key: 'hrm', label: 'Attendance & field work', permissions: ['hrm.attendance.self'], icon: '◷' },
  { key: 'branches', label: 'Branch / POP', permissions: ['branches.manage'], icon: '⌖', adminOnly: true },
  { key: 'reports', label: 'Reports', permissions: ['customers.view', 'billing.view', 'payments.view', 'audit.view'], icon: '▤' },
  { key: 'btrc', label: 'BTRC Reports', permissions: ['btrc.dis.view'], icon: '▥', adminOnly: true },
  { key: 'olt', label: 'OLT Monitoring', permissions: ['network.nms.view'], icon: '◉' },
  { key: 'accounting', label: 'Network Accounting', permissions: ['btrc.accounting.view'], icon: '▦' },
  { key: 'paymentSettings', label: 'Payment Settings', permissions: ['payments.settlement.view', 'payments.settlement.settings'], icon: '৳', adminOnly: true },
] as const;

export type StaffModuleKey = (typeof STAFF_MODULES)[number]['key'];
export type StaffModule = (typeof STAFF_MODULES)[number];
export function findStaffModule(key: unknown): StaffModule | undefined {
  return typeof key === 'string' ? STAFF_MODULES.find(item => item.key === key) : undefined;
}
export function isStaffAdministrator(identity: MobileIdentity | null): boolean {
  return identity?.kind === 'staff' && (identity.role === 'admin' || identity.role === 'super_admin');
}
export function hasStaffPermission(identity: MobileIdentity | null, permission: string): boolean {
  return identity?.kind === 'staff' && (identity.permissions.includes('*') || identity.permissions.includes(permission));
}
export function canOpenStaffModule(identity: MobileIdentity | null, module: StaffModule): boolean {
  if (identity?.kind !== 'staff') return false;
  if ('adminOnly' in module && module.adminOnly && !isStaffAdministrator(identity)) return false;
  if (module.key === 'reports' && !isStaffAdministrator(identity)) {
    return ['customers.view', 'billing.view', 'payments.view'].some(permission => hasStaffPermission(identity, permission));
  }
  return isStaffAdministrator(identity) || module.permissions.some(permission => hasStaffPermission(identity, permission));
}

export type StaffQuery = { page: number; query: string; tab: string; month: string; from: string; to: string };
const REPORT_KEYS = new Set(['customers', 'newCustomers', 'disconnected', 'packages', 'packageChanges', 'invoices', 'payments', 'due', 'tickets', 'security']);
const ACCOUNTING_VIEWS = new Set(['sessions', 'usage', 'flows', 'nat', 'dns']);
export function staffDataPath(module: StaffModuleKey, query: StaffQuery): string {
  const page = Number.isSafeInteger(query.page) && query.page > 0 ? query.page : 1;
  const params = new URLSearchParams({ q: query.query.trim().slice(0, 100), page: String(page) });
  if (module === 'customers') return `/api/customers?${params}&limit=20`;
  if (module === 'billing') return query.tab === 'payments' ? `/api/payments?${params}` : '/api/invoices';
  if (module === 'support') return '/api/tickets';
  if (module === 'onlineClients') return `/api/mobile/online-clients?${params}`;
  if (module === 'network' || module === 'olt') return '/api/nms';
  if (module === 'accounting') {
    params.set('view', ACCOUNTING_VIEWS.has(query.tab) ? query.tab : 'sessions');
    params.set('limit', '25');
    if (query.from) params.set('from', query.from);
    if (query.to) params.set('to', query.to);
    return `/api/network-accounting?${params}`;
  }
  if (module === 'reports') {
    params.set('report', REPORT_KEYS.has(query.tab) ? query.tab : 'customers');
    if (query.from) params.set('from', query.from);
    if (query.to) params.set('to', query.to);
    return `/api/reports?${params}`;
  }
  if (module === 'branches' || module === 'btrc' || module === 'paymentSettings') {
    const options = new URLSearchParams({ module, page: String(page) });
    if (module === 'btrc' && query.month) options.set('month', query.month);
    return `/api/mobile/staff?${options}`;
  }
  throw new Error('Attendance uses its dedicated native screen.');
}
