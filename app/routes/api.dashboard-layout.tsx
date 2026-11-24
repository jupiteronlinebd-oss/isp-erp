import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin } from "../lib/auth.server";
import { isDashboardLayout, layoutKey, readDashboardLayout } from "../lib/dashboard-layout";

export async function action({request,context}:ActionFunctionArgs) {
  const reply=(body:object,status:number)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
  if(request.method!=="POST") return reply({error:"Method not allowed"},405);
  if(!isSameOrigin(request)) return reply({error:"Invalid origin"},403);
  const env=context.cloudflare.env as Env;
  let session:Awaited<ReturnType<typeof getStaffSession>>;
  try {session=await getStaffSession(env,request,false,{throwOnError:true});}
  catch {return reply({error:"Session verification temporarily unavailable",retryable:true},503);}
  if(!session) return reply({error:"Please sign in again"},401);
  if(!["admin","super_admin"].includes(session.role) || !hasPermission(session,"dashboard.view")) return reply({error:"Administrator access required"},403);
  const input:unknown=await request.json().catch(()=>null);
  if(!isDashboardLayout(input)) return reply({error:"Invalid dashboard layout"},400);
  const layout={...input,revision:crypto.randomUUID()};
  if(input.revision && (input.topMenu===undefined || input.attendanceTitlePosition===undefined)) {
    const previous=await readDashboardLayout(env.DB);
    layout.topMenu ??= previous.topMenu;
    layout.attendanceTitlePosition ??= previous.attendanceTitlePosition;
  }
  const value=JSON.stringify(layout);
  const result=input.revision
    ? await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND json_extract(value,'$.revision')=?").bind(value,layoutKey,input.revision).run()
    : await env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(layoutKey,value).run();
  if(!result.meta.changes) return reply({error:"Another administrator saved a layout. Refresh before editing again."},409);
  return reply({layout},200);
}
