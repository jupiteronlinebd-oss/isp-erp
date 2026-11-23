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
 if(layout.rosterVersion===4&&layout.rosterOrder==="custom")return {...layout,items:layout.items.map(item=>item.place==="column"?originals.get(item.id)!:item)};
 const columns:ListItem[]=[];
 for(const col of table.columns){const item=originals.get(col.key);if(!item)continue;originals.delete(col.key);columns.push({...item,label:col.label.en,labelBn:col.label.bn,showByDefault:col.visible,enabled:item.enabled&&col.visible,resourcePermission:restricted.has(list+"."+col.key)?"ui.resource.column."+list+"."+col.key+".view":""});}
 return normalizeRosterLayout(list,{...layout,items:[...columns,...originals.values(),...layout.items.filter(i=>i.place!=="column")]});
}
