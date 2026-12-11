import type {UiTable} from "./ui-types";
import {normalizeRosterLayout,type ListName,type ListLayout,type ListItem} from "./list-layout";
export async function tableSettings(db:D1Database,list:ListName){
 try{const row=await db.prepare("SELECT t.value AS config FROM erp_ui_publication p JOIN erp_ui_revisions r ON r.id=p.revision_id,json_each(r.config_json,'$.tables') t WHERE p.singleton=1 AND json_extract(t.value,'$.key')=?").bind(list).first<{config:string}>();
 return row?JSON.parse(row.config) as UiTable:null;}catch(e){if(String(e).includes("no such table: erp_ui_publication"))return null;throw e;}
}
export async function mergeTable(db:D1Database,list:ListName,layout:ListLayout,table:UiTable|null){
 layout=normalizeRosterLayout(list,layout);
 if(!table)return layout;
 const grants=(await db.prepare("SELECT resource_key FROM erp_ui_capabilities WHERE resource_kind='column' AND verb='view'").all<{resource_key:string}>()).results;
 const restricted=new Set(grants.map(g=>g.resource_key));
 const originals=new Map(layout.items.filter(v=>v.place==="column").map(v=>[v.id,{...v,resourcePermission:restricted.has(list+"."+v.id)?"ui.resource.column."+list+"."+v.id+".view":v.resourcePermission||""}]));
 // A staff member's explicit V4 list edit supersedes the older published
 // presentation. Resource grants still come from the current capability map.
 // Explicit repaired/saved Billing presentation supersedes the old publication.
 // Initial/pre-V4 layouts still inherit its labels, then retain the original
 // required-field upgrade. This transient distinction is never persisted.
 const inheritedBilling=list==="billing"&&layout.billingPublicationInherited===true;
 if(layout.rosterVersion===4&&(layout.rosterOrder==="custom"||(list==="clients"&&layout.clientRosterVersion===1)||(list==="billing"&&layout.billingRosterVersion===1&&!inheritedBilling)))return {...layout,items:layout.items.map(item=>item.place==="column"?originals.get(item.id)!:item)};
 const columns:ListItem[]=[];
 for(const col of table.columns){const item=originals.get(col.key);if(!item)continue;originals.delete(col.key);columns.push({...item,label:col.label.en,labelBn:col.label.bn,showByDefault:col.visible,enabled:item.enabled&&col.visible,resourcePermission:restricted.has(list+"."+col.key)?"ui.resource.column."+list+"."+col.key+".view":""});}
 return normalizeRosterLayout(list,{...layout,...(inheritedBilling?{billingRosterVersion:undefined}:{}),items:[...columns,...originals.values(),...layout.items.filter(i=>i.place!=="column")]});
}

/** Capture policy data before authorizing a write; compare stamp after permission
 * reads and append condition/values to the same mutation transaction. A concurrent
 * publication or resource edit must fail CAS, rather than use stale grants. */
const policySchemaSql="SELECT group_concat(name,',') FROM (SELECT name FROM sqlite_master WHERE type='table' AND name IN ('erp_ui_publication','erp_ui_revisions','erp_ui_capabilities') ORDER BY name)";
export async function readListPolicyGuard(db:D1Database){
 const schema=await db.prepare(policySchemaSql).first<Record<string,string|null>>();
 const names=String(Object.values(schema||{})[0]||"");
 const sql=[policySchemaSql,
  "SELECT value FROM settings WHERE key='staff_list_layout_v1:clients'",
  "SELECT value FROM settings WHERE key='staff_list_layout_v1:billing'"];
 if(names.split(',').includes('erp_ui_publication'))sql.push("SELECT revision_id FROM erp_ui_publication WHERE singleton=1");
 if(names.includes('erp_ui_publication')&&names.includes('erp_ui_revisions'))sql.push("SELECT json_extract(r.config_json,'$.tables') FROM erp_ui_publication p JOIN erp_ui_revisions r ON r.id=p.revision_id WHERE p.singleton=1");
 if(names.split(',').includes('erp_ui_capabilities'))sql.push("SELECT json_group_array(json_array(resource_kind,resource_key,verb,permission_id)) FROM (SELECT resource_kind,resource_key,verb,permission_id FROM erp_ui_capabilities WHERE resource_kind IN ('column','action','field') ORDER BY resource_kind,resource_key,verb,permission_id)");
 const rows=await Promise.all(sql.map(query=>db.prepare(query).first<Record<string,string|number|null>>()));
 const values=rows.map(row=>Object.values(row||{})[0]??null);
 return {condition:sql.map(query=>"("+query+") IS ?").join(" AND "),values,stamp:JSON.stringify(values)};
}
