// Installations created with the original layout keep their existing column and its guards.
export async function entryValueTable(db:D1Database):Promise<"customers"|"customer_entry_values"> {
 const row=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='customer_entry_values'").first();
 return row?"customer_entry_values":"customers";
}
export async function attachEntryValues(db:D1Database,record:Record<string,any>){
 if(Object.hasOwn(record,"custom_form_data"))return;
 if(await entryValueTable(db)==="customer_entry_values"){
  const row=await db.prepare("SELECT custom_form_data FROM customer_entry_values WHERE id=?").bind(record.id).first<{custom_form_data:string}>();
  record.custom_form_data=row?.custom_form_data||"{}";
 }
}

