import { STAFF_CUSTOMER_SCOPE_SQL } from './customer-branch-scope.server';
import { loadClientNetworkObservations } from './online-client-monitoring.server';

export const LINK_KEY = (id: number) => 'customer_router_management.v1.' + id;
const safeHostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;
export function canonicalTarget(input: unknown): URL | null {
  if (typeof input !== 'string' || input.length > 384 || !/^https:\/\/[a-z0-9.-]+(?::[1-9][0-9]{0,4})?(?:\/[A-Za-z0-9_./~-]*)?$/.test(input)) return null;
  try {
    const url = new URL(input);
    if (!safeHostname.test(url.hostname) || url.hostname.endsWith('.localhost') ||
      url.pathname.includes('//') || /(?:\/\.\.?)(?:\/|$)/.test(input) ||
      (url.href !== input && url.href !== input + '/')) return null;
    return url;
  } catch { return null; }
}

export function allowedTarget(input: unknown, allowlist: string | undefined, requestUrl: string): string | null {
  if (!allowlist || allowlist.length > 16384) return null;
  const entries = allowlist.split(/[\n,]/).map(value => value.trim()).filter(Boolean);
  if (!entries.length || entries.length > 100) return null;
  const allowed = entries.map(canonicalTarget);
  if (allowed.some(value => value === null)) return null;
  const url = canonicalTarget(input);
  if (!url || url.hostname === new URL(requestUrl).hostname || ['erp.jupiterbd.net', 'bill.jupiterbd.net', 'portal.jupiterbd.net'].includes(url.hostname)) return null;
  return allowed.some(entry => entry?.href === url.href) ? url.href : null;
}

export function isObservedIp(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 45) return false;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(input)) return input.split('.').every(n => +n < 256 && String(+n) === n);
  if (!/^[a-f0-9:.]+$/i.test(input) || !input.includes(':')) return false;
  try { return new URL('https://[' + input + ']/').hostname.startsWith('['); } catch { return false; }
}

type Scope = { staffId: number; allBranches: boolean };
type Identity = { routerId: number; subscriber: string };
export type KnownObservation = Identity & { ip: string };
export async function observedCustomerRouter(db: D1Database, id: number, scope: Scope): Promise<KnownObservation | null> {
  const secureIdentity = () => db.prepare(`SELECT r.id AS routerId,lower(trim(c.username)) AS subscriber
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
      WHERE c.id=? AND c.archived_at IS NULL AND lower(COALESCE(c.protocol_type,''))='pppoe'
        AND trim(COALESCE(c.username,''))<>''
        ${scope.allBranches ? '' : 'AND ' + STAFF_CUSTOMER_SCOPE_SQL}`)
    .bind(id, ...(scope.allBranches ? [] : [scope.staffId])).first<Identity>();
  const start = await secureIdentity();
  if (!start) return null;
  const { observations, availability } = await loadClientNetworkObservations(db, [id], scope, false);
  const state = observations.get(id);
  if (!availability.sessions || state?.ip_state !== 'live' || !isObservedIp(state.live_pppoe_ip)) return null;
  const end = await secureIdentity();
  if (!end || end.routerId !== start.routerId || end.subscriber !== start.subscriber) return null;
  return { ...end, ip: state.live_pppoe_ip };
}

export type Registration = KnownObservation & { url: string };
export function registration(raw: string | undefined, observed: KnownObservation): Registration | null {
  if (!raw || raw.length > 1024) return null;
  try {
    const record = JSON.parse(raw);
    if (record?.routerId !== observed.routerId || record?.subscriber !== observed.subscriber ||
      record?.ip !== observed.ip || typeof record?.url !== 'string') return null;
    return { ...observed, url: record.url };
  } catch { return null; }
}
