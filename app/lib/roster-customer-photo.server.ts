import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

// Photo presence is presentation metadata only. Do not serialize R2 object
// keys or call the photo endpoint for every customer without a stored photo.
export async function scopedRosterPhotoIds(
 db:D1Database, customerIds:readonly number[], staffId:number, allBranches:boolean,
):Promise<Set<number>> {
 const ids=[...new Set(customerIds.filter(id=>Number.isSafeInteger(id)&&id>0))];
 const photoIds=new Set<number>();
 const scope=allBranches?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
 for(let i=0;i<ids.length;i+=500){
  const batch=ids.slice(i,i+500);
  try {
   const rows=await db.prepare("SELECT c.id FROM customers c WHERE c.archived_at IS NULL AND c.customer_photo_key LIKE 'customers/%' AND c.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))"+scope)
    .bind(JSON.stringify(batch),...(allBranches?[]:[staffId])).all<{id:number}>();
   for(const row of rows.results||[])photoIds.add(Number(row.id));
  } catch {
   // Older installs without the photo column, or transient read errors, keep
   // the existing initials fallback without breaking the roster.
   continue;
  }
 }
 return photoIds;
}
