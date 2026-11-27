import type { ActionFunctionArgs } from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {popId,preparePopPackageChange} from "../lib/pop-finance.server";

export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,db=env.DB;
 const fail=(error:string,status:number)=>Response.json({success:false,error},{status});
 if(request.method!=="POST")return fail("POST required",405);
 if(!isSameOrigin(request))return fail("Same origin required",403);
 const actor=await getStaffSession(env,request);
 if(!actor||!hasPermission(actor,"customers.update"))return fail("Customer edit permission required",403);
 let payload:Record<string,unknown>;
 try{payload=await request.json();if(!payload||typeof payload!=="object")return fail("Invalid JSON",400);}catch{return fail("Invalid JSON",400);}
 const id=popId(payload.customer_id),packageId=popId(payload.new_package_id);
 if(!id||!packageId)return fail("customer_id and new_package_id required",400);
 const admin=["admin","super_admin"].includes(actor.role);
 const scope=admin?"":` AND ${STAFF_CUSTOMER_SCOPE_SQL}`;
 const args=admin?[]:[actor.staffId];
 const c=await db.prepare(`SELECT c.id,c.package_id,c.monthly_bill,c.mikrotik_router_id,p.name AS package_name,p.price AS package_price FROM customers c
   LEFT JOIN packages p ON c.package_id=p.id WHERE c.id=? AND c.archived_at IS NULL ${scope}`)
   .bind(id,...args).first<{id:number;package_id:number|null;monthly_bill:number;mikrotik_router_id:number|null;package_name:string|null;package_price:number|null}>();
 if(!c)return fail("Customer not found",404);
 if(c.package_id===packageId)return fail("Already on this package",409);
 const np=await db.prepare("SELECT id,name,price,speed_mbps FROM packages WHERE id=? AND is_active=1").bind(packageId)
  .first<{id:number;name:string;price:number;speed_mbps:number}>();
 if(!np)return fail("Package not found",404);
 try{
  const change=await preparePopPackageChange(db,c,packageId,c.mikrotik_router_id,actor.staffId);
  const rate=change?.monthlyBill??np.price, prior=change?c.monthly_bill:(c.package_price??0),delta=change?change.prorata.customer/100:rate-prior;
  const type=!c.package_id?"new":rate>prior?"upgrade":rate<prior?"downgrade":"lateral";
  const statements=[
   ...(change?[change.statement(scope,args)]:[]),
   db.prepare(`UPDATE customers AS c SET package_id=?,monthly_bill=?,updated_at=datetime('now') WHERE c.id=? AND c.archived_at IS NULL AND c.package_id IS ?
     AND c.mikrotik_router_id IS ? ${scope} ${change?"AND changes()=1":""}`).bind(packageId,rate,id,c.package_id,c.mikrotik_router_id,...args),
   db.prepare(`INSERT INTO package_changes(customer_id,old_package_id,new_package_id,old_package_name,new_package_name,change_type,
    old_price,new_price,price_difference,requested_by,staff_id,notes) SELECT ?,?,?,?,?,?,?,?,?,'staff',?,? WHERE changes()=1`)
    .bind(id,c.package_id,packageId,c.package_name,np.name,type,prior,rate,delta,actor.staffId,String(payload.notes||"").slice(0,500)||null),
  ];
  const results=await db.batch(statements);
  if(!results[change?1:0].meta?.changes)return fail("Customer/package changed. Refresh and retry.",409);
  return Response.json({success:true,message:"Package "+type+" successful",change_type:type,old_package:c.package_name||"None",
   new_package:np.name,new_price:rate,new_speed_mbps:np.speed_mbps,prorata:change?.prorata??null});
 }catch(error){const message=error instanceof Error?error.message:"";return fail(message.startsWith("A managed POP")||message.startsWith("The old and new")||message.includes("POP wallet")?message:"Package change could not be confirmed.",409);}
}
