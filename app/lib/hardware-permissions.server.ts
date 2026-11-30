import {hardwareAllowed,type HardwareAccess,type HardwareRight} from "./hardware-permissions";
const ready=new WeakSet<D1Database>();
export async function ensureScopeSchema(db:D1Database){
 if(ready.has(db))return;
 try{
  await db.prepare("SELECT sc.branch_id,sc.pop_id,p.grants_json FROM enterprise_staff_scopes sc LEFT JOIN scope_hardware_permissions p ON 0 WHERE 0").bind().all();
 }catch(error){
  if(!/no such table: (?:main\.)?(enterprise_staff_scopes|staff_direct_pop_scopes|scope_hardware_permissions)\b/i.test(String(error)))throw error;
  // Never reconstruct a partially installed access policy as an empty policy.
  const state=await db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('enterprise_staff_scopes','staff_direct_pop_scopes','scope_hardware_permissions')").all();
  if(state.results.length)throw Error("Incomplete Branch/POP access schema");
  const ddl=[
   `CREATE TABLE IF NOT EXISTS staff_direct_pop_scopes (
 id INTEGER PRIMARY KEY,staff_id INTEGER NOT NULL REFERENCES staff(id),pop_id INTEGER NOT NULL REFERENCES pops(id),
 assigned_by INTEGER REFERENCES staff(id),UNIQUE(staff_id,pop_id)
)`,
   `CREATE VIEW IF NOT EXISTS enterprise_staff_scopes AS
 SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes
 UNION ALL SELECT -id AS id,staff_id,NULL AS branch_id,pop_id FROM staff_direct_pop_scopes`,
   `CREATE TRIGGER IF NOT EXISTS require_direct_pop BEFORE INSERT ON staff_direct_pop_scopes BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM pops WHERE id=NEW.pop_id AND branch_id IS NULL) THEN RAISE(ABORT,'not a direct POP') END;
END`,
   `CREATE TRIGGER IF NOT EXISTS preserve_direct_scope BEFORE UPDATE OF branch_id ON pops WHEN NEW.branch_id IS NOT OLD.branch_id AND EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE pop_id=OLD.id) BEGIN SELECT RAISE(ABORT,'remove direct assignments first'); END`,
   `CREATE TABLE IF NOT EXISTS scope_hardware_permissions (
 scope TEXT PRIMARY KEY CHECK(scope GLOB 'branch:[0-9]*' OR scope GLOB 'pop:[0-9]*'),
 grants_json TEXT NOT NULL CHECK(json_valid(grants_json) AND json_type(grants_json)='array')
)`
  ];
  await db.batch(ddl.map(sql=>db.prepare(sql)));
 }
 ready.add(db);
}
export async function hardwareAccess(db:D1Database,actor:{staffId:number;role:string}):Promise<HardwareAccess>{
 const grants=await db.prepare(`SELECT sc.branch_id,sc.pop_id,p.grants_json FROM enterprise_staff_scopes sc
 LEFT JOIN scope_hardware_permissions p ON p.scope=CASE WHEN sc.pop_id IS NULL THEN 'branch:'||sc.branch_id ELSE 'pop:'||sc.pop_id END
 WHERE sc.staff_id=?`).bind(actor.staffId).all<{branch_id:number|null;pop_id:number|null;grants_json:string|null}>();
 return {head:grants.results.length===0&&["admin","super_admin"].includes(actor.role),grants:grants.results};
}
export async function hardwareDeviceAllowed(db:D1Database,access:HardwareAccess,id:number,right:HardwareRight){
 const d=await db.prepare("SELECT branch_id,pop_id,lower(coalesce(device_type,type)) kind FROM network_devices WHERE id=? AND coalesce(status,'')<>'archived'").bind(id).first<{branch_id:number|null;pop_id:number|null;kind:string}>();
 return !!d&&right.split(".")[0]===(d.kind==="router"?"mikrotik":d.kind)&&hardwareAllowed(access,right,d.branch_id,d.pop_id);
}
