import type { LoaderFunctionArgs } from "react-router";
import { Form, Link, redirect, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { useContext, useEffect } from "react";
import { translateText } from "../locales";
import { UiLanguageContext } from "../lib/ui-language-context";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { loadClientNetworkObservations, type ClientNetworkObservation } from "../lib/online-client-monitoring.server";
import { columnNames } from "../lib/list-layout";
import { readListLayout } from "../lib/list-layout.server";
import { mergeTable, tableSettings } from "../lib/ui-table.server";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import { ClientNetworkDetails, ClientRemoteIpLink, ClientTrafficSparkline } from "../components/ClientNetworkDetails";
import { BrandIcon } from "../components/BrandIcon";
import { BillingStatusAction } from "../components/BillingStatusAction";
import "../styles/client-roster.css";

type Option={id:number;name:string;parent_id?:number|null};
type Client={
 id:number;name:string;phone:string|null;client_code:string|null;username:string|null;
 server_name:string|null;protocol_type:string|null;connection_type:string|null;
 mikrotik_profile:string|null;zone_name:string|null;sub_zone_name:string|null;
 box_name:string|null;package_name:string|null;live_status:string;
 last_checked_at:string|null;online_since:string|null;offline_since:string|null;olt_name?:string|null;
 payment_status?:"paid"|"partial"|"unpaid"|"no-invoice";due?:number;received?:number;
 network?:ClientNetworkObservation;
};
const live="CASE WHEN julianday(ccs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now') AND ccs.connection_status IN ('online','offline') THEN ccs.connection_status ELSE 'unknown' END";
const cleanId=(v:string)=>/^[1-9]\d{0,9}$/.test(v)&&Number.isSafeInteger(Number(v));

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv, db=env.DB;
 const session=await getStaffSession(env,request);
 if(!session)throw redirect("/login");
 const admin=session.role==="admin"||session.role==="super_admin";
 if(!admin&&!hasPermission(session,"customers.view")&&!hasPermission(session,"customers.list"))
   throw new Response("Customer monitoring view permission required",{status:403});
 const canOlt=admin||hasPermission(session,"network.olt.view");
 const canAccounting=admin||hasPermission(session,"btrc.accounting.view");
 const canNetworkDetails=admin||(hasPermission(session,"customers.view")&&hasPermission(session,"network.nms.view"));
 const canInternet=admin||(hasPermission(session,"customers.update")&&hasPermission(session,"network.mikrotik.manage"));
 const canViewPayments=hasPermission(session,"payments.view");
 const canEditPayment=canViewPayments&&(hasPermission(session,"payments.remarks.edit")||hasPermission(session,"payments.assign_receiver"));
 let canViewBillingStatus=false,canPay=false;
 if(hasPermission(session,"billing.view")||canViewPayments){
  // Monitoring must not become an alternate way to read a field denied on the
  // source lists, including published UI resource permissions.
  const layouts=await Promise.all((["clients","billing"] as const).map(async list=>({list,
   layout:await mergeTable(db,list,await readListLayout(db,list),await tableSettings(db,list))})));
  const permitted=(permission:string|undefined)=>!permission||hasPermission(session,permission);
  canViewBillingStatus=layouts.every(({list,layout})=>["Due","Received","B.Status"].every(label=>{
   const field=layout.items.find(item=>item.id==="c"+columnNames[list].indexOf(label));
   return !field||(permitted(field.permission)&&permitted(field.resourcePermission));
  }));
  canPay=canViewBillingStatus&&canViewPayments&&hasPermission(session,"payments.create")&&layouts.every(({layout})=>{
   const action=layout.items.find(item=>item.id==="receive");
   return Boolean(action?.enabled&&permitted(action.permission)&&permitted(action.resourcePermission));
  });
 }
 const scope=admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL,scopeArgs=admin?[]:[session.staffId];
 const customerFrom=" FROM customers c LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'";
 const visibleCustomers=" WHERE c.archived_at IS NULL"+scope;
 const url=new URL(request.url);
 const val=(key:string,max=100)=>String(url.searchParams.get(key)||"").trim().slice(0,max);
 const f={q:val("q",80),server:val("server"),protocol:val("protocol"),status:val("status",12),
          zone:val("zone",12),sub_zone:val("sub_zone",12),box:val("box",12),
          connection_type:val("connection_type"),olt:val("olt",12)};
 if(!["","online","offline","unknown"].includes(f.status))f.status="";
 const pageRaw=Number(val("page",8)||"1"),page=Number.isSafeInteger(pageRaw)?Math.max(1,Math.min(100000,pageRaw)):1;
 const [oltsR,zonesR,subZonesR,boxesR,serversR,protocolsR,typesR]=await Promise.all([
  canOlt?db.prepare("SELECT d.id,d.name FROM network_devices d WHERE (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) ORDER BY d.name LIMIT 300").bind(admin?1:0,session.staffId).all<Option>():Promise.resolve({results:[] as Option[]}),
  db.prepare("SELECT DISTINCT z.id,z.name"+customerFrom+visibleCustomers+" AND z.status='active' ORDER BY z.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT sz.id,sz.name,sz.parent_id"+customerFrom+visibleCustomers+" AND sz.status='active' ORDER BY sz.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT b.id,b.name,b.parent_id"+customerFrom+visibleCustomers+" AND b.status='active' ORDER BY b.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT c.server_name AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.server_name,''))<>'' ORDER BY value LIMIT 200").bind(...scopeArgs).all<{value:string}>(),
  db.prepare("SELECT DISTINCT c.protocol_type AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.protocol_type,''))<>'' ORDER BY value LIMIT 50").bind(...scopeArgs).all<{value:string}>(),
  db.prepare("SELECT DISTINCT c.connection_type AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.connection_type,''))<>'' ORDER BY value LIMIT 100").bind(...scopeArgs).all<{value:string}>()
 ]);
 const olts=oltsR.results||[];
 if(f.olt&&(!canOlt||!cleanId(f.olt)||!olts.some(o=>o.id===Number(f.olt))))
   throw new Response("OLT not accessible",{status:403});
 for(const k of ["zone","sub_zone","box"] as const)if(f[k]&&!cleanId(f[k]))throw new Response("Invalid location filter",{status:400});
 const conditions=["c.archived_at IS NULL",...(admin?[]:[STAFF_CUSTOMER_SCOPE_SQL])],args:(string|number)[]=[...scopeArgs];
 for(const [key,col] of [["server","c.server_name"],["protocol","c.protocol_type"],["connection_type","c.connection_type"],["zone","z.id"],["sub_zone","sz.id"],["box","b.id"]] as const){
  if(!f[key])continue;
  conditions.push(col+"=?");
  args.push(["zone","sub_zone","box"].includes(key)?Number(f[key]):f[key]);
 }
 if(f.olt){conditions.push("EXISTS(SELECT 1 FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id WHERE pc.customer_id=c.id AND p.device_id=?)");args.push(Number(f.olt));}
 if(f.q){const term="%"+f.q+"%";conditions.push("(c.name LIKE ? OR c.client_code LIKE ? OR c.username LIKE ? OR c.phone LIKE ?)");args.push(term,term,term,term);}
 const from=" FROM customers c LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'";
 const where=" WHERE "+conditions.join(" AND ");
 const summary=await db.prepare("SELECT COUNT(*) AS total,SUM(CASE WHEN "+live+"='online' THEN 1 ELSE 0 END) AS online,SUM(CASE WHEN "+live+"='offline' THEN 1 ELSE 0 END) AS offline,SUM(CASE WHEN "+live+"='unknown' THEN 1 ELSE 0 END) AS unknown"+from+where).bind(...args).first<{total:number;online:number;offline:number;unknown:number}>();
 const stats={total:Number(summary?.total||0),online:Number(summary?.online||0),offline:Number(summary?.offline||0),unknown:Number(summary?.unknown||0)};
 const matching=f.status?stats[f.status as "online"|"offline"|"unknown"]:stats.total;
 const totalPages=Math.max(1,Math.ceil(matching/100)),currentPage=Math.min(page,totalPages);
 const result=await db.prepare("SELECT c.id,c.name,c.phone,c.client_code,c.username,c.server_name,c.protocol_type,c.connection_type,c.mikrotik_profile,pkg.name AS package_name,b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name,"+live+" AS live_status,ccs.last_checked_at,ccs.online_since,ccs.offline_since"+from+" LEFT JOIN packages pkg ON pkg.id=c.package_id"+where+(f.status?" AND "+live+"=?":"")+" ORDER BY c.id DESC LIMIT 100 OFFSET ?").bind(...args,...(f.status?[f.status]:[]),(currentPage-1)*100).all<Client>();
 const clients=result.results||[];
 if(canViewBillingStatus&&clients.length){
  // Only enrich this already scoped page. Recheck scope in the same statement
  // and join payments by both invoice and customer so a mismatched legacy entry
  // cannot change another subscriber's balance. Pending payments never settle it.
  for(let offset=0;offset<clients.length;offset+=90){
   const batch=clients.slice(offset,offset+90),ids=batch.map(client=>client.id);
   type PaymentSummary={id:number;due:number;received:number;payment_status:NonNullable<Client["payment_status"]>};
   const balances=await db.prepare(`WITH scoped_clients AS (
    SELECT c.id FROM customers c WHERE c.archived_at IS NULL AND c.id IN (${ids.map(()=>"?").join(",")})${scope}
   ), invoice_balances AS (
    SELECT i.customer_id,i.id,i.status,ROUND(i.amount*100) AS amount_cents,
     COALESCE(SUM(ROUND(py.amount*100)+ROUND(COALESCE(py.discount_amount,0)*100)),0) AS settled_cents,
     COALESCE(SUM(ROUND(py.amount*100)+ROUND(COALESCE(py.advance_amount,0)*100)),0) AS received_cents
    FROM invoices i JOIN scoped_clients scoped ON scoped.id=i.customer_id
    LEFT JOIN payments py ON py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'
    WHERE i.archived_at IS NULL AND i.status IN ('paid','unpaid','partial','overdue')
    GROUP BY i.id,i.customer_id,i.status,i.amount
   ), customer_balances AS (
    SELECT scoped.id,
     COALESCE(SUM(CASE WHEN invoice.status IN ('unpaid','partial','overdue') THEN MAX(invoice.amount_cents-invoice.settled_cents,0) ELSE 0 END),0) AS due_cents,
     COALESCE(SUM(invoice.received_cents),0) AS received_cents,
     COUNT(CASE WHEN invoice.status='paid' OR invoice.amount_cents>0 THEN 1 END) AS billable_count,
     MAX(CASE WHEN invoice.status IN ('unpaid','partial','overdue') AND invoice.settled_cents>0 AND invoice.amount_cents>invoice.settled_cents THEN 1 ELSE 0 END) AS partly_settled
    FROM scoped_clients scoped LEFT JOIN invoice_balances invoice ON invoice.customer_id=scoped.id GROUP BY scoped.id
   ) SELECT id,due_cents/100.0 AS due,received_cents/100.0 AS received,
    CASE WHEN partly_settled=1 THEN 'partial' WHEN due_cents>0 THEN 'unpaid'
     WHEN billable_count>0 THEN 'paid' ELSE 'no-invoice' END AS payment_status
   FROM customer_balances`).bind(...ids,...scopeArgs).all<PaymentSummary>();
   const byId=new Map<number,PaymentSummary>((balances.results||[]).map((row:PaymentSummary)=>[row.id,row]));
   for(const client of batch){const balance=byId.get(client.id);if(balance){client.due=balance.due;client.received=balance.received;client.payment_status=balance.payment_status;}}
  }
 }
 const network=await loadClientNetworkObservations(db,clients.map(c=>c.id),{staffId:session.staffId,allBranches:admin},admin,Date.now(),true);
 for(const client of clients)client.network=network.observations.get(client.id);
 if(canOlt&&clients.length&&olts.length){
  const ids=clients.map(c=>c.id),lookup=new Map<number,string>();
  for(let offset=0;offset<ids.length;offset+=90){
   const batch=ids.slice(offset,offset+90);
   const mapped=await db.prepare("SELECT pc.customer_id,MIN(p.device_id) AS device_id FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id JOIN network_devices d ON d.id=p.device_id WHERE pc.customer_id IN ("+batch.map(()=>"?").join(",")+") AND (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) "+(f.olt?" AND p.device_id=? ":"")+"GROUP BY pc.customer_id").bind(...batch,admin?1:0,session.staffId,...(f.olt?[Number(f.olt)]:[])).all<{customer_id:number;device_id:number}>();
   for(const row of mapped.results||[])lookup.set(row.customer_id,olts.find(d=>d.id===row.device_id)?.name||"—");
  }
  for(const c of clients)c.olt_name=lookup.get(c.id)||null;
 }
 return {clients,stats,options:{olts,zones:zonesR.results||[],subZones:subZonesR.results||[],boxes:boxesR.results||[],servers:(serversR.results||[]).map(o=>o.value),protocols:(protocolsR.results||[]).map(o=>o.value),types:(typesR.results||[]).map(o=>o.value)},
         f,matching,currentPage,totalPages,canOlt,canAccounting,canInternet,canNetworkDetails,canViewBillingStatus,canPay,canViewPayments,canEditPayment,canViewAllocatedIp:admin,availability:network.availability};
}
function bd(v:string|null){
 if(!v)return "—";
 const n=v.replace(" ","T"),d=new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(n)?n:n+"Z");
 return Number.isFinite(d.getTime())?d.toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hour12:false}):"—";
}
function duration(v:string|null,status:string){
 if(!v||status==="unknown")return "—";
 const iso=v.replace(" ","T"),d=new Date(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso)?iso:iso+"Z");
 if(!Number.isFinite(d.getTime()))return "—";
 const s=Math.max(0,Math.floor((Date.now()-d.getTime())/1000)),days=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);
 const hh=String(h).padStart(2,"0"),mm=String(m).padStart(2,"0"),ss=String(s%60).padStart(2,"0");
 return days>0?days+"d "+hh+":"+mm+":"+ss:hh+":"+mm+":"+ss;
}
const monitoringStyles=`
.ocm-page{--ocm-paper:var(--jos-chrome-surface,var(--jos-paper,#fff));--ocm-soft:var(--jos-chrome-soft,var(--jos-nav,#f5f7fb));--ocm-ink:var(--jos-chrome-ink,var(--jos-ink,#24334a));--ocm-muted:var(--jos-chrome-muted,var(--jos-muted,#56667d));--ocm-line:var(--jos-chrome-line,var(--jos-line,#d7ddeb));--ocm-accent:var(--jos-chrome-accent,var(--jos-plum,#8c258e));--ocm-cyan:var(--jos-chrome-focus,var(--jos-cyan,#0098d2));--ocm-selected:var(--jos-nav-active,#f0e2ef);--ocm-selected-ink:var(--jos-nav-current,#632567);max-width:1600px;min-width:0;margin:0 auto;display:grid;gap:16px;color:var(--ocm-ink);font-size:14px;line-height:1.45}
.ocm-page *{box-sizing:border-box}.ocm-page :is(h1,h2,p,dl){margin:0}.ocm-page a{text-decoration:none}.ocm-page a:hover{text-decoration:underline}.ocm-muted{color:var(--ocm-muted)}
.ocm-heading{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}.ocm-heading h1{font-size:clamp(22px,3vw,30px);line-height:1.2;margin:4px 0 8px;font-weight:800}.ocm-eyebrow{font-size:12px;color:var(--ocm-muted)}.ocm-live-note{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--ocm-muted)}.ocm-live-note:before{content:"";width:7px;height:7px;border-radius:50%;background:var(--ocm-cyan);flex:none}
.ocm-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.ocm-page .ocm-btn{display:inline-flex;justify-content:center;align-items:center;gap:7px;min-height:44px;padding:9px 14px;border:1px solid var(--ocm-line);border-radius:10px;background:var(--ocm-paper);color:var(--ocm-ink);font-family:inherit;font-size:13px;line-height:1.3;font-weight:700;cursor:pointer;text-align:center;text-decoration:none}.ocm-page .ocm-btn-primary{background:var(--jos-chrome-selected,linear-gradient(105deg,#8c258e,#006b96));color:var(--jos-chrome-selected-text,#fff);border-color:transparent}.ocm-page .ocm-btn:disabled{opacity:.65;cursor:wait}.ocm-page :is(a,button,summary,input,select):focus-visible{outline:2px solid var(--ocm-cyan);outline-offset:3px}
.ocm-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}.ocm-stat{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0;padding:15px 17px;border:1px solid var(--ocm-line);border-radius:13px;background:var(--ocm-paper);color:var(--ocm-ink);min-height:84px;position:relative}.ocm-stat[aria-current=page]{background:var(--ocm-selected);border-color:var(--ocm-accent);box-shadow:inset 0 -3px var(--ocm-accent)}.ocm-stat-label{display:flex;align-items:center;gap:7px;min-width:0;font-weight:650;font-size:13px}.ocm-stat-dot{width:8px;height:8px;flex:none;border-radius:50%;background:var(--ocm-accent)}.ocm-stat[data-status=online] .ocm-stat-dot{background:#16805a}.ocm-stat[data-status=offline] .ocm-stat-dot{background:#c34b65}.ocm-stat[data-status=unknown] .ocm-stat-dot{background:#a46c16}.ocm-stat strong{font-size:30px;line-height:1;font-variant-numeric:tabular-nums}
.ocm-results{overflow:visible!important}.ocm-results>.client-roster-wrap{border:0!important}.ocm-panel{border:1px solid var(--ocm-line);border-radius:14px;background:var(--ocm-paper);min-width:0;overflow:hidden}.ocm-filter-form{padding:16px;display:grid;gap:14px}.ocm-quick-filters{display:grid;grid-template-columns:minmax(0,1fr) minmax(140px,200px) auto;align-items:end;gap:12px}.ocm-field{display:grid;gap:6px;min-width:0;font-size:12px;font-weight:700;color:var(--ocm-muted)}.ocm-page .ocm-input{font-family:inherit;font-size:14px;line-height:1.4;font-weight:400;width:100%;min-width:0;min-height:44px;padding:10px 12px;border:1px solid var(--ocm-line);border-radius:9px;background:var(--ocm-paper);color:var(--ocm-ink)}.ocm-page .ocm-input::placeholder{color:var(--ocm-muted);opacity:1;font-weight:400}.ocm-filter-tools{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;border-top:1px solid var(--ocm-line);padding-top:9px}.ocm-filter-tools>a{color:var(--ocm-muted);font-size:13px;min-height:44px;display:inline-flex;align-items:center;padding:5px 8px}.ocm-advanced{min-width:0;flex:1}.ocm-advanced[open]{flex-basis:100%}.ocm-advanced>summary{font-weight:700;font-size:13px;min-height:44px;cursor:pointer;color:var(--ocm-selected-ink);display:flex;align-items:center;gap:8px;list-style:none}.ocm-advanced>summary::-webkit-details-marker{display:none}.ocm-advanced>summary:before{content:"+";font-size:19px;line-height:1;width:15px}.ocm-advanced[open]>summary:before{content:"−"}.ocm-filter-count{background:var(--ocm-selected);color:var(--ocm-selected-ink);border-radius:12px;min-width:22px;text-align:center;padding:1px 6px;font-size:12px}.ocm-filter-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:8px;padding-bottom:6px}.ocm-active-filters{display:flex;gap:7px;flex-wrap:wrap;margin-top:8px}.ocm-active-filters a{display:inline-flex;align-items:center;gap:10px;min-height:36px;padding:6px 10px;font-size:12px;border:1px solid var(--ocm-line);border-radius:8px;background:var(--ocm-soft);color:var(--ocm-ink);max-width:100%;overflow-wrap:anywhere}.ocm-active-filters a>span:last-child{font-size:17px}
.ocm-result-heading{padding:15px 17px;display:flex;justify-content:space-between;align-items:center;gap:10px;border-bottom:1px solid var(--ocm-line)}.ocm-result-heading h2{font-size:16px}.ocm-result-heading p{font-size:12px;color:var(--ocm-muted);margin-top:2px}.ocm-result-heading .ocm-muted{font-size:12px;text-align:right}
.ocm-traffic-meta{display:flex;align-items:center;flex-wrap:wrap;gap:2px 8px}.ocm-traffic-meta .ocm-observation{flex:1 1 90px;margin-top:0}.ocm-traffic-meta .client-network-details{flex:0 1 auto}
.ocm-phone{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.ocm-whatsapp{display:inline-flex;align-items:center;justify-content:center;min-width:18px;min-height:18px}.ocm-identity{display:grid;gap:3px;min-width:0}.ocm-identity>a{font-size:12px;font-weight:750;color:var(--jos-action,#006785);overflow-wrap:anywhere}.ocm-identity small{font-size:10px;color:var(--ocm-muted);overflow-wrap:anywhere}.ocm-status{display:inline-flex;align-items:center;gap:5px;max-width:100%;font-size:11px;line-height:1.3;font-weight:750;border-radius:20px;padding:6px 9px;background:var(--ocm-soft);color:var(--ocm-muted);white-space:nowrap}.ocm-status:before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}.ocm-status[data-status=online]{color:#11613f;background:#e2f5eb}.ocm-status[data-status=offline]{color:#a22944;background:#fce9ee}.ocm-status[data-status=unknown]{color:#845815;background:#fbf1dd}.j-shell[data-theme=dark] .ocm-status[data-status=online]{color:#9ae7c1;background:#173f35}.j-shell[data-theme=dark] .ocm-status[data-status=offline]{color:#ffb4c6;background:#482b3b}.j-shell[data-theme=dark] .ocm-status[data-status=unknown]{color:#efd08d;background:#413824}.ocm-meta{display:grid;gap:3px;font-size:10px;color:var(--ocm-muted);margin-top:6px}.ocm-rate{display:flex;justify-content:space-between;gap:9px;font-size:10px;line-height:1.6}.ocm-rate strong{font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--ocm-ink)}.ocm-down{color:var(--jos-action,#006785)}.ocm-up{color:var(--ocm-accent)}.ocm-observation{margin-top:3px;font-size:10px;color:var(--ocm-muted);line-height:1.45}.ocm-monitor-link{display:inline-flex;align-items:center;justify-content:center;min-height:28px;font-size:11px;font-weight:750;color:var(--jos-action,#006785);gap:6px}.ocm-details{min-width:0}.ocm-details>summary{cursor:pointer;min-height:28px;display:flex;align-items:center;gap:6px;font-size:12px;color:var(--ocm-muted);list-style:none}.ocm-details>summary::-webkit-details-marker{display:none}.ocm-details>summary:after{content:"⌄";font-size:16px}.ocm-details[open]>summary:after{content:"⌃"}.ocm-detail-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:9px;margin:4px 0 9px}.ocm-detail-grid>div{min-width:0}.ocm-detail-grid dt{color:var(--ocm-muted);font-size:11px;font-weight:600}.ocm-detail-grid dd{margin:2px 0 0;overflow-wrap:anywhere;font-size:12px}.ocm-detail-grid small{display:block;color:var(--ocm-muted);font-size:11px;margin-top:3px}
.ocm-empty{padding:28px 16px;text-align:center;color:var(--ocm-muted);font-size:14px}.ocm-pagination{padding:12px 16px;display:flex;justify-content:space-between;align-items:center;gap:10px;border-top:1px solid var(--ocm-line);font-size:12px;color:var(--ocm-muted)}.ocm-source{padding:2px 14px;border:1px solid var(--ocm-line);border-radius:10px;color:var(--ocm-muted);font-size:12px;background:var(--ocm-paper)}.ocm-source>summary{cursor:pointer;min-height:44px;display:flex;align-items:center;gap:8px;font-weight:650}.ocm-source>summary:after{content:"⌄";margin-left:auto}.ocm-source[open]>summary:after{content:"⌃"}.ocm-source>div{padding:2px 0 12px;display:grid;gap:10px}.ocm-source a{color:var(--jos-action,#006785);text-decoration:underline}.ocm-notice{padding:10px 14px;border:1px solid var(--ocm-line);border-radius:10px;background:var(--ocm-soft);color:var(--ocm-muted);font-size:13px}
@media(max-width:1000px){.ocm-filter-grid{grid-template-columns:repeat(3,minmax(0,1fr))}.ocm-stats{gap:9px}.ocm-stat{padding:14px}.ocm-stat-label{font-size:12px}.ocm-stat strong{font-size:27px}}
@media(max-width:600px){.ocm-page{gap:12px}.ocm-heading{gap:12px}.ocm-heading h1{font-size:23px}.ocm-heading>.ocm-actions{width:100%;justify-content:flex-end}.ocm-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.ocm-stat{min-height:76px;padding:12px}.ocm-stat strong{font-size:28px}.ocm-stat-label{font-size:12px;gap:6px}.ocm-filter-form{padding:12px;gap:10px}.ocm-quick-filters{grid-template-columns:minmax(0,1fr) auto;gap:10px}.ocm-search-field{grid-column:1/-1}.ocm-quick-filters>.ocm-btn{align-self:end}.ocm-filter-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.ocm-filter-tools{padding-top:5px}.ocm-advanced{flex:1 1 100%}.ocm-filter-tools>a{margin-left:auto}.ocm-filter-tools:has(.ocm-advanced:not([open])) .ocm-advanced{flex:1}.ocm-page .ocm-input{font-size:16px}.ocm-result-heading{padding:13px 14px}.ocm-result-heading>.ocm-muted{max-width:105px}.ocm-page .ocm-identity>a{font-size:14px}.ocm-pagination{padding:12px;flex-wrap:wrap}.ocm-detail-grid dd{font-size:13px}.ocm-source{font-size:12px}}
@media(prefers-reduced-motion:reduce){.ocm-page *{scroll-behavior:auto}}
`;
export default function OnlineClientMonitoring(){
 const language=useContext(UiLanguageContext);
 const tr=(text:string)=>translateText(text,language);
 const {clients,stats,options,f,matching,currentPage,totalPages,canOlt,canAccounting,canInternet,canNetworkDetails,canViewBillingStatus,canPay,canViewPayments,canEditPayment,canViewAllocatedIp,availability}=useLoaderData<typeof loader>();
 const revalidator=useRevalidator();
 const navigation=useNavigation();
 useEffect(()=>{
   let stopped=false,inFlight=false;
   const refresh=async()=>{
     if(stopped||document.visibilityState!=="visible"||revalidator.state!=="idle"||navigation.state!=="idle"||inFlight)return;
     inFlight=true;
     try{await revalidator.revalidate();}catch{/* React Router owns loader error presentation. */}
     finally{inFlight=false;}
   };
   const timer=window.setInterval(()=>{void refresh();},30_000);
   document.addEventListener("visibilitychange",refresh);
   return()=>{stopped=true;window.clearInterval(timer);document.removeEventListener("visibilitychange",refresh);};
 },[revalidator,navigation.state]);
 const ipState=(value:ClientNetworkObservation["ip_state"]|undefined)=>tr(value==="live"?"Fresh PPPoE sample":value==="stale"?"Stale accounting":value==="ambiguous"?"Multiple active sessions":value==="offline"?"Session no longer current":value==="unavailable"?"Accounting unavailable":"Waiting for accounting");
 const rate=(value:number|null|undefined)=>value===null||value===undefined?"—":(value/1_000_000).toLocaleString("en-BD",{maximumFractionDigits:3})+" Mbps";
 const pageLink=(page:number,status=f.status)=>{const p=new URLSearchParams();
   for(const [k,v] of Object.entries(f))if(v&&k!=="status")p.set(k,v);
   if(status)p.set("status",status);p.set("page",String(page));return "/network/online-clients?"+p.toString();};
 const select=(name:string,values:{value:string;label:string}[],all:string,translateValues=false)=><select name={name} className="ocm-input" defaultValue={String(f[name as keyof typeof f]||"")} key={name+":"+f[name as keyof typeof f]}>
   <option value="">{tr(all)}</option>{values.map(v=><option key={v.value} value={v.value}>{translateValues?tr(v.label):v.label}</option>)}
 </select>;
 const nameOpt=(items:Option[])=>items.map(i=>({value:String(i.id),label:i.name}));
 const stringOpt=(items:string[])=>items.map(i=>({value:i,label:i}));
 const advancedFields=[
   {name:"server",label:"Server",values:stringOpt(options.servers),all:"All Servers"},
   {name:"protocol",label:"PROTOCOL",values:stringOpt(options.protocols),all:"All Protocols"},
   {name:"zone",label:"ZONE",values:nameOpt(options.zones),all:"All Zones"},
   {name:"sub_zone",label:"SUB ZONE",values:nameOpt(options.subZones),all:"All Sub Zones"},
   {name:"box",label:"BOX",values:nameOpt(options.boxes),all:"All Boxes"},
   {name:"connection_type",label:"CONNECTION TYPE",values:stringOpt(options.types),all:"All Connection Types"},
   ...(canOlt?[{name:"olt",label:"OLT",values:nameOpt(options.olts),all:"All OLTs"}]:[])
 ];
 const activeAdvanced=advancedFields.filter(field=>f[field.name as keyof typeof f]);
 const removeFilter=(name:string)=>{const p=new URLSearchParams();for(const [key,value] of Object.entries(f))if(value&&key!==name)p.set(key,value);return "/network/online-clients"+(p.size?"?"+p.toString():"");};
 const statusBadge=(client:Client)=><span className="ocm-status" data-status={client.live_status}>{tr(client.live_status==="online"?"Online":client.live_status==="offline"?"Offline":"Unknown")}</span>;
 const identity=(client:Client)=><div className="roster-identity"><span className="roster-avatar" aria-hidden="true">{String(client.name||"C").trim().split(/\s+/).slice(0,2).map(word=>word[0]).join("").toUpperCase()}<span className={"roster-presence-dot "+client.live_status}/></span><div className="ocm-identity"><Link className="roster-name" to={"/customers/"+client.id}>{client.name}</Link><small>{tr("PPPoE")}: <ClientRemoteIpLink ip={client.network?.live_pppoe_ip} state={client.network?.ip_state}>{client.username||"—"}</ClientRemoteIpLink></small><small>{tr("Customer Code")}: {client.client_code||"—"}</small></div></div>;
 const sampleNote=(client:Client)=>client.network?.rate_sampled_at
   ?tr("Traffic updated {time}").replace("{time}",bd(client.network.rate_sampled_at))
   :tr(client.network?.ip_state==="stale"?"Traffic sample is old":client.network?.ip_state==="live"?"Waiting for speed samples":"No current traffic sample")+(client.network?.ip_state==="stale"&&client.network.ip_checked_at?" · "+bd(client.network.ip_checked_at):"");
 const clientDetails=(client:Client)=><details className="ocm-details" data-erp-style="item:client-monitoring-details">
   <summary>{tr("Details")}</summary>
   <dl className="ocm-detail-grid">
    <div><dt>{tr("Phone")}</dt><dd>{client.phone||"—"}</dd></div>
    <div><dt>{tr("Code / PPPoE")}</dt><dd>{client.client_code||"—"} / {client.username||"—"}</dd></div>
    <div><dt>{tr("Zone / Sub Zone / Box")}</dt><dd>{[client.zone_name,client.sub_zone_name,client.box_name].filter(Boolean).join(" / ")||"—"}</dd></div>
    <div><dt>{tr("Server / Protocol")}</dt><dd>{[client.server_name,client.protocol_type].filter(Boolean).join(" / ")||"—"}</dd></div>
    <div><dt>{tr("Connection Type")}</dt><dd>{client.connection_type||"—"}</dd></div>
    {canOlt&&<div><dt>{tr("OLT Mapping")}</dt><dd>{client.olt_name||tr("Unmapped")}</dd></div>}
    <div><dt>{tr("Last Checked")}</dt><dd>{bd(client.last_checked_at)}</dd></div>
    <div><dt>{tr(client.live_status==="online"?"Online duration":client.live_status==="offline"?"Offline duration":"Duration")}</dt><dd>{duration(client.live_status==="online"?client.online_since:client.offline_since,client.live_status)}</dd></div>
    <div><dt>{tr("Live PPPoE IP")}</dt><dd>{client.network?.live_pppoe_ip||"—"}<small>{ipState(client.network?.ip_state)} · {bd(client.network?.ip_checked_at||null)}</small></dd></div>
    {canViewAllocatedIp&&<div data-erp-style="item:client-saved-ip"><dt>{tr("Saved allocation")}</dt><dd>{client.network?.allocated_ip||"—"}<small>{tr(availability.allocations?"Saved allocation, not live IP":"Saved allocation unavailable")}</small></dd></div>}
   </dl>
 </details>;
 const monitoringLink=(client:Client)=><Link className="ocm-monitor-link" data-menu-key="client-monitoring-profile" to={"/customers/"+client.id+"?tab=monitoring#customer-profile-monitoring"}>{tr("Monitoring")} <span aria-hidden="true">↗</span></Link>;
 return <div className="ocm-page" data-erp-style="item:network-online-clients">
  <style>{monitoringStyles}</style>
  <header className="ocm-heading">
   <div><div className="ocm-eyebrow">{tr("Network / Client Monitoring")}</div><h1>{tr("Online Clients Monitoring")}</h1><p className="ocm-live-note">{tr("Auto-refresh every 30 seconds")}</p></div>
   <div className="ocm-actions">{canOlt&&<Link data-menu-key="client-monitoring-olt" className="ocm-btn" to="/network/olt-dashboard">{tr("OLT Dashboard")}</Link>}<button data-erp-style="item:client-monitoring-refresh" className="ocm-btn ocm-btn-primary" onClick={()=>revalidator.revalidate()} disabled={revalidator.state!=="idle"||navigation.state!=="idle"} type="button">{revalidator.state==="idle"?tr("↻ Refresh"):tr("Refreshing…")}</button></div>
  </header>
  <nav className="ocm-stats" aria-label={tr("Connection status")} data-erp-style="item:client-monitoring-summary">
   {([["Total Users",stats.total,""],["Online Users",stats.online,"online"],["Offline Users",stats.offline,"offline"],["Unknown / Stale",stats.unknown,"unknown"]] as const).map(([name,value,status])=><Link key={name} className="ocm-stat" data-status={status||"all"} data-menu-key={"client-monitoring-status-"+(status||"all")} aria-current={f.status===status?"page":undefined} to={pageLink(1,status)}><span className="ocm-stat-label"><span className="ocm-stat-dot" aria-hidden="true"/>{tr(name)}</span><strong>{Number(value).toLocaleString("en-BD")}</strong></Link>)}
  </nav>
  {(!availability.sessions||!availability.usage)&&<p className="ocm-notice" role="status">{tr("Some accounting data is unavailable. Client monitoring will retry automatically.")}</p>}
  <section className="ocm-panel" data-erp-style="item:client-monitoring-filters" aria-label={tr("Filters")}>
   <Form method="get" className="ocm-filter-form">
    <div className="ocm-quick-filters">
     <label className="ocm-field ocm-search-field">{tr("CLIENT / PPPoE")}<input className="ocm-input" type="search" data-list-search="online-clients" name="q" key={"q:"+f.q} maxLength={80} defaultValue={f.q} placeholder={tr("Code / PPPoE / name / phone")}/></label>
     <label className="ocm-field">{tr("Status")}{select("status",[{value:"online",label:"Connected"},{value:"offline",label:"Offline"},{value:"unknown",label:"Unknown"}],"All Statuses",true)}</label>
     <button type="submit" className="ocm-btn ocm-btn-primary" data-erp-style="item:client-monitoring-apply">{tr("Apply Filters")}</button>
    </div>
    <div className="ocm-filter-tools">
     <details className="ocm-advanced" open={activeAdvanced.length>0}>
      <summary>{tr("Advanced Filters")}{activeAdvanced.length>0&&<span className="ocm-filter-count">{activeAdvanced.length}</span>}</summary>
      <div className="ocm-filter-grid">{advancedFields.map(field=><label className="ocm-field" key={field.name}>{tr(field.label)}{select(field.name,field.values,field.all)}</label>)}</div>
     </details>
     <Link to="/network/online-clients">{tr("Reset")}</Link>
    </div>
    {activeAdvanced.length>0&&<nav className="ocm-active-filters" aria-label={tr("Active filters")}>{activeAdvanced.map(field=><Link key={field.name} to={removeFilter(field.name)} aria-label={tr("Remove filter: {filter}").replace("{filter}",tr(field.label))}><span>{tr(field.label)}: {field.values.find(option=>option.value===f[field.name as keyof typeof f])?.label||f[field.name as keyof typeof f]}</span><span aria-hidden="true">×</span></Link>)}</nav>}
   </Form>
  </section>
  <section className="ocm-panel ocm-results" data-erp-style="item:client-monitoring-results">
   <header className="ocm-result-heading"><div><h2>{tr("Clients")}</h2><p>{tr("Showing {shown} of {total} clients").replace("{shown}",clients.length.toLocaleString("en-BD")).replace("{total}",matching.toLocaleString("en-BD"))}</p></div><span className="ocm-muted">{tr("Verified within 5 min")}</span></header>
   {clients.length>0?<div className="client-roster-wrap"><table className="client-roster-table" aria-label={tr("Online Clients Monitoring")}>
    <thead><tr>
     <th scope="col" data-roster-group="identity">{tr("Client / PPPoE / Code")}</th>
     <th scope="col" data-roster-group="contact">{tr("Contact & Location")}</th>
     <th scope="col" data-roster-group="package">{tr("Package & Live Bandwidth")}</th>
     <th scope="col" data-roster-group="network">{tr("Server / OLT")}</th>
     {canInternet&&<th scope="col" data-roster-group="control">{tr("Internet ON/OFF")}</th>}
     <th scope="col" data-roster-group="status">{tr("Status")}</th>
     <th scope="col" data-roster-group="actions">{tr("Monitoring")}</th>
    </tr></thead>
    <tbody>{clients.map(client=><tr key={client.id} data-client-id={client.id}>
     <td className="roster-group" data-roster-group="identity" data-roster-label={tr("Client")}>{identity(client)}</td>
     <td className="roster-group" data-roster-group="contact" data-roster-label={tr("Contact & Location")}><div className="roster-group-content"><span className="ocm-phone">{client.phone?<><a href={"tel:"+encodeURIComponent(client.phone)}>{client.phone}</a>{/\d{10,}/.test(client.phone.replace(/\D/g,""))&&<a className="ocm-whatsapp" href={"https://wa.me/"+(client.phone.replace(/\D/g,"").startsWith("0")?"88":"")+client.phone.replace(/\D/g,"")} target="_blank" rel="noopener noreferrer" title={tr("Open WhatsApp")} aria-label={tr("Open WhatsApp")}><BrandIcon brand="whatsapp"/></a>}</>:"—"}</span><small className="ocm-muted">{[client.zone_name,client.sub_zone_name,client.box_name].filter(Boolean).join(" · ")||"—"}</small></div></td>
     <td className="roster-group" data-roster-group="package" data-roster-label={tr("Package & Live Bandwidth")} data-erp-style="item:client-live-traffic"><span className="roster-package">{client.mikrotik_profile||client.package_name||"—"}</span><div className="ocm-rate"><span className="ocm-down" title={tr("Download")}>↓ <strong>{rate(client.network?.download_bps)}</strong></span><span className="ocm-up" title={tr("Upload")}>↑ <strong>{rate(client.network?.upload_bps)}</strong></span></div><ClientTrafficSparkline history={client.network?.rate_history} compact/><div className="ocm-traffic-meta"><span className="ocm-observation" title={sampleNote(client)}>{client.network?.rate_sampled_at?bd(client.network.rate_sampled_at):sampleNote(client)}</span><ClientNetworkDetails customerId={client.id} allowed={canNetworkDetails} mode="traffic" label={tr("Live graph")}/></div></td>
     <td className="roster-group" data-roster-group="network" data-roster-label={tr("Server / OLT")} data-erp-style="item:client-live-pppoe-ip"><div className="roster-group-content"><strong>{client.server_name||"—"}</strong><small className="ocm-muted">{ipState(client.network?.ip_state)}</small>{canOlt&&<small className="ocm-muted">{tr("OLT")}: {client.olt_name||tr("Unmapped")}</small>}<ClientNetworkDetails customerId={client.id} allowed={canNetworkDetails}/></div></td>
     {canInternet&&<td className="roster-group" data-roster-group="control" data-roster-label={tr("Internet ON/OFF")}><CustomerConnectionControl customerId={client.id} customerName={client.name||undefined} customerCode={client.client_code||undefined} observedStatus={client.live_status} allowed={canInternet} lazy compact/></td>}
     <td className="roster-group" data-roster-group="status" data-roster-label={tr("Status")}><div className="roster-group-content">{canViewBillingStatus&&client.payment_status&&<BillingStatusAction customerId={client.id} customerCode={client.client_code||client.username||""} customerName={client.name} phone={client.phone||undefined} due={client.due} received={client.received} status={client.payment_status} allowed={canPay&&canViewPayments} canViewPayments={canViewPayments} canEditPayment={canEditPayment} onUpdated={()=>revalidator.revalidate()}/>}<div>{statusBadge(client)}</div></div></td>
     <td className="roster-group" data-roster-group="actions" data-roster-label={tr("Monitoring")}>{monitoringLink(client)}{clientDetails(client)}</td>
    </tr>)}</tbody>
   </table></div>:<p className="ocm-empty">{tr("No matching clients.")}</p>}
   <nav className="ocm-pagination" aria-label={tr("Pagination")}><span>{tr("Page {current} / {total}").replace("{current}",String(currentPage)).replace("{total}",String(totalPages))}</span><div className="ocm-actions">{currentPage>1&&<Link className="ocm-btn" to={pageLink(currentPage-1)}>{tr("Previous")}</Link>}{currentPage<totalPages&&<Link className="ocm-btn" to={pageLink(currentPage+1)}>{tr("Next")}</Link>}</div></nav>
  </section>
  <details className="ocm-source" data-erp-style="item:client-monitoring-source"><summary>{tr("About monitoring data")}</summary><div>
   <p>{tr("Status uses checks received within the last 5 minutes. Older checks appear as Unknown.")}</p>
   <p>{tr("A client can be online while traffic samples are unavailable. Download, upload and live IP appear only after valid recent measurements arrive.")}</p>
   {canAccounting&&<Link to="/network/accounting">{tr("View accounting source status")}</Link>}
   <p>{tr("PPPoE status is not optical LOS, RX or TX verification.")} {canInternet?tr("Internet ON/OFF requests require confirmation and router acknowledgement. Billing status is unchanged."):tr("Read-only monitoring. You do not have permission to change Internet ON/OFF.")}</p>
   <p>{tr("Live PPPoE IP is the subscriber address. Destination IP, port and ASN require separate verified flow records and are not inferred from a PPPoE session.")}</p>
  </div></details>
 </div>;
}
