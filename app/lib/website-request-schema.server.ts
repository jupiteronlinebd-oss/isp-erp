// This migration contains a single table and two ordinary indexes.
// Existing intake rows and their permissions are retained.
import intakeMigration from "../../migrations/0099_website_connection_requests.sql?raw";

export async function readWebsiteRequests<T>(db:D1Database,read:()=>Promise<T>):Promise<T>{
 try{return await read();}
 catch(error){
  if(!/no such table: (?:main\.)?website_connection_requests\b/i.test(String(error)))throw error;
  const statements=intakeMigration.replace(/^\s*--[^\n]*/gm,"").split(";").map(sql=>sql.trim()).filter(Boolean);
  await db.batch(statements.map(sql=>db.prepare(sql)));
  return read();
 }
}
