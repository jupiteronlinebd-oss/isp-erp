import type {WorkspaceTab,SyncPolicy} from "./mikrotik-workspace";
export async function deviceOverrides(db:D1Database,tenant:string,role:string):Promise<string[]>{
  const rows=await db.prepare("SELECT disabled_json FROM network_workspace_visibility WHERE tenant_id=? AND role IN ('*',?)").bind(tenant,role).all<{disabled_json:string}>();
  return [...new Set<string>(rows.results.flatMap(r=>JSON.parse(r.disabled_json)))];
}
export const tabControl=(tab:WorkspaceTab)=>"tab."+(tab==="routers"?"setup":tab);
export function effectiveRouterPolicy(p:SyncPolicy,disabled:string[]):SyncPolicy{
  return {...p,routes:p.routes.map(m=>({...m,enabled:m.enabled&&!disabled.includes("mode."+m.key)})),tabs:p.tabs.filter(t=>!disabled.includes(tabControl(t)))};
}
