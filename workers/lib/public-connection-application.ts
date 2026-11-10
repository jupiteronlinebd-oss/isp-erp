export async function publicConnectionApplication(request:Request,env:Env):Promise<Response>{
 const origin=request.headers.get("Origin")||"";
 const allowed=["https://jupiterbd.net","https://www.jupiterbd.net"];
 const headers=new Headers({"Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"});
 if(allowed.includes(origin))headers.set("Access-Control-Allow-Origin",origin);
 const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(!allowed.includes(origin))return reply({error:"Origin not allowed"},403);
 if(request.method==="OPTIONS"){headers.set("Access-Control-Allow-Methods","POST, OPTIONS");headers.set("Access-Control-Allow-Headers","Content-Type");return new Response(null,{status:204,headers});}
 if(request.method!=="POST")return reply({error:"Method not allowed"},405);
 const secret=(env as unknown as Record<string,unknown>).PUBLIC_TURNSTILE_SECRET;
 if(typeof secret!=="string"||!secret)return reply({error:"Applications temporarily unavailable"},503);
 let body:Record<string,unknown>;
 try{const raw=await request.text();if(raw.length>8192)return reply({error:"Request too large"},413);body=JSON.parse(raw);if(!body||typeof body!=="object"||Array.isArray(body))throw Error("invalid");}catch{return reply({error:"Invalid request"},400)}
 const field=(key:string,max:number)=>typeof body[key]==="string"?String(body[key]).trim().slice(0,max+1):"";
 const name=field("name",150),phone=field("phone",30),email=field("email",150),address=field("address",500),area=field("area",100),pkg=field("package",100),notes=field("notes",500),token=field("turnstileToken",2048);
 if(name.length<2||name.length>150||!/^(?:\\+?88)?01[3-9][0-9]{8}$/.test(phone)||address.length<5||address.length>500||!area||area.length>100||!pkg||pkg.length>100||notes.length>500||(email&&!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email))||body.consent!==true||!token)return reply({error:"Please check application fields"},400);
 const verification=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:new URLSearchParams({secret,response:token,remoteip:request.headers.get("CF-Connecting-IP")||""})});
 if(!verification.ok)return reply({error:"Verification unavailable"},503);
 const result=await verification.json() as {success?:boolean};if(!result.success)return reply({error:"Verification failed"},403);
 const recent=await env.DB.prepare("SELECT id FROM customer_requests WHERE phone=? AND created_at >= datetime('now','-1 hour') LIMIT 1").bind(phone).first();
 if(recent)return reply({error:"A recent request already exists. Please contact support."},429);
 const number="JBD-REQ-"+crypto.randomUUID().replaceAll("-","").slice(0,16).toUpperCase();
 await env.DB.prepare("INSERT INTO customer_requests(request_number,applicant_name,phone,email,address,requested_package_id,request_type,notes) VALUES(?,?,?,?,?,NULL,'new_connection',?)").bind(number,name,phone,email||null,area+" — "+address,("Website package: "+pkg+"; "+notes).slice(0,2000)).run();
 return reply({success:true,requestNumber:number},201);
}
