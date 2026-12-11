import {Form,Link,useActionData,useLoaderData,useNavigation,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {digestHex,getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {rawCustomerGraceSql,graceKey,validCalendarDate,type CustomerBillingField,type CustomerBillingValues,type CustomerBillingSettingsData} from "../lib/customer-grace";
import {installationTenant} from "../lib/installation-identity.server";
import {staffGracePolicy,graceDeadline,recordGrace} from "../lib/staff-grace.server";
import {dhakaCalendarDate,addUtcCalendarDays} from "../lib/daily-billing-preflight";
import {listActionGranted,listFieldsGranted,readListLayout} from "../lib/list-layout.server";
import {columnNames} from "../lib/list-layout";
import {mergeTable,readListPolicyGuard,tableSettings} from "../lib/ui-table.server";
import {CustomerBillingSettings} from "../components/CustomerBillingSettings";
import {GracePeriodInput} from "../components/GracePeriodInput";
import {useUiLanguage} from "../lib/use-ui-language";

type Mode="expiry"|"grace"|"settings";
type Value=string|number|null;
type Row={id:number;name:string|null;client_code:string|null;username:string|null;expire_date:string|null;grace:string|null;is_vip:number|null;special_note:string|null;updated_at:string|null};
const keys:CustomerBillingField[]=["expiry","graceUntil","isVip","remarks"];
const rawFields:Record<CustomerBillingField,string>={expiry:"expire_date",graceUntil:"grace_until",isVip:"is_vip",remarks:"special_note"};
const actions:Record<CustomerBillingField,string>={expiry:"extend-date",graceUntil:"grace-date",isVip:"edit",remarks:"edit"};
const rights:Record<CustomerBillingField,string>={expiry:"customers.expiry.extend",graceUntil:"customers.grace.manage",isVip:"customers.update",remarks:"customers.update"};
const headers={"Cache-Control":"no-store"};
const json=(value:unknown,status=200)=>Response.json(value,{status,headers});
const failure=(error:string,status=400,id?:number)=>json({success:false,error,...(id?{customer_id:id}:{})},status);
const admin=(actor:StaffSession)=>actor.role==="admin"||actor.role==="super_admin";
async function authorized(input:LoaderFunctionArgs|ActionFunctionArgs){
 const env=input.context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,input.request);
 if(!actor)throw failure("Sign in required",401);
 const mode=input.params.mode,id=Number(input.params.customerId);
 if(!Number.isSafeInteger(id)||id<1||!["expiry","grace","settings"].includes(String(mode)))throw failure("Unknown customer or date setting",404);
 if(!hasPermission(actor,"customers.view")||(mode!=="settings"&&!hasPermission(actor,mode==="expiry"?rights.expiry:rights.graceUntil)))throw failure("Permission required",403,id);
 const scoped=!admin(actor)||!!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
 const scope=scoped?" AND "+STAFF_CUSTOMER_SCOPE_SQL:"",args=scoped?[actor.staffId]:[];
 return {env,db:env.DB,actor,mode:mode as Mode,id,scope,args};
}
async function accessFor(db:D1Database,actor:StaffSession){
 const before=await readListPolicyGuard(db);
 const readable={expiry:true,graceUntil:hasPermission(actor,rights.graceUntil),isVip:true,remarks:true};
 const editable={expiry:hasPermission(actor,rights.expiry),graceUntil:hasPermission(actor,rights.graceUntil),isVip:hasPermission(actor,rights.isVip),remarks:hasPermission(actor,rights.remarks)};
 const identity={name:true,client_code:true,username:true};
 const requirements=Object.fromEntries(keys.map(key=>[key,new Set(["customers.view",rights[key]])])) as Record<CustomerBillingField,Set<string>>;
 for(const list of ["clients","billing"] as const){
  const layout=await mergeTable(db,list,await readListLayout(db,list),await tableSettings(db,list));
  const identityLabels={name:["Customer Name"],client_code:["Customer Code"],username:["ID / PPPoE","ID / PPPoE Username"]};
  for(const field of Object.keys(identity) as (keyof typeof identity)[])identity[field]=identity[field]&&listFieldsGranted(actor,list,layout,identityLabels[field]);
  for(const key of keys){
   const labels=key==="expiry"?["Expire Date","R.Days"]:[];
   readable[key]=readable[key]&&listFieldsGranted(actor,list,layout,labels);
   editable[key]=editable[key]&&listActionGranted(actor,layout,actions[key])&&listFieldsGranted(actor,list,layout,labels);
   for(const item of layout.items){
    if(item.id!==actions[key]&&!(item.place==="column"&&labels.includes(columnNames[list][Number(item.id.slice(1))])))continue;
    if(item.permission)requirements[key].add(item.permission);
    if(item.resourcePermission)requirements[key].add(item.resourcePermission);
   }
  }
 }
 // Honor registered per-field/action capabilities even when a field is absent
 // from the compact list. Visibility alone never grants or revokes permission.
 if(String(before.values[0]||"").split(',').includes("erp_ui_capabilities")){
  const capabilities=(await db.prepare(`SELECT c.resource_kind,c.resource_key,c.verb,p.permission_key FROM erp_ui_capabilities c
   JOIN permissions p ON p.id=c.permission_id WHERE c.resource_kind IN ('field','action') AND c.verb IN ('view','edit')`).all<{resource_kind:string;resource_key:string;verb:string;permission_key:string}>()).results||[];
  for(const key of keys)for(const capability of capabilities){
   const match=capability.resource_kind==="field"?[rawFields[key],"customer."+rawFields[key]].includes(capability.resource_key):
    [actions[key],"clients."+actions[key],"billing."+actions[key]].includes(capability.resource_key);
   if(!match)continue;
   requirements[key].add(capability.permission_key);
   if(!hasPermission(actor,capability.permission_key)){
    editable[key]=false;
    if(capability.resource_kind==="field"&&capability.verb==="view")readable[key]=false;
   }
  }
 }
 for(const key of keys)editable[key]=editable[key]&&readable[key];
 const policy=await readListPolicyGuard(db);
 if(before.stamp!==policy.stamp)throw failure("Field permissions changed. Reload this customer.",409);
 return {readable,editable,identity,requirements,policy};
}
async function customerRow(a:Awaited<ReturnType<typeof authorized>>){
 const row=await a.db.prepare(`SELECT c.id,c.name,c.client_code,c.username,c.expire_date,c.is_vip,c.special_note,c.updated_at,${rawCustomerGraceSql} AS grace
  FROM customers c WHERE c.id=? AND c.archived_at IS NULL${a.scope}`).bind(a.id,...a.args).first<Row>();
 if(!row)throw failure("Customer unavailable in your assigned Branch/POP",404,a.id);
 return row;
}
function visibleValues(row:Row,access:Awaited<ReturnType<typeof accessFor>>):CustomerBillingValues{
 const values:CustomerBillingValues={};
 if(access.readable.expiry)values.expiry=row.expire_date?String(row.expire_date).slice(0,10):null;
 if(access.readable.graceUntil)values.graceUntil=row.grace||null;
 if(access.readable.isVip)values.isVip=Number(row.is_vip||0)!==0;
 if(access.readable.remarks)values.remarks=row.special_note||"";
 return values;
}
async function projection(a:Awaited<ReturnType<typeof authorized>>,row:Row,access:Awaited<ReturnType<typeof accessFor>>):Promise<CustomerBillingSettingsData>{
 let grace:Awaited<ReturnType<typeof staffGracePolicy>>|null=null;
 if(access.editable.graceUntil){
  try{grace=await staffGracePolicy(a.db,await installationTenant(a.env),a.actor,a.id,Date.now());}
  catch(error){if(a.mode==="grace")throw error;}
 }
 if(!grace?.enabled){access.editable.graceUntil=false;access.readable.graceUntil=false;}
 if(a.mode==="grace"&&!access.editable.graceUntil)throw failure("Grace permission required",403,a.id);
 const values=visibleValues(row,access),today=dhakaCalendarDate(new Date());
 const expiry=values.expiry||"",expiryMin=validCalendarDate(expiry)&&expiry>=today?addUtcCalendarDays(expiry,1):today;
 const version=await digestHex(JSON.stringify({id:row.id,updated_at:row.updated_at,values,grace:grace?[grace.stamp,grace.cycle,grace.allowance.used]:null,editable:access.editable}));
 return {success:true,customer_id:row.id,customer:{id:row.id,...(access.identity.name?{name:row.name||""}:{}),
  ...(access.identity.client_code?{client_code:row.client_code||""}:{}),...(access.identity.username?{username:row.username||""}:{})},
  values,editable:access.editable,today,expiryMin,version,...(grace?.enabled?{graceAllowance:grace.allowance}:{})};
}
function permissionSql(permission:string){
 const key=permission.replaceAll("'","''");
 return `NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides denied JOIN permissions p ON p.id=denied.permission_id
   WHERE denied.staff_id=actor.id AND p.permission_key='${key}' AND denied.allowed=0)
  AND EXISTS(SELECT 1 FROM permissions perm WHERE perm.permission_key IN ('${key}','*') AND (
  EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=actor.id AND ov.permission_id=perm.id AND ov.allowed=1)
  OR (NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=actor.id AND ov.permission_id=perm.id)
   AND EXISTS(SELECT 1 FROM staff_role_assignments sa JOIN roles role ON role.id=sa.role_id AND role.is_active=1
    JOIN role_permissions rp ON rp.role_id=role.id AND rp.permission_id=perm.id AND rp.allowed=1 WHERE sa.staff_id=actor.id))))`;
}
function actorGuard(actor:StaffSession,authorizationStartedAt:number,permissions:string[]){
 return {sql:`EXISTS(SELECT 1 FROM staff actor LEFT JOIN hrm_staff_account_controls account ON account.staff_id=actor.id
  WHERE actor.id=? AND actor.is_active=1 AND COALESCE(account.login_enabled,1)=1 AND COALESCE(account.revoked_after_ms,0)<?
  AND (actor.role IN ('admin','super_admin') OR (${permissions.map(permissionSql).join(" AND ")}))
  AND ((actor.role IN ('admin','super_admin') AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=actor.id)) OR ${STAFF_CUSTOMER_SCOPE_SQL}))`,values:[actor.staffId,authorizationStartedAt,actor.staffId]};
}
export async function loader(input:LoaderFunctionArgs){
 try{
  const a=await authorized(input),access=await accessFor(a.db,a.actor),row=await customerRow(a),result=await projection(a,row,access);
  const from=new URL(input.request.url).searchParams.get("from"),back=from==="monitoring"?"/network/online-clients":from==="billing"?"/billing/list":"/customers";
  return json({...result,mode:a.mode,back});
 }catch(error){if(error instanceof Response)return error;throw error;}
}
export async function action(input:ActionFunctionArgs){
 if(input.request.method!=="POST")return failure("Method not allowed",405);
 if(!isSameOrigin(input.request))return failure("Invalid request origin",403);
 const authorizationStartedAt=Date.now();
 try{
  const a=await authorized(input),content=input.request.headers.get("Content-Type")||"";
  let version="",changes:Record<string,unknown>={},previous:string|null=null;
  if(content.toLowerCase().includes("application/json")){
   const text=await input.request.text();if(text.length>16000)return failure("Settings request is too large",413,a.id);
   let body:any;try{body=JSON.parse(text);}catch{return failure("Malformed settings request",400,a.id);}
   if(!body||typeof body!=="object"||Array.isArray(body)||body.customer_id!==a.id)return failure("This form belongs to another customer. Reload the selected client.",400,a.id);
   version=typeof body.version==="string"?body.version:"";
   if(!body.changes||typeof body.changes!=="object"||Array.isArray(body.changes))return failure("Choose the settings to change",400,a.id);
   changes=body.changes;
  }else if(content.toLowerCase().includes("application/x-www-form-urlencoded")||content.toLowerCase().includes("multipart/form-data")){
   const form=await input.request.formData();
   if(a.mode==="settings")return failure("Use the customer billing settings dialog",400,a.id);
   version=String(form.get("version")||"");previous=String(form.get("previous")??"");
   const unit=String(form.get("graceUnit")||"date");
   const date=String(form.get("date")??"");
   // A timed grant has no calendar input value. A blank, untouched form
   // must keep it unless the operator explicitly chooses Clear grace.
   changes=a.mode==="expiry"?{expiry:date}:{graceUntil:unit==="clear"?null:
    unit==="date"?(!date&&previous.includes("T")?previous:date):{unit,quantity:Number(form.get("quantity"))}};
  }else return failure("JSON or form data required",415,a.id);
  const requested=Object.keys(changes);
  if(!requested.length||requested.some(key=>!keys.includes(key as CustomerBillingField)))return failure("Choose supported billing settings",400,a.id);
  if(a.mode!=="settings"&&requested.some(key=>key!==(a.mode==="expiry"?"expiry":"graceUntil")))return failure("This date form cannot edit another setting",403,a.id);
  const access=await accessFor(a.db,a.actor);
  if(requested.some(key=>!access.editable[key as CustomerBillingField]))return failure("Permission required for one or more selected fields",403,a.id);
  const row=await customerRow(a),current=await projection(a,row,access);
  if(version?(!/^[a-f0-9]{64}$/.test(version)||version!==current.version):previous===null||previous!==String((a.mode==="expiry"?current.values.expiry:current.values.graceUntil)||""))
   return failure("Record changed. Reload the customer before saving again.",409,a.id);
  if(requested.includes("graceUntil")&&!access.editable.graceUntil)return failure("Grace permission required",403,a.id);
  const tenant=requested.includes("graceUntil")?await installationTenant(a.env):"";
  const policy=tenant?await staffGracePolicy(a.db,tenant,a.actor,a.id,authorizationStartedAt):null;
  if(policy&&(!policy.enabled||!access.editable.graceUntil))return failure("Grace permission required",403,a.id);
  let grant:ReturnType<typeof graceDeadline>=null;
  const today=current.today,normalized:CustomerBillingValues={};
  for(const key of requested as CustomerBillingField[]){
   const value=changes[key];
   if(key==="isVip"){
    if(typeof value!=="boolean")return failure("VIP must be true or false",400,a.id);
    normalized.isVip=value;
   }else if(key==="remarks"){
    if(typeof value!=="string"||value.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))return failure("Enter remarks of up to 2,000 characters",400,a.id);
    normalized.remarks=value.trim();
   }else if(key==="graceUntil"){
    if(value===current.values.graceUntil){normalized.graceUntil=current.values.graceUntil;continue;}
    grant=graceDeadline(value,authorizationStartedAt,policy!.allowance);
    if(!grant)return failure("Grace duration or cycle limit exceeded",400,a.id);
    normalized.graceUntil=grant.stored||null;
   }else{
    if(typeof value!=="string")return failure("Choose a valid calendar date",400,a.id);
    const date=String(value||"");
    const old=String(current.values.expiry||"");
    if(date!==old&&((date||key==="expiry")&&(!validCalendarDate(date)||date<today||(key==="expiry"&&date<=old))))return failure("Choose a valid date. An extension must be later than the current expiry; past dates are unavailable.",400,a.id);
    normalized[key]=date||null;
   }
  }
  const changed=(requested as CustomerBillingField[]).filter(key=>normalized[key]!==current.values[key]);
  if(!changed.length)return json(current);
  const assignments:string[]=[],values:Value[]=[];
  for(const key of changed){
   if(key==="graceUntil")continue;
   assignments.push((key==="expiry"?"expire_date":key==="isVip"?"is_vip":"special_note")+"=?");
   values.push(key==="isVip"?(normalized.isVip?1:0):String(normalized[key]??""));
  }
  assignments.push("updated_at=strftime('%Y-%m-%d %H:%M:%f','now')");
  const required=[...new Set(changed.flatMap(key=>[...access.requirements[key]]))];
  const guard=actorGuard(a.actor,authorizationStartedAt,required);
  const update=a.db.prepare(`UPDATE customers AS c SET ${assignments.join(',')}
   WHERE c.id=? AND c.archived_at IS NULL AND c.updated_at IS ? AND c.expire_date IS ? AND c.is_vip IS ? AND c.special_note IS ?
   AND COALESCE(${rawCustomerGraceSql},'')=? AND ${guard.sql} AND ${access.policy.condition}${grant&&policy?" AND "+policy.guard:""}`)
   .bind(...values,a.id,row.updated_at,row.expire_date,row.is_vip,row.special_note,row.grace||"",...guard.values,...access.policy.values,...(grant&&policy?policy.bindings:[]));
  const statements=[update];
  if(changed.includes("graceUntil"))statements.push(a.db.prepare(`INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1
   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`).bind(graceKey(a.id),normalized.graceUntil||""));
  const before=Object.fromEntries(changed.map(key=>[key,current.values[key]??null])),after=Object.fromEntries(changed.map(key=>[key,normalized[key]??null]));
  statements.push(a.db.prepare(`INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json)
   SELECT ?,?,'customer-billing-settings',? WHERE changes()=1`).bind(a.id,a.actor.staffId,JSON.stringify({before,after,source:"client_list",invoices_changed:false,payments_changed:false,manual_internet_intent_changed:false})));
  if(grant&&policy)statements.push(...recordGrace(a.db,tenant,a.id,a.actor.staffId,policy.cycle,authorizationStartedAt,grant));
  const result=await a.db.batch(statements);
  if(Number(result[0].meta?.changes)!==1)return failure("Record, permissions or Branch/POP changed. Reload before saving again.",409,a.id);
  const saved=await customerRow(a);
  return json(await projection(a,saved,access));
 }catch(error){if(error instanceof Response)return error;throw error;}
}
export default function CustomerBillingDate(){
 const data=useLoaderData<typeof loader>() as any,result=useActionData<any>(),navigation=useNavigation(),{t,language}=useUiLanguage();
 if(!data.success)return <main className="subscription-settings"><h1>{t("Customer billing settings")}</h1><p role="alert">{data.error}</p><Link to="/customers">{t("Client List")}</Link></main>;
 const mode=data.mode as Mode,isExpiry=mode==="expiry",previous=(isExpiry?data.values.expiry:data.values.graceUntil)||"";
 return <main className="subscription-settings"><Link to={data.back}>← {t(data.back==="/network/online-clients"?"Client Monitoring":data.back==="/customers"?"Client List":"Billing List")}</Link>
  <h1>{t(mode==="settings"?"Expiry Date & Billing Remarks Info":isExpiry?"Extend Date":"Customer grace period")}</h1><p>{data.customer.name} · {data.customer.client_code}</p>
  {mode==="settings"?<CustomerBillingSettings customerId={data.customer_id} customerName={data.customer.name} allowed label={t("Open billing settings")}/>:<>
   <p>{t("Expire Date")} · {data.values.expiry||"—"}　{t("Grace until")} · {data.values.graceUntil||"—"}</p>
   {!isExpiry&&<p>{t("Protect this customer from automatic disconnection and suspension through the selected date. Clear the date to use the company defaults.")}</p>}
   <Form method="post" key={data.version}><input type="hidden" name="version" value={data.version}/><input type="hidden" name="previous" value={previous}/>
    {isExpiry?<label>{t("New expiry date")}<input type="date" name="date" min={data.expiryMin} required/></label>:
     <GracePeriodInput bn={language==="bn"} today={data.today} date={previous} allowance={data.graceAllowance}/>}
    <button type="submit" disabled={navigation.state!=="idle"||!data.editable[isExpiry?"expiry":"graceUntil"]}>{t("Save")}</button></Form>
   {result&&<p role={result.success?"status":"alert"}>{t(result.success?"Saved":result.error||"Save failed")}</p>}
  </>}
 </main>;
}
