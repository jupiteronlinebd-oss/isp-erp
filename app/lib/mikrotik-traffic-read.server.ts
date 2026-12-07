/** Read-only traffic seam. Legacy ownership SQL stays in one place; the split
 * candidate must not be selected until binding and authorization gates pass. */
export const routerReadSenderSql=`SELECT n.id FROM network_ingest_routers n JOIN erp_mikrotik_routers r ON r.id=n.mikrotik_router_id
    JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
    WHERE r.id=? AND r.is_active=1 AND n.is_active=1
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)`;
const fresh="julianday(source_timestamp) BETWEEN julianday('now','-3 minutes') AND julianday('now') AND julianday(received_at) BETWEEN julianday('now','-3 minutes') AND julianday('now')";
function trafficQueries(db:D1Database,sender:string,args:(string|number)[]){
  return [db.prepare(`SELECT rx_bps,tx_bps,source_timestamp AS observed_at FROM network_traffic_samples WHERE router_id IN (${sender}) AND interface_name='aggregate' AND ${fresh}
      ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT 1`).bind(...args),
    db.prepare(`SELECT rx_bps,tx_bps,source_timestamp AS observed_at FROM network_traffic_samples
      WHERE router_id IN (${sender}) AND interface_name='aggregate'
      AND julianday(source_timestamp) BETWEEN julianday('now','-1 hour') AND julianday('now')
      AND rx_bps>=0 AND tx_bps>=0 ORDER BY source_timestamp DESC,id DESC LIMIT 60`).bind(...args)] as const;
}
export function prepareLegacyRouterTraffic(db:D1Database,tenant:string,id:number){
  return trafficQueries(db,routerReadSenderSql,[tenant,id]);
}

export type RouterTrafficScope={tenant:string;staffId:number;routerId:number;branchId:number|null;popId:number|null};
const key=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const same=(a:RouterTrafficScope,b:RouterTrafficScope)=>a.tenant===b.tenant&&a.staffId===b.staffId&&a.routerId===b.routerId&&a.branchId===b.branchId&&a.popId===b.popId;
/** Candidate only. authorize must recheck the current server session, graph
 * permission, collector policy, hardware access, Branch/POP and tenant scope
 * on canonical bindings, not local reference projections. Read revalidation
 * does not give cross-D1 snapshot isolation or authorize any device write. */
export async function readSplitRouterTraffic(business:D1Database,network:D1Database,bandwidth:D1Database,authorize:()=>Promise<RouterTrafficScope>){
  const scope={...await authorize()};
  if(typeof scope.tenant!=='string'||!scope.tenant.trim()||!key(scope.staffId)||!key(scope.routerId)||[scope.branchId,scope.popId].some(x=>x!==null&&!key(x)))throw Error('Invalid traffic scope');
  const senders=async()=>{
    const owner=await business.prepare('SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1').first<{tenant_id:string}>();
    if(owner?.tenant_id!==scope.tenant)throw Error('Traffic installation mismatch');
    const r=await network.prepare(`SELECT r.id,r.branch_id,r.pop_id,n.id AS sender_id FROM erp_mikrotik_routers r
      LEFT JOIN network_ingest_routers n ON n.mikrotik_router_id=r.id AND n.is_active=1
      WHERE r.id=? AND r.is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)
      ORDER BY n.id LIMIT 65`).bind(scope.routerId,scope.tenant).all<{id:number;branch_id:number|null;pop_id:number|null;sender_id:number|null}>();
    if(!r.success||!Array.isArray(r.results)||!r.results.length||r.results.length>64||r.results.some(x=>x.id!==scope.routerId||x.branch_id!==scope.branchId||x.pop_id!==scope.popId||(x.sender_id!==null&&!key(x.sender_id))))throw Error('Traffic router scope or sender bound changed');
    const ids=r.results.map(x=>x.sender_id);
    if(ids.length===1&&ids[0]===null)return '[]';
    if(ids.some(x=>x===null)||new Set(ids).size!==ids.length)throw Error('Invalid traffic sender mapping');
    return JSON.stringify(ids);
  };
  const ids=await senders();
  const [latest,history]=await bandwidth.batch([...trafficQueries(bandwidth,'SELECT CAST(value AS INTEGER) FROM json_each(?)',[ids])]);
  if(!latest?.success||!history?.success||!Array.isArray(latest.results)||!Array.isArray(history.results)||latest.results.length>1||history.results.length>60)throw Error('Incomplete traffic read');
  if(await senders()!==ids||!same(scope,await authorize()))throw Error('Traffic authorization changed');
  return {traffic:latest.results[0]??null,history:history.results.slice().reverse()};
}
