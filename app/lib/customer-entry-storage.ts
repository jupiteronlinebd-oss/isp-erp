// Installations created with the original layout keep their existing column and its guards.
export async function entryValueTable(db:D1Database):Promise<"customers"|"customer_entry_values"> {
 const row=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='customer_entry_values'").first();
 return row?"customer_entry_values":"customers";
}
export async function attachEntryValues(db:D1Database,record:Record<string,any>){
 record.name_bn=await readCustomerBanglaName(db,Number(record.id));
 if(Object.hasOwn(record,"custom_form_data"))return;
 if(await entryValueTable(db)==="customer_entry_values"){
  const row=await db.prepare("SELECT custom_form_data FROM customer_entry_values WHERE id=?").bind(record.id).first<{custom_form_data:string}>();
  record.custom_form_data=row?.custom_form_data||"{}";
 }
}


export async function readCustomerBanglaName(db:D1Database,id:number):Promise<string|null>{
 try{
  const row=await db.prepare("SELECT name_bn FROM customer_entry_values WHERE id=?").bind(id).first<{name_bn:string|null}>();
  return row?.name_bn??null;
 }catch(error){
  // Legacy workspaces can still open older customer records before the additive migration.
  if(/no such (?:column|table):.*(?:name_bn|customer_entry_values)/i.test(String(error)))return null;
  throw error;
 }
}
