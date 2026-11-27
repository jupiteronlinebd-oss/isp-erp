export type PopDisplayLabels={pop:string|null;master:string|null;sub:string|null};
export const noPopLabels:PopDisplayLabels={pop:null,master:null,sub:null};
export function validPopDisplayLabel(value:unknown):string|null{
 if(typeof value!=="string")return null;
 const label=value.normalize("NFC").trim();
 return label.length>0&&label.length<=40&&!/[\u0000-\u001f\u007f<>]/.test(label)?label:null;
}
export async function readPopDisplayLabels(db:D1Database):Promise<PopDisplayLabels>{
 const rows=await db.prepare("SELECT key,value FROM settings WHERE key IN ('pop_label','master_pop_label','sub_pop_label')").all<{key:string;value:string}>();
 const values=new Map((rows.results??[]).map(row=>[row.key,validPopDisplayLabel(row.value)]));
 return {pop:values.get("pop_label")??null,master:values.get("master_pop_label")??null,sub:values.get("sub_pop_label")??null};
}
