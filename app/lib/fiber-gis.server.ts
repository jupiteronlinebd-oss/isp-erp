import {enterpriseFeatures,canManageFeatures,saveFeature} from "./enterprise-controls.server";
import {hasPermission,type AuthEnv} from "./auth.server";
import {supportTenant} from "./support-assistant.server";
import {verifiedOpticalSource} from "./smart-noc.server";
import {routeVertices,validImagery} from "./fiber-gis";

type Actor=Parameters<typeof hasPermission>[0] & {staffId:number;role:string};
const isAdmin=(actor:Actor)=>["admin","super_admin"].includes(actor.role);
const scope=(alias:string)=>`(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=${alias}.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=${alias}.pop_id)))`;
const feedSource=(assigned=false)=>`FROM nms_splitters s ${assigned?"JOIN nms_fiber_joint_feeds j ON j.splitter_id=s.id":""}
  JOIN fiber_routes f ON (f.from_device_id=s.parent_olt_device_id OR f.to_device_id=s.parent_olt_device_id) ${assigned?"AND f.id=j.route_id":""}
  JOIN network_devices a ON a.id=f.from_device_id JOIN network_devices b ON b.id=f.to_device_id
  WHERE s.parent_splitter_id IS NULL AND s.branch_id IS a.branch_id AND s.branch_id IS b.branch_id
    AND (a.pop_id IS NULL OR a.pop_id IS s.pop_id) AND (b.pop_id IS NULL OR b.pop_id IS s.pop_id)
    AND ${scope("s")} AND ${scope("a")} AND ${scope("b")}`;
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function gisView(env:AuthEnv,actor:Actor){
  const tenant=await supportTenant(env),args=[Number(isAdmin(actor)),actor.staffId];
  const [feeds,drops,imagery,locator]=await Promise.all([
    env.DB.prepare("SELECT s.id AS splitter_id,j.joint_name,j.core_number,j.vertex_index,f.id AS route_id "+feedSource(true)+" ORDER BY s.id").bind(...args,...args,...args).all(),
    isAdmin(actor)||hasPermission(actor,"customers.view")?env.DB.prepare("SELECT o.id AS onu_id,o.olt_device_id,o.pon_port_key,o.onu_key,c.latitude,c.longitude,(SELECT leaf_splitter_id FROM nms_onu_paths WHERE onu_id=o.id) AS splitter_id "+verifiedOpticalSource+" AND c.latitude BETWEEN -90 AND 90 AND c.longitude BETWEEN -180 AND 180 AND EXISTS(SELECT 1 FROM nms_onu_paths path JOIN nms_splitters s ON s.id=path.leaf_splitter_id WHERE path.onu_id=o.id AND s.branch_id IS d.branch_id AND s.pop_id IS d.pop_id) ORDER BY o.id LIMIT 2000").bind(...args).all():{results:[]},
    env.DB.prepare("SELECT template,attribution FROM nms_gis_imagery WHERE tenant_id=?").bind(tenant).first(),
    enterpriseFeatures(env).then(rows=>rows.find(r=>r.id==="otdr"))
  ]);
  return json({otdr:locator?.enabled===true,manageOtdr:!locator?.locked&&await canManageFeatures(env,actor as import("./auth.server").StaffSession),feeds:feeds.results,drops:drops.results,imagery:imagery??null,manageImagery:isAdmin(actor)});
}
export async function gisWrite(env:AuthEnv,actor:Actor,body:Record<string,unknown>){
  const tenant=await supportTenant(env),db=env.DB,args=[Number(isAdmin(actor)),actor.staffId];
  const record=(action:string,id:string,after:unknown)=>db.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) VALUES(?,?,'fiber_gis',?,?)").bind(actor.staffId,action,id,JSON.stringify(after));
  if(body.operation==="gis_otdr"){
    if(!isAdmin(actor)||await db.prepare("SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT staff_id FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first())return json({error:"Head office administrator required"},403);
    if(body.enabled!=="on"&&body.enabled!=="off")return json({error:"Choose On or Off"},400);
    await saveFeature(env,actor as import("./auth.server").StaffSession,"otdr",body.enabled);
    return json({success:true});
  }
  if(body.operation==="gis_imagery"){
    if(!isAdmin(actor))return json({error:"Administrator required"},403);
    const template=String(body.template??"").trim(),attribution=String(body.attribution??"").trim();
    if(template&&(!validImagery(template)||!attribution||attribution.length>180||/[<>]/.test(attribution)))return json({error:"Enter an HTTPS XYZ tile template and plain-text attribution"},400);
    await db.batch([template?db.prepare("INSERT INTO nms_gis_imagery(tenant_id,template,attribution) VALUES(?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET template=excluded.template,attribution=excluded.attribution").bind(tenant,template,attribution):db.prepare("DELETE FROM nms_gis_imagery WHERE tenant_id=?").bind(tenant),record("gis_imagery",tenant,{enabled:!!template})]);return json({success:true});
  }
  if(!isAdmin(actor)&&!hasPermission(actor,"network.nms.topology.manage"))return json({error:"Topology permission required"},403);
  if(body.operation!=="gis_feed")return json({error:"Unknown operation"},400);
  const splitter=Number(body.splitter),route=Number(body.route),core=Number(body.core),vertex=Number(body.vertex),joint=String(body.joint??"").trim();
  if(![splitter,route,core].every(n=>Number.isSafeInteger(n)&&n>0)||!Number.isSafeInteger(vertex)||vertex<0||!joint||joint.length>120)return json({error:"Select the feeder, core and TJ vertex"},400);
  const source=await db.prepare("SELECT f.core_count,f.path_coordinates "+feedSource()+" AND s.id=? AND f.id=? AND f.status<>'retired'").bind(...args,...args,...args,splitter,route).first<{core_count:number;path_coordinates:string}>();
  if(!source)return json({error:"Route and root splitter must share an authorized OLT and service area"},404);
  if(core>source.core_count||vertex>=routeVertices(source.path_coordinates).length)return json({error:"Core or route vertex out of range"},400);
  try{await db.batch([db.prepare("INSERT INTO nms_fiber_joint_feeds(splitter_id,route_id,core_number,vertex_index,joint_name) VALUES(?,?,?,?,?) ON CONFLICT(splitter_id) DO UPDATE SET route_id=excluded.route_id,core_number=excluded.core_number,vertex_index=excluded.vertex_index,joint_name=excluded.joint_name").bind(splitter,route,core,vertex,joint),record("gis_feed",String(splitter),{route,core,vertex,joint})]);}
  catch(error){if(String(error).includes("UNIQUE constraint"))return json({error:"That core is already assigned"},409);throw error}
  return json({success:true});
}
