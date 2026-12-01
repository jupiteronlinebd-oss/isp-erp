import {getStaffSession,hasPermission,digestHex,type AuthEnv} from './auth.server';
import {installationTenant} from './installation-identity.server';
import {featureEnabled} from './enterprise-controls.server';
import {STAFF_CUSTOMER_SCOPE_SQL} from './customer-branch-scope.server';
import {listFieldsGranted,readListLayout} from './list-layout.server';
import {mergeTable,tableSettings} from './ui-table.server';
import {verifiedOpticalSource} from './smart-noc.server';
import {isSmsModuleEnabled} from './sms';
import {retentionPriority,type RetentionEvidence} from './customer-retention';
export const retentionHeaders={'Cache-Control':'private, no-store'};
export const retentionPermission='customers.retention.manage';
export const retentionFail=(status:number,message:string):never=>{throw new Response(message,{status,headers:retentionHeaders})};
export async function retentionAccess(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)return retentionFail(401,'Staff login required');
 if(!hasPermission(actor,'customers.view')||!hasPermission(actor,retentionPermission))return retentionFail(403,'Customer retention permission required');
 const tenant=await installationTenant(env);
 if(!await featureEnabled(env,'churn_optical'))return retentionFail(404,'Unavailable');
 const layout=await mergeTable(env.DB,'clients',await readListLayout(env.DB,'clients'),await tableSettings(env.DB,'clients'));
 if(!listFieldsGranted(actor,'clients',layout,['Customer Code','Customer Name','Expire Date','Server','M.Status / Last Seen','C.Status']))return retentionFail(403,'Required customer fields are restricted');
 const restricted=await env.DB.prepare('SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT staff_id FROM staff_branch_scopes WHERE staff_id=? LIMIT 1').bind(actor.staffId,actor.staffId).first();
 const all=['admin','super_admin'].includes(actor.role)&&!restricted;
 return {actor,tenant,scope:all?'1=1':STAFF_CUSTOMER_SCOPE_SQL,args:all?[]:[actor.staffId]};
}
type Access=Awaited<ReturnType<typeof retentionAccess>>;
type Row=RetentionEvidence&{id:number;name:string;client_code:string|null;updated_at:string;sms_opt_in:number;last_contact:string|null;last_outcome:string|null};
const columns=`c.id,c.name,c.client_code,c.status,c.expire_date,c.updated_at,
 (SELECT count(*) FROM tickets t WHERE t.customer_id=c.id AND t.status IN('open','pending','in_progress')) open_tickets,
 (SELECT count(*) FROM tickets t WHERE t.customer_id=c.id AND datetime(t.created_at)>=datetime('now','-30 days')) recent_tickets,
 cs.connection_status,cs.offline_since,cs.last_checked_at,coalesce(consent.sms_opt_in,0) sms_opt_in,
 (SELECT max(a.created_at) FROM customer_retention_actions a WHERE a.tenant_id=? AND a.customer_id=c.id) last_contact,
 (SELECT a.outcome FROM customer_retention_actions a WHERE a.tenant_id=? AND a.customer_id=c.id AND a.kind='outcome' ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1) last_outcome`;
async function candidates(env:AuthEnv,access:Access,after=0,id?:number){
 const rows=(await env.DB.prepare(`SELECT ${columns} FROM customers c LEFT JOIN customer_connection_state cs ON cs.customer_id=c.id LEFT JOIN customer_notification_consent consent ON consent.customer_id=c.id WHERE c.archived_at IS NULL AND ${access.scope} AND ${id?'c.id=?':'c.id>?'} AND c.status IN('active','inactive','suspended') ORDER BY c.id LIMIT ${id?1:201}`)
  .bind(access.tenant,access.tenant,...access.args,id??after).all<Row>()).results;
 const selected=rows.slice(0,200),ids=selected.map(c=>c.id);
 const optical=ids.length?(await env.DB.prepare('SELECT c.id,o.rx_power_dbm '+verifiedOpticalSource+" AND c.id IN(SELECT value FROM json_each(?)) AND datetime(o.last_seen_at) BETWEEN datetime('now','-5 minutes') AND datetime('now')").bind(1,0,JSON.stringify(ids)).all<{id:number;rx_power_dbm:number|null}>()).results:[];
 const readings=new Map(optical.map(o=>[o.id,o.rx_power_dbm]));
 return {rows:selected.map(row=>({...row,rx_power_dbm:readings.get(row.id)??null})),next:rows.length>200?selected.at(-1)!.id:null};
}
export async function retentionQueue(env:AuthEnv,access:Access,after:number){
 const data=await candidates(env,access,after),now=Date.now();
 const rows=data.rows.map(c=>({id:c.id,name:c.name,client_code:c.client_code,expire_date:c.expire_date,sms_opt_in:c.sms_opt_in,last_contact:c.last_contact,last_outcome:c.last_outcome,...retentionPriority(c,now)})).filter(c=>c.score>=20).sort((a,b)=>b.score-a.score||a.id-b.id);
 return {rows,next:data.next,smsEnabled:await isSmsModuleEnabled(env.DB)};
}
export async function retentionPreview(env:AuthEnv,access:Access,id:number){
 const row=(await candidates(env,access,0,id)).rows[0];if(!row)return retentionFail(404,'Customer unavailable');
 const priority=retentionPriority(row);if(priority.score<20)return retentionFail(409,'This customer no longer requires a retention review');
 const snapshot=await digestHex(JSON.stringify([access.tenant,row.id,row.updated_at,row.status,row.expire_date,row.sms_opt_in,priority.score,priority.reasons]));
 return {id:row.id,name:row.name,client_code:row.client_code,updated:row.updated_at,status:row.status,expiry:row.expire_date,snapshot,...priority,smsAllowed:row.sms_opt_in===1&&await isSmsModuleEnabled(env.DB),draft:'Hello '+row.name+', our support team would like to help with your internet service. Please contact support if you would like assistance.'};
}
const outcomes=new Set(['contacted','interested','declined','retained','do_not_contact']);
export async function recordRetentionAction(env:AuthEnv,access:Access,preview:Awaited<ReturnType<typeof retentionPreview>>,input:{requestId:string;snapshot:string;kind:'ticket'|'outcome'|'sms';outcome:string;note:string}){
 if(!await featureEnabled(env,'churn_optical'))return retentionFail(404,'Unavailable');
 if(!/^[a-f0-9-]{36}$/i.test(input.requestId)||input.snapshot!==preview.snapshot||input.note.length<1||input.note.length>1600||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input.note)||input.kind==='outcome'&&!outcomes.has(input.outcome))return retentionFail(409,'Review changed or action is invalid; preview again');
 const fingerprint=await digestHex(JSON.stringify([preview.id,input.kind,input.outcome,input.note,input.snapshot]));
 const old=await env.DB.prepare('SELECT fingerprint,actor_id FROM customer_retention_actions WHERE tenant_id=? AND request_id=?').bind(access.tenant,input.requestId).first<{fingerprint:string;actor_id:number}>();
 if(old){if(old.fingerprint!==fingerprint||old.actor_id!==access.actor.staffId)return retentionFail(409,'Action identifier already used');return;}
 // Scope and customer state are checked again in the atomic admission statement.
 const result=await env.DB.prepare(`INSERT OR IGNORE INTO customer_retention_actions(tenant_id,request_id,customer_id,actor_id,kind,outcome,note,score,reasons_json,fingerprint)
 SELECT ?,?,c.id,?,?,?,?,?,?,? FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND ${access.scope} AND c.updated_at IS ? AND c.status=? AND c.expire_date IS ?
 AND EXISTS(SELECT 1 FROM staff WHERE id=? AND is_active=1)
 AND (SELECT count(*) FROM customer_retention_actions a WHERE a.tenant_id=? AND a.actor_id=? AND datetime(a.created_at)>=datetime('now','-1 minute'))<20`)
 .bind(access.tenant,input.requestId,access.actor.staffId,input.kind,input.outcome,input.note,preview.score,JSON.stringify(preview.reasons),fingerprint,preview.id,...access.args,preview.updated,preview.status,preview.expiry,access.actor.staffId,access.tenant,access.actor.staffId).run();
 if(result.meta.changes!==1)return retentionFail(409,'Customer scope changed or action limit reached; reload');
}
