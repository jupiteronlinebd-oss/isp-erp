import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from '../lib/auth.server';
import { EMPTY_PUBLISHED, readDraft, readPublished, verifyDisplayCopy } from '../../apps/mobile/src/lib/app-display-copy';

const PUBLISHED_KEY = 'mobile.display_copy.v1.published';
const staffKey = (id: number) => 'mobile.display_copy.v1.draft.' + id;
const ID = /^(?:[a-f0-9-]{36})?$/i;
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const out = (value: unknown, status = 200) => Response.json(value, { status, headers });
const fail = (error: string, status: number) => out({ error }, status);
function envFrom(context: LoaderFunctionArgs['context']) {
  return (context as unknown as { cloudflare: { env: AuthEnv } }).cloudflare.env;
}
const get = (db: D1Database, key: string) =>
  db.prepare('SELECT value FROM settings WHERE key=?').bind(key).first<{ value: string }>();
async function readState(db: D1Database, key: string) {
  const row = await get(db, key);
  return row?.value || '';
}
const published = (raw: string) => raw ? readPublished(JSON.parse(raw)) : EMPTY_PUBLISHED;
const draft = (raw: string) => raw ? readDraft(JSON.parse(raw)) : null;
async function guard(env: AuthEnv, request: Request, publish = false) {
  const actor = await getStaffSession(env, request, false, { throwOnError: true });
  if (!actor) return { error: fail('Staff login required', 401) } as const;
  if (!['admin', 'super_admin'].includes(actor.role) || !Number.isSafeInteger(actor.staffId) ||
    !hasPermission(actor, 'ui.customize') || (publish && !hasPermission(actor, 'ui.publish'))) {
    return { error: fail('App text settings permission required', 403) } as const;
  }
  return { actor } as const;
}
export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = envFrom(context);
  const admin = new URL(request.url).searchParams.get('view') === 'admin';
  try {
    if (!admin) return out({ published: published(await readState(env.DB, PUBLISHED_KEY)) });
    const access = await guard(env, request);
    if ('error' in access) return access.error;
    const actor = access.actor;
    const [pRaw, dRaw] = await Promise.all([readState(env.DB, PUBLISHED_KEY), readState(env.DB, staffKey(actor.staffId))]);
    return out({ published: published(pRaw), draft: draft(dRaw), canPublish: hasPermission(actor, 'ui.publish') });
  } catch {
    return admin ? fail('App text settings are temporarily unavailable', 503) : out({ published: EMPTY_PUBLISHED });
  }
}
// Compares the exact source rows in the same SQL write, so editing another tab or
// publishing from another admin cannot commit a stale draft. Never touches any non-copy key.
const SAVE = `INSERT INTO settings(key,value)
 SELECT ?,? WHERE COALESCE((SELECT value FROM settings WHERE key=?),'')=?
 AND COALESCE((SELECT value FROM settings WHERE key=?),'')=?
 ON CONFLICT(key) DO UPDATE SET value=excluded.value`;
async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new Error();
  const reader = request.body?.getReader();
  if (!reader) throw new Error();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16384) { await reader.cancel(); throw new Error(); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally { reader.releaseLock(); }
  const payload: unknown = JSON.parse(text);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error();
  return payload as Record<string, unknown>;
}
export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== 'POST') return fail('Method not allowed', 405);
  if (!isSameOrigin(request)) return fail('Same origin required', 403);
  const env = envFrom(context);
  try {
    const access = await guard(env, request);
    if ('error' in access) return access.error;
    const actor = access.actor;
    let payload: Record<string, unknown>;
    try { payload = await readBody(request); } catch { return fail('Invalid app text request', 400); }
    const { operation, baseRevision, draftRevision } = payload;
    if ((operation !== 'draft' && operation !== 'publish') || typeof baseRevision !== 'string' ||
      typeof draftRevision !== 'string' || !ID.test(baseRevision) || !ID.test(draftRevision) ||
      Object.keys(payload).some(key => !['operation', 'baseRevision', 'draftRevision', ...(operation === 'draft' ? ['copy'] : [])].includes(key))) {
      return fail('Invalid app text request', 400);
    }
    if (operation === 'publish' && !hasPermission(actor, 'ui.publish')) return fail('Publish permission required', 403);
    const dKey = staffKey(actor.staffId);
    const [pRaw, dRaw] = await Promise.all([readState(env.DB, PUBLISHED_KEY), readState(env.DB, dKey)]);
    const current = published(pRaw), saved = draft(dRaw);
    if (current.revision !== baseRevision || (saved?.revision || '') !== draftRevision) {
      return fail('App text changed. Reload and review before trying again.', 409);
    }
    let next;
    if (operation === 'draft') {
      let copy;
      try { copy = verifyDisplayCopy(payload.copy); } catch { return fail('Use valid plain text for supported fields and languages.', 400); }
      next = { revision: crypto.randomUUID(), baseRevision, copy };
    } else {
      if (!saved || saved.baseRevision !== baseRevision) return fail('Save a new draft against the current version before publishing.', 409);
      next = { revision: crypto.randomUUID(), copy: saved.copy };
    }
    const target = operation === 'draft' ? dKey : PUBLISHED_KEY;
    const result = await env.DB.prepare(SAVE).bind(target, JSON.stringify(next), PUBLISHED_KEY, pRaw, dKey, dRaw).run();
    if (result.meta.changes !== 1) return fail('App text changed. Reload and review before trying again.', 409);
    return operation === 'draft' ? out({ published: current, draft: next }) : out({ published: next, draft: saved });
  } catch {
    return fail('App text settings are temporarily unavailable', 503);
  }
}
