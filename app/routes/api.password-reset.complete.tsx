import type { ActionFunctionArgs } from "react-router";
import { digestHex, hashPassword, isSameOrigin } from "../lib/auth.server";
type Env={DB:D1Database;CACHE:KVNamespace};
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!isSameOrigin(request)) return Response.json({success:false,error:"Invalid request origin"},{status:403});
 const env=context.cloudflare.env as Env; let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request"},{status:400});}
 const token=typeof body?.token==="string"?body.token:""; const password=typeof body?.password==="string"?body.password:"";
 if(!/^[0-9a-f]{64}$/i.test(token)||password.length<12||password.length>256) return Response.json({success:false,error:"Use a valid reset link and a password of at least 12 characters."},{status:400});
 const tokenHash=await digestHex(token);
 const reset=await env.DB.prepare("SELECT id,staff_id FROM staff_password_resets WHERE token_hash=? AND used_at IS NULL AND expires_at>datetime('now') LIMIT 1").bind(tokenHash).first<{id:number;staff_id:number}>();
 if(!reset) return Response.json({success:false,error:"This reset link or OTP is invalid or expired."},{status:400});
 const hashed=await hashPassword(password);
 const result=await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE id=? AND used_at IS NULL AND expires_at>datetime('now')").bind(reset.id).run();
 if(!result.meta.changes) return Response.json({success:false,error:"This reset link or OTP has already been used."},{status:400});
 await env.DB.prepare("UPDATE staff_auth SET password_hash=?,password_salt=?,iterations=? WHERE staff_id=?").bind(hashed.passwordHash,hashed.passwordSalt,hashed.iterations,reset.staff_id).run();
 await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL").bind(reset.staff_id).run();
 let cursor:string|undefined;
 do{const page=await env.CACHE.list({prefix:"auth:session:",cursor});cursor=page.list_complete?undefined:page.cursor;for(const item of page.keys){const raw=await env.CACHE.get(item.name);if(!raw)continue;try{if(Number(JSON.parse(raw).staffId)===Number(reset.staff_id))await env.CACHE.delete(item.name);}catch{await env.CACHE.delete(item.name);}}}while(cursor);
 return Response.json({success:true,message:"Password updated. Please sign in again."},{headers:{"Cache-Control":"no-store"}});
}
