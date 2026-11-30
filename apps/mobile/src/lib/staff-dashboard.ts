import type { MobileIdentity } from './api';
import { hasStaffPermission, isStaffAdministrator } from './staff-modules';

export type DashboardRecord = Record<string, unknown>;
export type DashboardSnapshot = { counts: DashboardRecord | null; collections: DashboardRecord | null; invoices: DashboardRecord[] | null; tickets: DashboardRecord[] | null; errors: string[]; refreshedAt: number };
export const emptyDashboard = (): DashboardSnapshot => ({ counts:null,collections:null,invoices:null,tickets:null,errors:[],refreshedAt:0 });
const record = (value: unknown): DashboardRecord | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DashboardRecord : null;
/** A failed or absent reading must never look like a measured zero. */
export function dashboardNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
export function dashboardReads(identity: MobileIdentity | null) {
  if (identity?.kind !== 'staff') return [];
  const can = (permission: string) => isStaffAdministrator(identity) || hasStaffPermission(identity, permission);
  const paths: { key:'counts'|'collections'|'invoices'|'tickets'; path:string }[] = [];
  if (can('dashboard.view')) paths.push({key:'counts',path:'/api/dashboard'});
  if (can('payments.view')) paths.push({key:'collections',path:'/api/payments?page=1'});
  if (can('billing.view')) paths.push({key:'invoices',path:'/api/invoices'});
  if (can('customers.view')) paths.push({key:'tickets',path:'/api/tickets'});
  return paths;
}
export async function loadStaffDashboard(identity: MobileIdentity | null, request: (path:string) => Promise<Response>): Promise<DashboardSnapshot> {
  const result = emptyDashboard();
  await Promise.all(dashboardReads(identity).map(async ({key,path}) => {
    try {
      const response = await request(path);
      const body = record(await response.json());
      if (!response.ok || !body) throw new Error(key);
      // Only the legacy collections endpoint omits an explicit success flag.
      if (key === 'collections' ? body.success !== undefined && body.success !== true : body.success !== true) throw new Error(key);
      if (key === 'counts') { const value=record(body.data); if(!value) throw new Error(key); result.counts=value; }
      else if (key === 'collections') { const value=record(body.summary); if(!value) throw new Error(key); result.collections=value; }
      else {
        if(!Array.isArray(body.data)) throw new Error(key);
        const rows = body.data.map(record);
        // Dropping malformed rows can turn an incomplete or corrupt response into
        // a misleading empty list or partial chart. Treat the whole read as unavailable.
        if (!rows.every((row): row is DashboardRecord => row !== null &&
          typeof row.id === 'number' && Number.isSafeInteger(row.id) && row.id > 0)) throw new Error(key);
        result[key] = rows;
      }
    } catch { result.errors.push(key); }
  }));
  result.refreshedAt = Date.now();
  return result;
}
export function invoiceStatusCounts(records: DashboardRecord[] | null) {
  if (records === null) return null;
  const counts: Record<string,number> = { paid:0,unpaid:0,partial:0,overdue:0,cancelled:0,unknown:0 };
  for (const row of records) { const status=String(row.status||'').toLowerCase(); counts[Object.hasOwn(counts,status)?status:'unknown']++; }
  return counts;
}
