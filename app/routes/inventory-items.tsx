import { Form, Link, useActionData, useLoaderData } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

function authorized(s:any){return s.role==="admin"||s.role==="super_admin"||hasPermission(s,"inventory.manage");}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const staff=await getStaffSession(env,request);
 if(!staff)throw new Response("Authentication required",{status:401});
 if(!authorized(staff)&&!hasPermission(staff,"inventory.view"))throw new Response("Inventory permission required",{status:403});
 const wanted=Number(new URL(request.url).searchParams.get("item_id"));
 const id=Number.isSafeInteger(wanted)&&wanted>0?wanted:null;
 const items=await env.DB.prepare("SELECT id,name,category,sku,unit,quantity,min_quantity,unit_price,warehouse_location,supplier FROM inventory_items "+(id?"WHERE id=? ":"")+"ORDER BY id DESC LIMIT 200").bind(...(id?[id]:[])).all();
 return {items:items.results||[],canManage:authorized(staff)};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const staff=await getStaffSession(env,request);
 if(!staff)return Response.json({error:"Authentication required"},{status:401});
 if(!authorized(staff))return Response.json({error:"Inventory manage permission required"},{status:403});
 if(!isSameOrigin(request))return Response.json({error:"Cross-origin request blocked"},{status:403});
 const f=await request.formData();
 const field=(key:string,max=120)=>String(f.get(key)||"").trim().slice(0,max);
 const name=field("name"),category=field("category"),sku=field("sku",80)||null,unit=field("unit",30)||"pcs",location=field("location"),supplier=field("supplier");
 const quantity=Number(f.get("quantity")),price=Number(f.get("price"));
 if(!name||!category||!Number.isSafeInteger(quantity)||quantity<0||quantity>100000000||!Number.isFinite(price)||price<0||price>100000000)return {error:"Valid name, category, quantity and price are required."};
 try{
  const inserted=await env.DB.prepare("INSERT INTO inventory_items(name,category,sku,unit,quantity,unit_price,total_value,warehouse_location,supplier) VALUES(?,?,?,?,?,?,?,?,?)").bind(name,category,sku,unit,quantity,price,quantity*price,location||null,supplier||null).run();
  if(quantity>0)await env.DB.prepare("INSERT INTO inventory_transactions(item_id,type,quantity,unit_price,reference,staff_id,notes) VALUES(?,'in',?,?,?,?,'Initial inventory entry')").bind(inserted.meta.last_row_id,quantity,price,"initial-stock",staff.staffId).run();
  return {success:"Inventory item created."};
 }catch(e){console.error("Inventory item creation failed",e);return {error:"Could not create item. Check SKU uniqueness and inventory tables."};}
}
export default function InventoryItems(){
 const {t}=useUiLanguage();
 const {items,canManage}=useLoaderData<typeof loader>();const result=useActionData<typeof action>();
 return <main style={{maxWidth:1150,margin:"auto",padding:18}}><h1>{t("Inventory Items")}</h1><p>{t("Stock catalog. Device assignment, MAC Lock/Unlock and branch transfers require separate verified workflows.")}</p>
 {canManage&&<Form method="post" style={{display:"flex",gap:10,flexWrap:"wrap",padding:16,background:"#f4f7fb",borderRadius:12,marginBottom:18}}>
 <input name="name" placeholder={t("Item name")} required maxLength={120}/><input name="category" placeholder={t("Category (ONU, Router, Cable)")} required maxLength={120}/><input name="sku" placeholder={t("Unique SKU")}/><input name="unit" defaultValue="pcs" placeholder={t("Unit")}/><input name="quantity" type="number" min="0" step="1" defaultValue="0" required/><input name="price" type="number" min="0" step="0.01" defaultValue="0" required/><input name="location" placeholder={t("Warehouse location")}/><input name="supplier" placeholder={t("Supplier")}/><button type="submit">{t("Add Inventory Item")}</button></Form>}
 {result&&<p role="status">{t(result.error||result.success||"")}</p>}
 <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}><thead><tr>{["Item","Category","SKU","Unit","Stock","Price","Warehouse","Supplier"].map(h=><th key={h} style={{textAlign:"left",padding:10,borderBottom:"1px solid #ddd"}}>{t(h)}</th>)}</tr></thead><tbody>{items.map((x:any)=><tr key={x.id}>{[x.name,x.category,x.sku,x.unit,x.quantity,x.unit_price,x.warehouse_location,x.supplier].map((v:any,i:number)=><td key={i} style={{padding:10,borderBottom:"1px solid #eee"}}>{v??"—"}</td>)}</tr>)}</tbody></table></div><p><Link to="/customers/new">{t("Add New Client")}</Link></p></main>;
}
