import features from "../../app/config/enterprise-features.json" with {type:"json"};
const modes=["allow","default_off","default_on","locked"];
export async function enterpriseMatrix(request,db,actor,origin,reply,parse,escape){
 const id=new URL(request.url).searchParams.get("tenant_id");
 if(!id||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id))return reply("Invalid ISP",400);
 const tenant=await db.prepare("SELECT display_name FROM saas_tenants WHERE tenant_id=?").bind(id).first();
 if(!tenant)return reply("ISP unavailable",404);
 const keys=Object.keys(features).map(k=>"feature."+k);
 const valid=k=>keys.includes(k)||/^menu\.[A-Za-z0-9_.:-]{1,96}$/.test(k);
 if(request.method==="POST"){
  if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
  const f=await parse(request),key=f.get("key"),policy=f.get("policy"),rev=Number(f.get("revision"));
  if(!valid(key)||!modes.includes(policy)||!Number.isSafeInteger(rev)||rev<0)return reply("Invalid setting",400);
  const write=rev===0?db.prepare("INSERT INTO saas_enterprise_controls(tenant_id,control_key,policy,updated_by) VALUES(?,?,?,?) ON CONFLICT DO NOTHING").bind(id,key,policy,actor):
   db.prepare("UPDATE saas_enterprise_controls SET policy=?,revision=revision+1,updated_by=? WHERE tenant_id=? AND control_key=? AND revision=?").bind(policy,actor,id,key,rev);
  const [r]=await db.batch([write,db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) SELECT ?,?,?,? WHERE changes()=1").bind(actor,id,"enterprise."+key+"."+policy,crypto.randomUUID())]);
  return r.meta.changes?new Response(null,{status:303,headers:{Location:request.url,"Cache-Control":"no-store"}}):reply("Setting changed. Reload the matrix.",409);
 }
 if(request.method!=="GET")return reply("Method not allowed",405);
 const records=await db.prepare("SELECT control_key,policy,revision FROM saas_enterprise_controls WHERE tenant_id=? ORDER BY control_key").bind(id).all();
 const byKey=new Map(records.results.map(r=>[r.control_key,r]));
 const select=policy=>'<select name="policy">'+modes.map(m=>'<option value="'+m+'"'+(m===policy?' selected':'')+'>'+m.replaceAll('_',' ')+'</option>').join('')+'</select>';
 const rows=[...new Set([...keys,...byKey.keys()])].map(k=>{
  const r=byKey.get(k);return '<form method="post"><input type="hidden" name="key" value="'+escape(k)+'"><input type="hidden" name="revision" value="'+(r?.revision||0)+'"><label>'+escape(features[k.slice(8)]||k)+' '+select(r?.policy||"allow")+'</label> <button>Save</button></form>';
 }).join('');
 return reply('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ISP feature matrix</title><style>body{font:16px system-ui;max-width:65ch;margin:2rem auto;padding:1rem}form{margin:1rem 0}select,button,input{padding:.4rem}</style><a href="/">ISP registry</a><h1>'+escape(tenant.display_name)+'</h1><h2>Feature and menu policy</h2><p>Hard lock hides a control. Default settings apply until the ISP chooses a local override.</p>'+rows+'<form method="post"><label>Menu resource key from the ERP organizer <input required name="key" placeholder="menu.group.network"></label><input type="hidden" name="revision" value="0">'+select("allow")+' <button>Add menu policy</button></form>',200,{"Content-Type":"text/html; charset=utf-8"});
}
