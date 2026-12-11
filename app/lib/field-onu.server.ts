import {onuIdentifier,type DeviceIdentifier} from "./device-barcode";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";

const serial=(alias:string)=>`upper(trim(coalesce(${alias}.serial_number,'')))`;
const mac=(alias:string)=>`replace(replace(replace(upper(trim(coalesce(${alias}.learned_mac,''))),':',''),'-',''),' ','')`;
function matches(alias:string,kind:string,value:string){return `((${kind}='serial' AND ${serial(alias)}=${value}) OR (${kind}='mac' AND ${mac(alias)}=${value}))`}

/** Aliases f (task), c (customer), p (package), r (router), o (ONU), d (OLT).
 * The label is evidence only: require fresh observations, an unambiguous PPPoE
 * customer/router, identical Branch/POP, and no conflicting existing mapping.
 */
const eligible=`c.archived_at IS NULL AND r.is_active=1 AND trim(coalesce(c.username,''))<>''
 AND d.branch_id IS r.branch_id AND d.pop_id IS r.pop_id
 AND lower(coalesce(d.device_type,d.type))='olt' AND lower(coalesce(d.status,''))<>'archived'
 AND o.status='online' AND datetime(o.last_seen_at)>=datetime('now','-15 minutes') AND datetime(o.last_seen_at)<=datetime('now','+5 seconds')
 AND NOT EXISTS(SELECT 1 FROM network_workspace_devices owner WHERE owner.device_id=d.id AND owner.tenant_id<>f.tenant_id)
 AND NOT EXISTS(SELECT 1 FROM customer_network_devices conflict WHERE conflict.customer_id=c.id AND conflict.status!='retired' AND conflict.router_id IS NOT NULL AND conflict.router_id<>r.id)
 AND NOT EXISTS(SELECT 1 FROM customers other LEFT JOIN packages op ON op.id=other.package_id
   WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(trim(other.username))=lower(trim(c.username))
   AND coalesce(nullif(other.mikrotik_router_id,0),nullif(op.mikrotik_router_id,0))=r.id)
 AND NOT EXISTS(SELECT 1 FROM nms_onu_pppoe_mappings m WHERE m.onu_id=o.id AND m.customer_id IS NOT NULL
   AND (m.customer_id<>c.id OR lower(trim(coalesce(m.pppoe_username,'')))<>lower(trim(c.username))))
 AND NOT EXISTS(SELECT 1 FROM nms_onu_pppoe_mappings other_map WHERE other_map.customer_id=c.id AND other_map.onu_id<>o.id)`;
const customerJoins=`JOIN customers c ON c.id=f.customer_id LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=coalesce(nullif(c.mikrotik_router_id,0),nullif(p.mikrotik_router_id,0))`;
const unique=(kind:string,value:string)=>`NOT EXISTS(SELECT 1 FROM nms_olt_onus other_onu WHERE other_onu.id<>o.id AND ${matches("other_onu",kind,value)})`;

export const pendingOnuValidSql=`EXISTS(SELECT 1 FROM field_dispatch_onu_confirmations b
 ${customerJoins} JOIN nms_olt_onus o ON o.id=b.onu_id JOIN network_devices d ON d.id=o.olt_device_id
 WHERE b.tenant_id=f.tenant_id AND b.task_id=f.id AND b.staged_by=f.assigned_to AND b.confirmed_at IS NULL
 AND ${eligible} AND ${matches("o","b.identifier_kind","b.identifier_value")} AND ${unique("b.identifier_kind","b.identifier_value")})`;
export const noPendingOnuSql="NOT EXISTS(SELECT 1 FROM field_dispatch_onu_confirmations b WHERE b.tenant_id=f.tenant_id AND b.task_id=f.id)";

export type FieldOnu={id:number;serial_number:string|null;learned_mac:string|null;pon_port_key:string;olt_name:string};
export async function findFieldOnu(db:D1Database,tenant:string,task:number,staff:number,head:boolean,input:unknown){
 const identifier=onuIdentifier(input);
 if(!identifier)throw new Response("Enter an ONU serial number or MAC from its label",{status:400});
 const candidate=await db.prepare(`WITH label(kind,value) AS (VALUES(?,?))
 SELECT o.id,o.serial_number,o.learned_mac,o.pon_port_key,d.name AS olt_name
 FROM field_dispatch_tasks f ${customerJoins} CROSS JOIN label
 JOIN nms_olt_onus o ON ${matches("o","label.kind","label.value")} JOIN network_devices d ON d.id=o.olt_device_id
 WHERE f.tenant_id=? AND f.id=? AND f.assigned_to=? AND f.completed_at IS NULL
 AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL}) AND ${eligible} AND ${unique("label.kind","label.value")}
 LIMIT 2`).bind(identifier.kind,identifier.value,tenant,task,staff,Number(head),staff).all<FieldOnu>();
 if(candidate.results.length!==1)throw new Response("A unique, recently online ONU in this customer's Branch/POP is required. Resolve any existing customer or ONU mapping conflict in NMS first.",{status:409});
 return {onu:candidate.results[0],identifier};
}
export function fieldOnuProof(row:{onu_id:number;identifier_kind:string;identifier_value:string}|null){
 return row?JSON.stringify([row.onu_id,row.identifier_kind,row.identifier_value]):"";
}
export function stageOnuStatement(db:D1Database,tenant:string,task:number,staff:number,onu:number,identifier:DeviceIdentifier){
 return db.prepare(`INSERT INTO field_dispatch_onu_confirmations(tenant_id,task_id,onu_id,identifier_kind,identifier_value,staged_by)
 SELECT ?,?,?,?,?,? WHERE changes()=1
 ON CONFLICT(tenant_id,task_id) DO UPDATE SET onu_id=excluded.onu_id,identifier_kind=excluded.identifier_kind,
 identifier_value=excluded.identifier_value,staged_by=excluded.staged_by,staged_at=CURRENT_TIMESTAMP WHERE confirmed_at IS NULL`)
 .bind(tenant,task,onu,identifier.kind,identifier.value,staff);
}
