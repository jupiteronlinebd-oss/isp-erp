// Collection switches belong to the verified installation's existing settings store.
// Pausing collection never revokes credentials or changes a device's saved feature policy.
export const collectorControlKey = "network.collector.control.v1";
export const collectorDevicePrefix = "network.collector.device.";
// Keep existing policy value formats for compatibility. Rotate an opaque revision
// in the same batch as each authorized save, so returning to the same value
// cannot revive a read lease issued before a pause or assignment change.
export const collectorPolicyRevisionKey = (key: string) => "network.collector.policy-revision." + key;
// Shared OLT/Switch read revision snapshot and SQL fence. Router protocol unchanged.
export const inspectorRevisionFence=" AND (SELECT value FROM settings WHERE key=?) IS ? AND (SELECT value FROM settings WHERE key=?) IS ? AND (SELECT value FROM settings WHERE key=?) IS ?";
export async function inspectorPolicyRevisions(db:D1Database,device:string){
 const masterKey=collectorPolicyRevisionKey(collectorControlKey),deviceKey=collectorPolicyRevisionKey(collectorDevicePrefix+"inspector."+device);
 // Inventory overlays also honor the underlying workspace device switch.
 // Its revision must be bound, even if that switch returns to the same value.
 const inventoryKey=device.startsWith("inventory:")?collectorPolicyRevisionKey(collectorDevicePrefix+"device."+device.slice(10)):null;
 const row=await db.prepare("SELECT (SELECT value FROM settings WHERE key=?) AS master,(SELECT value FROM settings WHERE key=?) AS device,(SELECT value FROM settings WHERE key=?) AS inventory")
   .bind(masterKey,deviceKey,inventoryKey).first<{master:string|null;device:string|null;inventory:string|null}>();
 if(!row)throw Error("Collection policy revision unavailable");
 return {master:row.master,device:row.device,inventory:row.inventory,args:[masterKey,row.master,deviceKey,row.device,inventoryKey,row.inventory]};
}
export const collectionKinds = ["inventory", "telemetry", "collector", "device", "inspector"] as const;
export type CollectionKind = (typeof collectionKinds)[number];
export type CollectorControl = {
  enabled: boolean;
  primary_node_id: string | null;
  backup_node_id: string | null;
  failover_enabled: boolean;
  offline_after_seconds: number;
};
export const collectorControlDefaults = (): CollectorControl => ({
  enabled: true,
  primary_node_id: null,
  backup_node_id: null,
  failover_enabled: false,
  offline_after_seconds: 180,
});
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function validCollectorControl(value: unknown): value is CollectorControl {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return Object.keys(v).length === 5 && typeof v.enabled === "boolean" &&
    typeof v.failover_enabled === "boolean" &&
    [v.primary_node_id, v.backup_node_id].every(id => id === null || typeof id === "string" && uuid.test(id)) &&
    !(v.primary_node_id && v.primary_node_id === v.backup_node_id) &&
    (!v.failover_enabled || !!v.primary_node_id && !!v.backup_node_id) &&
    Number.isSafeInteger(v.offline_after_seconds) && Number(v.offline_after_seconds) >= 60 && Number(v.offline_after_seconds) <= 3600;
}
export async function readCollectorControl(db: D1Database) {
  const row = await db.prepare("SELECT value FROM settings WHERE key=?").bind(collectorControlKey).first<{ value: string | null }>();
  const version = row?.value ?? null;
  // A missing setting uses the legacy default; a present NULL row is invalid.
  if (!row) return { ...collectorControlDefaults(), version, valid: true };
  if (version === null) return { ...collectorControlDefaults(), enabled: false, version, valid: false };
  let value: unknown;
  try { value = JSON.parse(version); } catch { /* invalid stored policy fails closed */ }
  return validCollectorControl(value)
    ? { ...value, version, valid: true }
    : { ...collectorControlDefaults(), enabled: false, version, valid: false };
}
export type CollectorNodeState = { id: string; pop_id: number; enabled: number; enrolled: number; online: number; capabilities: string };
export function nodeCanRead(node: CollectorNodeState | undefined) {
  if (!node || node.enabled !== 1 || node.enrolled !== 1) return false;
  try { const caps: unknown = JSON.parse(node.capabilities); return Array.isArray(caps) && caps.includes("inspector-snmp-read"); }
  catch { return false; }
}
export function selectCollectorNode(control: CollectorControl, nodes: CollectorNodeState[]) {
  const primary = nodes.find(node => node.id === control.primary_node_id);
  const backup = nodes.find(node => node.id === control.backup_node_id);
  const primaryReady = nodeCanRead(primary), backupReady = nodeCanRead(backup) && primary?.pop_id === backup?.pop_id;
  const primaryEnrolled = primary?.enabled === 1 && primary.enrolled === 1;
  const selected = !control.enabled || !primaryEnrolled ? null : primaryReady && primary?.online === 1 ? primary.id
    : control.failover_enabled && backupReady && backup?.online === 1 ? backup.id : null;
  return { selected_node_id: selected, automatic_handover_available: primaryEnrolled && backupReady,
    selection_only: false as const, handover_scope: "same_pop_read_only_snmp" as const };
}
export async function collectorNodeSelection(db: D1Database, tenant: string, control: CollectorControl) {
  const rows = await db.prepare("SELECT id,pop_id,enabled,token_hash IS NOT NULL AS enrolled,last_seen_at>=datetime('now',?) AS online,capabilities FROM collector_hosts WHERE tenant_id=? AND id IN (SELECT value FROM json_each(?))")
    .bind("-" + control.offline_after_seconds + " seconds", tenant, JSON.stringify([control.primary_node_id, control.backup_node_id])).all<CollectorNodeState>();
  return selectCollectorNode(control, rows.results);
}

// SQL expressions only accept static identifiers from call sites. Values are bound separately.
const uuidSql = (field: string) => {
  const value = `json_extract(policy.value,'$.${field}')`;
  return `(json_type(policy.value,'$.${field}')='null' OR (json_type(policy.value,'$.${field}')='text'
    AND length(${value})=36 AND substr(${value},9,1)='-' AND substr(${value},14,1)='-'
    AND substr(${value},19,1)='-' AND substr(${value},24,1)='-'
    AND length(replace(${value},'-',''))=32 AND replace(${value},'-','') NOT GLOB '*[^0-9a-f]*'))`;
};
export const collectorMasterSql = `coalesce((SELECT CASE WHEN json_valid(policy.value) THEN CASE WHEN json_type(policy.value)='object'
  AND (SELECT count(*) FROM json_each(policy.value))=5
  AND json_type(policy.value,'$.enabled')='true' AND json_type(policy.value,'$.failover_enabled') IN ('true','false')
  AND ${uuidSql("primary_node_id")} AND ${uuidSql("backup_node_id")}
  AND (json_extract(policy.value,'$.primary_node_id') IS NULL OR json_extract(policy.value,'$.backup_node_id') IS NULL
    OR json_extract(policy.value,'$.primary_node_id')<>json_extract(policy.value,'$.backup_node_id'))
  AND (json_type(policy.value,'$.failover_enabled')='false' OR (json_type(policy.value,'$.primary_node_id')='text' AND json_type(policy.value,'$.backup_node_id')='text'))
  AND json_type(policy.value,'$.offline_after_seconds')='integer' AND json_extract(policy.value,'$.offline_after_seconds') BETWEEN 60 AND 3600
  THEN 1 ELSE 0 END ELSE 0 END FROM settings policy WHERE policy.key='${collectorControlKey}'),1)=1`;
export function collectionDeviceSql(kind: CollectionKind, idExpression: string) {
  const id = kind === "inspector" ? "(" + idExpression + ")" : "cast((" + idExpression + ") AS INTEGER)";
  return `coalesce((SELECT CASE WHEN value='1' THEN 1 ELSE 0 END FROM settings WHERE key='${collectorDevicePrefix}${kind}.'||${id}),1)=1`;
}
export function collectionAllowedSql(kind: CollectionKind, idExpression: string) {
  return `(${collectorMasterSql}) AND (${collectionDeviceSql(kind, idExpression)})`;
}
export async function collectionPermitted(db: D1Database, identities: [CollectionKind, string | number][] = []) {
  const where = [collectorMasterSql, ...identities.map(([kind]) => collectionDeviceSql(kind, "?"))];
  const row = await db.prepare("SELECT " + where.map(part => "(" + part + ")").join(" AND ") + " AS enabled")
    .bind(...identities.map(([, id]) => id)).first<{ enabled: number }>();
  return row?.enabled === 1;
}
export function collectorScope(tenant: string, selected: unknown) {
  if (selected !== undefined && selected !== null && selected !== "" && selected !== "all" && selected !== tenant)
    throw Response.json({ error: "This ISP is outside the authenticated installation." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  return { selected: tenant, options: [{ id: tenant, label: "Current ISP" }], multiTenant: false as const };
}
