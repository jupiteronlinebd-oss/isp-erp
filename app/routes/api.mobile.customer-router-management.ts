import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from '../lib/auth.server';
import { allowedTarget, isObservedIp, LINK_KEY, observedCustomerRouter, registration } from '../lib/customer-router-management.server';

type Env = AuthEnv & { CUSTOMER_ROUTER_MANAGEMENT_HTTPS_ALLOWLIST?: string };
const res = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } });
const missing = () => res({ error: 'Known router link unavailable' }, 404);
const denied = () => res({ error: 'Permission required' }, 403);
const envFrom = (context: LoaderFunctionArgs['context']) => (context as unknown as { cloudflare: { env: Env } }).cloudflare.env;
const int = (raw: unknown) => typeof raw === 'string' && /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : 0;
const admin = (role: string) => role === 'admin' || role === 'super_admin';
async function body(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new Error();
  const read = request.body?.getReader();
  if (!read) throw new Error();
  const decoder = new TextDecoder('utf8', { fatal: true });
  let size = 0, source = '';
  try {
    for (;;) {
      const { done, value } = await read.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2048) { await read.cancel(); throw new Error(); }
      source += decoder.decode(value, { stream: true });
    }
    const parsed = JSON.parse(source + decoder.decode());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } finally { read.releaseLock(); }
}
export async function loader({ context, request, params }: LoaderFunctionArgs) {
  const env = envFrom(context);
  try {
    const actor = await getStaffSession(env, request, false, { throwOnError: true });
    if (!actor) return res({ error: 'Staff login required' }, 401);
    if (!hasPermission(actor, 'customers.view') || !hasPermission(actor, 'network.nms.view')) return denied();
    const id = int(params.customerId);
    if (!id || !env.CUSTOMER_ROUTER_MANAGEMENT_HTTPS_ALLOWLIST) return missing();
    // The native caller's value is only compared with trusted fresh accounting;
    // it never becomes all or part of the management destination.
    const displayedIp = request.headers.get('X-Jupiter-Observed-IP');
    if (!isObservedIp(displayedIp)) return missing();
    const observed = await observedCustomerRouter(env.DB, id, { staffId: actor.staffId, allBranches: admin(actor.role) });
    if (!observed || observed.ip !== displayedIp) return missing();
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(LINK_KEY(id)).first<{ value: string }>();
    const match = registration(row?.value, observed);
    const url = match && allowedTarget(match.url, env.CUSTOMER_ROUTER_MANAGEMENT_HTTPS_ALLOWLIST, request.url);
    return url ? res({ url }) : missing();
  } catch { return res({ error: 'Router links temporarily unavailable' }, 503); }
}
export async function action({ context, request, params }: ActionFunctionArgs) {
  if (request.method !== 'POST') return res({ error: 'Method not allowed' }, 405);
  if (!isSameOrigin(request)) return denied();
  const env = envFrom(context);
  try {
    const actor = await getStaffSession(env, request, false, { throwOnError: true });
    if (!actor) return res({ error: 'Staff login required' }, 401);
    if (!admin(actor.role) || !['customers.view', 'network.nms.view', 'network.nms.devices.manage'].every(p => hasPermission(actor, p))) return denied();
    const id = int(params.customerId);
    if (!id) return missing();
    let input: Record<string, unknown>;
    try { input = await body(request); } catch { return res({ error: 'Invalid registration' }, 400); }
    if (input.operation === 'revoke' && Object.keys(input).length === 1) {
      // Revocation remains available even when fresh router data or allowlist is missing.
      const current = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(LINK_KEY(id)).first();
      if (!current) return missing();
      await env.DB.batch([
        env.DB.prepare('DELETE FROM settings WHERE key=?').bind(LINK_KEY(id)),
        env.DB.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) VALUES(?,'customer_router_management_revoked','customers',?,?)")
          .bind(actor.staffId, String(id), JSON.stringify({ revoked: true })),
      ]);
      return res({ success: true });
    }
    if (input.operation !== 'register' || Object.keys(input).some(k => !['operation', 'url', 'observedIp'].includes(k)) ||
      !isObservedIp(input.observedIp)) return res({ error: 'Invalid registration' }, 400);
    const url = allowedTarget(input.url, env.CUSTOMER_ROUTER_MANAGEMENT_HTTPS_ALLOWLIST, request.url);
    if (!url) return res({ error: 'Destination is not on the operator HTTPS allowlist' }, 400);
    const observed = await observedCustomerRouter(env.DB, id, { staffId: actor.staffId, allBranches: true });
    if (!observed || observed.ip !== input.observedIp) return missing();
    // Write registration and audit together. Audit no subscriber IP/name or secret,
    // just the validated destination hostname and the authorized actor/customer key.
    await env.DB.batch([
      env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .bind(LINK_KEY(id), JSON.stringify({ ...observed, url })),
      env.DB.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) VALUES(?,'customer_router_management_registered','customers',?,?)")
        .bind(actor.staffId, String(id), JSON.stringify({ managementHost: new URL(url).hostname, routerId: observed.routerId })),
    ]);
    return res({ success: true });
  } catch { return res({ error: 'Router links temporarily unavailable' }, 503); }
}
