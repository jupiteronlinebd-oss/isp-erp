// Tenant configuration comes exclusively from the request's installation database.
export const optionFields = {
  billing_status:"billing-status", protocol_type:"protocol-type", connection_type:"connection-type",
  client_type:"client-type", district:"district", upazila:"upazila"
} as const;
type Option={category:unknown;name:unknown;code?:unknown;status?:unknown};
export function optionValue(row:Option){
  const name=String(row.name);
  const key=String(row.code||name).trim().toLowerCase();
  if(row.category==="protocol-type")return key.replace(/\s+/g,"-");
  if(row.category==="billing-status")return key;
  return name;
}
export function configurationChoices(rows:readonly Option[],category:string){
  return rows.filter(r=>r.category===category&&(!r.status||r.status==="active")).map(r=>({value:optionValue(r),label:String(r.name)}));
}
export const choicesSql="SELECT category,name,code,status FROM config_options WHERE category IN ('billing-status','protocol-type','connection-type','client-type','district','upazila') ORDER BY name";
export const billingChoicesSql="SELECT lower(coalesce(nullif(code,''),name)) AS value,name AS label,description FROM config_options WHERE category='billing-status' AND status='active' ORDER BY name";
export async function invalidConfiguration(db:D1Database,input:Record<string,unknown>,current:Record<string,unknown>={}){
 const {results}=await db.prepare(choicesSql).all<Option>();
 for(const [field,category] of Object.entries(optionFields)){
  const value=String(input[field]??"").trim();
  if(value&&value!==String(current[field]??"")&&!configurationChoices(results,category).some(o=>o.value===value))return field;
 }
 return null;
}
export function configuredProtocols<T extends {protocols:string[]}>(policy:T|null,rows:readonly Option[]):T|null{
 if(!policy)return null;
 const choices=configurationChoices(rows,"protocol-type");
 return {...policy,protocols:policy.protocols.filter(p=>choices.some(o=>o.value===p)),configuredProtocolChoices:choices};
}
