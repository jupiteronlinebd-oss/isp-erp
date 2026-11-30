import type { LoaderFunctionArgs } from 'react-router';
import { getStaffSession, hasPermission, type AuthEnv } from '../lib/auth.server';
import { loader as loadBranches } from './branches';
import { loader as loadBtrc } from './btrc-dis-report';
import { loader as loadPaymentSettings } from './settings-payments';

const privateHeaders = { 'Cache-Control': 'no-store', Vary: 'Cookie, Authorization' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });
type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => Array.isArray(value)
  ? value.filter((row): row is Row => !!row && typeof row === 'object' && !Array.isArray(row)) : [];
const select = (value: unknown, keys: string[]) => rows(value).map(row =>
  Object.fromEntries(keys.map(key => [key, row[key] ?? null])));

/** Native read adapter for existing page loaders; authorization and business reads stay shared. */
export async function loader(args: LoaderFunctionArgs) {
  const { request, context } = args;
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return json({ success: false, error: 'Staff login required' }, 401);
  // These administrative pages contain organization-wide data. Do not expose
  // them to a scoped staff account, even if its permission set contains '*'.
  if (session.role !== 'admin' && session.role !== 'super_admin') {
    return json({ success: false, error: 'Administrator access required' }, 403);
  }
  const url = new URL(request.url);
  const module = url.searchParams.get('module');
  try {
    if (module === 'branches') {
      if (!hasPermission(session, 'branches.manage')) return json({ success: false, error: 'Branch management permission required' }, 403);
      const data = await loadBranches(args);
      const pops=select(data.pops,['id','pop_code','name','status','branch_id','branch_name']);
      const allowed=new Set(pops.map(p=>Number(p.id)).filter(id=>Number.isSafeInteger(id)&&id>0));
      const parents=new Map<number,number>();
      const list=[...allowed];
      try {
       for(let i=0;i<list.length;i+=75){
        const part=list.slice(i,i+75);
        const {results}=await env.DB.prepare("SELECT id,parent_pop_id FROM pops WHERE parent_pop_id IS NOT NULL AND id IN ("+part.map(()=>"?").join(",")+")").bind(...part).all<{id:number;parent_pop_id:number}>();
        for(const row of results??[])parents.set(row.id,row.parent_pop_id);
       }
      } catch(error){if(!/no such column.*parent_pop_id/i.test(String(error)))throw error;parents.clear();}
      const isParent=new Set([...parents.values()]);
      return json({ success: true,
        branches: select(data.branches, ['id', 'branch_code', 'name', 'status', 'address', 'contact_person', 'phone', 'pop_count']),
        pops:pops.map(row=>({ ...row,pop_kind:parents.has(Number(row.id))?"sub":isParent.has(Number(row.id))?"master":"pop",
          parent_pop_name:allowed.has(parents.get(Number(row.id))??0)?pops.find(parent=>Number(parent.id)===parents.get(Number(row.id)))?.name??null:null })),
      });
    }
    if (module === 'btrc') {
      if (!hasPermission(session, 'btrc.dis.view')) return json({ success: false, error: 'BTRC report permission required' }, 403);
      const rawPage = url.searchParams.get('page') || '1';
      const page = Number(rawPage);
      if (!/^\d+$/.test(rawPage) || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
        return json({ success: false, error: 'Invalid page' }, 400);
      }
      // Force the existing read loader's JSON data branch. CSV export remains
      // separate and cannot be selected through this mobile adapter.
      const reportUrl = new URL(request.url);
      reportUrl.searchParams.delete('format');
      const data = await loadBtrc({ ...args, request: new Request(reportUrl, request) });
      if (data instanceof Response) return data;
      const pageSize = 25;
      const pages = Math.max(1, Math.ceil(data.rows.length / pageSize));
      const current = Math.min(page, pages);
      return json({ success: true, month: data.month, months: data.months,
        rows: data.rows.slice((current - 1) * pageSize, current * pageSize),
        headers: data.headers, generatedAt: data.generatedAt, sessionCount: data.sessionCount,
        total: data.rows.length, page: current, pages,
      });
    }
    if (module === 'paymentSettings') {
      if (!hasPermission(session, 'payments.settlement.view') && !hasPermission(session, 'payments.settlement.settings')) {
        return json({ success: false, error: 'Payment settings permission required' }, 403);
      }
      const response = await loadPaymentSettings(args);
      if (!response.ok) return response;
      const data = await response.json() as Row;
      // A fixed allowlist ensures future web credential fields never reach native UI.
      return json({ success: true,
        modes: select(data.modes, ['gateway', 'settlement_mode', 'updated_at']),
        merchants: select(data.merchants, ['id', 'provider', 'account_name', 'branch_id', 'pop_id', 'environment', 'status']),
        scopes: select(data.scopes, ['provider', 'branch_id', 'pop_id', 'portal', 'enabled']),
        branches: select(data.branches, ['id', 'name', 'branch_code']),
        pops: select(data.pops, ['id', 'name', 'branch_id']),
      });
    }
    return json({ success: false, error: 'Unknown staff module' }, 400);
  } catch (error) {
    if (error instanceof Response) {
      return json({ success: false, error: error.status === 404 ? 'Requested report not found' : error.status === 400 ? 'Invalid module filters' : 'Unable to open this module' }, error.status);
    }
    return json({ success: false, error: 'Module data is temporarily unavailable' }, 503);
  }
}
