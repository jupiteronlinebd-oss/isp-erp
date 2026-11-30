import type { ActionFunctionArgs } from "react-router";
import {readWebsiteRequests} from "../lib/website-request-schema.server";
const ORIGIN = "https://jupiterbd.net";
const cors = { "Access-Control-Allow-Origin": ORIGIN, "Vary": "Origin", "Cache-Control": "no-store" };
const reply = (body: unknown, status=200) => Response.json(body,{status,headers:cors});
const clean=(v:unknown,n:number)=>typeof v==="string"?v.trim().slice(0,n):"";
export async function action({request,context}:ActionFunctionArgs) {
 if(request.method==="OPTIONS") return new Response(null,{status:204,headers:{...cors,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type","Access-Control-Max-Age":"86400"}});
 if(request.method!=="POST") return reply({success:false,error:"Method not allowed"},405);
 if(request.headers.get("Origin")!==ORIGIN) return reply({success:false,error:"Origin not allowed"},403);
 if(!request.headers.get("content-type")?.includes("application/json")) return reply({success:false,error:"JSON required"},415);
 if(Number(request.headers.get("content-length")||0)>10000) return reply({success:false,error:"Too large"},413);
 const env=context.cloudflare.env as Env & { WEBSITE_TURNSTILE_SECRET?:string };
 if(!env.WEBSITE_TURNSTILE_SECRET) return reply({success:false,error:"Request service is not configured"},503);
 let b:Record<string,unknown>;
 try {const raw=await request.text();if(new TextEncoder().encode(raw).byteLength>10000)return reply({success:false,error:"Too large"},413);const v=JSON.parse(raw);if(!v||typeof v!=="object"||Array.isArray(v))throw Error();b=v as Record<string,unknown>;}catch{return reply({success:false,error:"Invalid JSON"},400)}
 if(clean(b.website,100)) return reply({success:true,message:"Request received"},202);
 const name=clean(b.name,150),phone=clean(b.phone,30),address=clean(b.address,500);
 const email=clean(b.email,150),pkg=clean(b.package,120),notes=clean(b.notes,1000);
 if(name.length<2||!/^\+?[0-9][0-9\s-]{5,24}$/.test(phone)||address.length<5||email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply({success:false,error:"Please enter valid name, phone and address"},400);
 const ip=clean(request.headers.get("CF-Connecting-IP"),64);
 const token=clean(b.turnstileToken,2048);
 if(!token)return reply({success:false,error:"Verification required"},400);
 const verification=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:new URLSearchParams({secret:env.WEBSITE_TURNSTILE_SECRET,response:token,remoteip:ip})});
 const verdict=await verification.json() as {success?:boolean,hostname?:string};
 if(!verdict.success||verdict.hostname!=="jupiterbd.net")return reply({success:false,error:"Verification failed"},403);
 const db=env.DB;
 const recent=await readWebsiteRequests(db,()=>db.prepare("SELECT COUNT(*) AS n FROM website_connection_requests WHERE ip_address=? AND created_at >= datetime('now','-1 hour')").bind(ip).first<{n:number}>());
 if((recent?.n||0)>=5)return reply({success:false,error:"Too many requests. Please try later."},429);
 const lat=typeof b.latitude==="number"&&b.latitude>=-90&&b.latitude<=90?b.latitude:null;
 const lng=typeof b.longitude==="number"&&b.longitude>=-180&&b.longitude<=180?b.longitude:null;
 const accuracy=typeof b.accuracy==="number"&&b.accuracy>=0&&b.accuracy<=100000?b.accuracy:null;
 const number="JBD-WEB-"+crypto.randomUUID().slice(0,12).toUpperCase();
 await db.prepare("INSERT INTO website_connection_requests(request_number,applicant_name,phone,email,address,package_name,notes,latitude,longitude,gps_accuracy_m,ip_address,user_agent) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
 .bind(number,name,phone,email||null,address,pkg||null,notes||null,lat,lng,accuracy,ip,clean(request.headers.get("User-Agent"),400)).run();
 return reply({success:true,request_number:number},201);
}
export async function loader(){return reply({success:false,error:"Method not allowed"},405)}
