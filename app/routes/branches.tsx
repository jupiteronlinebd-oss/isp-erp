import { BranchWorkspace } from "../components/BranchWorkspace";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

function denied(){return new Response("Branch management permission required",{status:403});}
async function requireManager(env:AuthEnv,request:Request){
 const session=await getStaffSession(env,request);
 if(!session||(!hasPermission(session,"branches.manage")&&session.role!=="admin"&&session.role!=="super_admin")) throw denied();
 return session;
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const actor=await requireManager(env,request);
 const db=env.DB;
 const headOffice=actor.role==="super_admin" || (actor.role==="admin" && !await db.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first());
 const granted=await db.prepare("SELECT branch_id,pop_id FROM staff_branch_scopes WHERE staff_id=?").bind(actor.staffId).all<{branch_id:number;pop_id:number|null}>();
 const writableBranches=granted.results.filter(scope=>scope.pop_id===null).map(scope=>scope.branch_id);
 const access=(column:string,pop:string|null)=>headOffice?"1":`EXISTS(SELECT 1 FROM staff_branch_scopes mine WHERE mine.staff_id=? AND mine.branch_id=${column}${pop?" AND (mine.pop_id IS NULL OR mine.pop_id="+pop+")":""})`;
 const read=(sql:string,uses=1)=>{const q=db.prepare(sql);return headOffice?q.all():q.bind(...Array(uses).fill(actor.staffId)).all();};
 const [branches,pops,staff,scopes]=await Promise.all([
   read(`SELECT b.*,(SELECT COUNT(*) FROM pops p WHERE p.branch_id=b.id AND ${access("p.branch_id","p.id")}) AS pop_count FROM branches b WHERE ${access("b.id",null)} ORDER BY b.name`,2),
   read(`SELECT p.id,p.pop_code,p.name,p.status,p.branch_id,b.name AS branch_name FROM pops p LEFT JOIN branches b ON b.id=p.branch_id WHERE ${access("p.branch_id","p.id")} ORDER BY p.name`),
   headOffice?db.prepare("SELECT id,name,email,role,is_active FROM staff WHERE is_active=1 ORDER BY name").all():Promise.resolve({results:[]}),
   read(`SELECT sbs.id,sbs.staff_id,s.name AS staff_name,sbs.branch_id,b.name AS branch_name,sbs.pop_id,p.name AS pop_name FROM staff_branch_scopes sbs JOIN staff s ON s.id=sbs.staff_id JOIN branches b ON b.id=sbs.branch_id LEFT JOIN pops p ON p.id=sbs.pop_id WHERE ${access("sbs.branch_id","sbs.pop_id")} ORDER BY s.name,b.name,p.name`)
 ]);
 return {branches:branches.results,pops:pops.results,staff:staff.results,scopes:scopes.results,headOffice,writableBranches};

}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;let actor;
 try{actor=await requireManager(env,request);}catch{return Response.json({error:"Branch management permission required"},{status:403});}
 if(!isSameOrigin(request))return Response.json({error:"Invalid request origin"},{status:403});
 const f=await request.formData(),intent=String(f.get("intent")||"");
 const n=(k:string)=>Number(f.get(k)||0),s=(k:string,max=250)=>String(f.get(k)||"").trim().slice(0,max);
 const headOffice=actor.role==="super_admin" || (actor.role==="admin" && !await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first());
 const canManageBranch=async(id:number)=>headOffice || Boolean(id&&await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND pop_id IS NULL LIMIT 1").bind(actor.staffId,id).first());
 if(!headOffice&&(!(intent==="pop-create"||intent==="branch-status")||!await canManageBranch(n("branch_id"))))return Response.json({error:"Branch management outside your assignment"},{status:403});
 const audit=(action:string,type:string,id:string,after:unknown)=>env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,action,"branches",type,id,JSON.stringify(after));
 try{
  if(intent==="branch"){
   const code=s("branch_code",30).toUpperCase(),name=s("name",120),address=s("address",300),contact=s("contact_person",120),phone=s("phone",30),status=s("status",20);
   if(!/^[A-Z0-9][A-Z0-9_-]{1,29}$/.test(code)||!name||!["active","inactive"].includes(status))return Response.json({error:"Enter a valid unique branch code, name and status."},{status:400});
   // Branch creation and its audit record must commit atomically.
   await env.DB.batch([
    env.DB.prepare("INSERT INTO branches(branch_code,name,address,contact_person,phone,status,created_by) VALUES(?,?,?,?,?,?,?)").bind(code,name,address||null,contact||null,phone||null,status,actor.staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'branch.create','branches','branch',CAST(last_insert_rowid() AS TEXT),?)").bind(actor.staffId,JSON.stringify({branch_code:code,name,status}))
   ]);
  }else if(intent==="pop-create"){
   const code=s("pop_code",30).toUpperCase(),name=s("name",120),address=s("address",300),status=s("status",20),branch=n("branch_id")||null;
   if(!/^[A-Z0-9][A-Z0-9_-]{1,29}$/.test(code)||!name||!["active","inactive","maintenance"].includes(status))return Response.json({error:"Enter a valid POP code, name and status."},{status:400});
   if(branch&&!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return Response.json({error:"Select an active branch."},{status:400});
   // Both statements run in one D1 transaction; the audit resolves the inserted ID
   // from the same SQLite connection using last_insert_rowid().
   await env.DB.batch([
    env.DB.prepare("INSERT INTO pops(pop_code,name,address,status,branch_id) VALUES(?,?,?,?,?)").bind(code,name,address||null,status,branch),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'pop.create','branches','pop',CAST(last_insert_rowid() AS TEXT),?)").bind(actor.staffId,JSON.stringify({pop_code:code,name,status,branch_id:branch}))
   ]);
  }else if(intent==="branch-status"){
   const id=n("branch_id"),status=s("status",20);
   if(!id||!["active","inactive"].includes(status))return Response.json({error:"Invalid branch status."},{status:400});
   // Validate the target before batching; the UPDATE and audit must commit together.
   if(!await env.DB.prepare("SELECT id FROM branches WHERE id=?").bind(id).first())
    return Response.json({error:"Branch not found."},{status:404});
   const results=await env.DB.batch([
    env.DB.prepare("UPDATE branches SET status=?,updated_at=datetime('now') WHERE id=?").bind(status,id),
    audit("branch.status.update","branch",String(id),{status})
   ]);
   if(!results[0]?.meta?.changes)return Response.json({error:"Branch status was not changed."},{status:409});
  }else if(intent==="pop-assign"){
   const pop=n("pop_id"),branch=n("branch_id");
   if(!pop||!branch||!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return Response.json({error:"Select an active branch and POP."},{status:400});
   const p=await env.DB.prepare("SELECT id,pop_code,branch_id FROM pops WHERE id=?").bind(pop).first<any>();
   if(!p)return Response.json({error:"POP not found."},{status:404});
   await env.DB.batch([env.DB.prepare("UPDATE pops SET branch_id=?,updated_at=datetime('now') WHERE id=?").bind(branch,pop),audit("pop.branch.assign","pop",String(pop),{branch_id:branch,previous_branch_id:p.branch_id})]);
  }else if(intent==="staff-scope"){
   const staff=n("staff_id"),branch=n("branch_id"),pop=n("pop_id")||null;
   if(!staff||!branch||!await env.DB.prepare("SELECT id FROM staff WHERE id=? AND is_active=1").bind(staff).first()||!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return Response.json({error:"Select an active staff member and branch."},{status:400});
   if(pop&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=?").bind(pop,branch).first())return Response.json({error:"Selected POP does not belong to this branch."},{status:400});
   const result=await env.DB.prepare("INSERT OR IGNORE INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(?,?,?,?)").bind(staff,branch,pop,actor.staffId).run();
   if(result.meta?.changes)await audit("staff.branch.scope.assign","staff_scope",String(result.meta?.last_row_id||""),{staff_id:staff,branch_id:branch,pop_id:pop}).run();
  }else if(intent==="scope-remove"){
   const id=n("scope_id");if(!id)return Response.json({error:"Invalid scope."},{status:400});
   const scope=await env.DB.prepare("SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes WHERE id=?").bind(id).first<any>();
   if(!scope)return Response.json({error:"Scope not found."},{status:404});
   await env.DB.batch([env.DB.prepare("DELETE FROM staff_branch_scopes WHERE id=?").bind(id),audit("staff.branch.scope.remove","staff_scope",String(id),scope)]);
  }else return Response.json({error:"Unknown action."},{status:400});
  return Response.redirect(new URL("/branches",request.url),303);
 }catch(e){return Response.json({error:"Could not save. Check unique codes, assigned POP ownership and database migration status."},{status:409});}
}
export default function BranchesPage() {
  return <BranchWorkspace {...useLoaderData<typeof loader>()} />;
}
