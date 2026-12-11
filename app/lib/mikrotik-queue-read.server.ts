/** Read-only queue boundary. Never use this to authorize or execute a command.
 * Production uses the original single-DB SQL until split binding qualification. */
export type QueueReadScope = {tenant: string; routerId: number; branchId: number | null; popId: number | null; head: boolean};
const pageValid=(page:number)=>Number.isSafeInteger(page)&&page>=0&&page<=1000000;
const keyValid=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const sameScope=(a:QueueReadScope,b:QueueReadScope)=>a.tenant===b.tenant&&a.routerId===b.routerId&&a.branchId===b.branchId&&a.popId===b.popId&&a.head===b.head;
export async function readWorkspaceQueue(db:D1Database,tenant:string,id:number,head:boolean,page:number){
  return (await db.prepare(`SELECT q.id,q.operation AS name,q.status,q.attempt_count,q.requested_at,q.last_error
    FROM mikrotik_task_queue q JOIN customers c ON c.id=q.customer_id JOIN erp_mikrotik_routers r ON r.id=? JOIN reseller_wallet_installation i ON i.tenant_id=?
    WHERE q.tenant_id=i.tenant_id AND q.router_id=r.id AND (?=1 OR (c.branch_id IS r.branch_id AND (r.pop_id IS NULL OR c.pop_id IS r.pop_id))) ORDER BY q.id DESC LIMIT 251 OFFSET ?`).bind(id,tenant,Number(head),page*250).all()).results;
}

/** Explicit candidate split path. authorize must re-run current server-side
 * installation, actor, hardware, branch/POP and router ownership checks on
 * canonical bindings (not key projections). Neither binding is chosen here.
 * Cross-D1 reads are not atomic: revalidation narrows races but is not a
 * replacement for the final authorization/cutover contract. No write path. */
export async function readSplitWorkspaceQueue(business:D1Database,network:D1Database,authorize:()=>Promise<QueueReadScope>,page:number){
  if(!pageValid(page))throw Error('Invalid queue page');
  const scope=await authorize();
  if(typeof scope.tenant!=='string'||!scope.tenant.trim()||!keyValid(scope.routerId)||typeof scope.head!=='boolean'||[scope.branchId,scope.popId].some(x=>x!==null&&!keyValid(x)))throw Error('Invalid queue scope');
  const owner=async()=>{
    const row=await business.prepare('SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1').first<{tenant_id:string}>();
    if(row?.tenant_id!==scope.tenant)throw Error('Queue installation mismatch');
  };
  const currentRouter=async()=>{
    const r=await network.prepare(`SELECT id,branch_id,pop_id FROM erp_mikrotik_routers r WHERE id=? AND is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)`).bind(scope.routerId,scope.tenant).first<{id:number;branch_id:number|null;pop_id:number|null}>();
    if(!r||r.id!==scope.routerId||r.branch_id!==scope.branchId||r.pop_id!==scope.popId)throw Error('Queue router scope changed');
  };
  // The legacy view joins all existing customers, including historical ones.
  // Preserve its exact branch/POP predicate and its head-admin semantics.
  const eligible=async()=>{
    const r=await business.prepare(`SELECT id FROM customers WHERE (?=1 OR (branch_id IS ? AND (? IS NULL OR pop_id IS ?))) ORDER BY id LIMIT 20001`).bind(Number(scope.head),scope.branchId,scope.popId,scope.popId).all<{id:number}>();
    if(!r.success||!Array.isArray(r.results)||r.results.length>20000||r.results.some(x=>!keyValid(x.id)))throw Error('Queue customer scope exceeds verified bound');
    const encoded=JSON.stringify(r.results.map(x=>x.id));
    // D1 has a bounded statement/parameter size. Do not silently truncate.
    if(new TextEncoder().encode(encoded).length>80000)throw Error('Queue customer scope exceeds byte bound');
    return encoded;
  };
  await owner();await currentRouter();
  const ids=await eligible();
  const r=await network.prepare(`SELECT q.id,q.customer_id,q.operation AS name,CASE WHEN x.command_id IS NOT NULL THEN 'cancelled' ELSE q.status END AS status,q.attempt_count,q.requested_at,q.last_error
    FROM mikrotik_agent_commands q LEFT JOIN mikrotik_sync_cancellations x ON x.tenant_id=? AND x.router_id=q.router_id AND x.command_id=q.id
    WHERE q.router_id=? AND q.customer_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?)) ORDER BY q.id DESC LIMIT 251 OFFSET ?`).bind(scope.tenant,scope.routerId,ids,page*250).all<Record<string,unknown>>();
  if(!r.success||!Array.isArray(r.results)||r.results.length>251)throw Error('Incomplete queue read');
  const allowed=new Set<number>(JSON.parse(ids));
  if(r.results.some(x=>!keyValid(x.id)||!keyValid(x.customer_id)||!allowed.has(x.customer_id)))throw Error('Queue response scope mismatch');
  await owner();await currentRouter();
  if(await eligible()!==ids||!sameScope(scope,await authorize()))throw Error('Queue authorization changed');
  return r.results.map(({customer_id: _customerId,...row})=>row);
}
