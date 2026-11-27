import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import ts from "typescript";
import {makeTenantStageConfig} from "./tenant-stage-config.mjs";
const p=JSON.parse(readFileSync(new URL("../wrangler.jsonc",import.meta.url),"utf8"));
const tenant=(tag,n)=>({tenantId:"isp-"+tag,workerName:"stage-isp-"+tag,domains:["erp."+tag+".example.test"],databaseId:n.repeat(8)+"-"+n.repeat(4)+"-"+n.repeat(4)+"-"+n.repeat(4)+"-"+n.repeat(12),cacheNamespaceId:n.repeat(32),credentialScope:tag+"-secrets",buckets:{CUSTOMER_DOCUMENTS:tag+"-docs",BRAND_ASSETS:tag+"-brand",BACKUPS:tag+"-backups",MOBILE_APP_DOWNLOADS:tag+"-mobile"}});
const fixture=()=>({manifest:{schemaVersion:1,tenants:[tenant("a","1"),tenant("b","2")]},tenantId:"isp-a",hostname:"erp.a.example.test",databaseName:"stage-db-a",productionConfig:structuredClone(p),expectedSourceSha:"a".repeat(40)});
const a=makeTenantStageConfig(fixture()),b=makeTenantStageConfig({...fixture(),tenantId:"isp-b",hostname:"erp.b.example.test",databaseName:"stage-db-b"});
assert.equal(a.deployAllowed,false);
assert.equal(a.config.vars.TENANT_STAGE_ID,"isp-a");
assert.equal(a.config.vars.PUBLIC_APP_URL,"https://erp.a.example.test");
assert.equal(a.config.assets.run_worker_first,true);
assert.deepEqual(a.config.triggers.crons,[]);
assert.equal(a.config.workers_dev,false);assert.equal(a.config.preview_urls,false);
assert.equal(a.config.routes,undefined);assert.equal(a.config.account_id,undefined);
assert.notEqual(a.config.d1_databases[0].database_id,b.config.d1_databases[0].database_id);
assert.notEqual(a.config.kv_namespaces[0].id,b.config.kv_namespaces[0].id);
assert.notEqual(a.identity.kv.value,b.identity.kv.value);
assert.equal(a.identity.r2.key,".saas-stage/identity-v1");
assert.equal(a.identity.r2.value,a.identity.kv.value);
assert.equal(b.identity.r2.value,b.identity.kv.value);
assert.notEqual(a.identity.r2.value,b.identity.r2.value);
assert.equal(a.identity.r2.contentType,"application/json");
const reject=edit=>{const f=fixture();edit(f);assert.throws(()=>makeTenantStageConfig(f))};
reject(f=>f.tenantId="unknown");
reject(f=>f.hostname="erp.b.example.test");
reject(f=>f.expectedSourceSha="");
reject(f=>f.productionConfig.d1_databases=[]);
reject(f=>f.manifest.tenants[0].workerName=p.name);
reject(f=>f.databaseName=p.d1_databases[0].database_name);
reject(f=>f.manifest.tenants[0].databaseId=p.d1_databases[0].database_id);
reject(f=>f.manifest.tenants[0].cacheNamespaceId=p.kv_namespaces[0].id);
for(const key of Object.keys(a.config.r2_buckets.reduce((o,r)=>({...o,[r.binding]:1}),{})))reject(f=>f.manifest.tenants[0].buckets[key]=p.r2_buckets[0].bucket_name);
reject(f=>{f.manifest.tenants[0].domains=["erp.jupiterbd.net"];f.hostname="erp.jupiterbd.net"});
reject(f=>f.manifest.tenants[1].databaseId=f.manifest.tenants[0].databaseId);
console.log("PASS isolated staging configuration: distinct bindings, exact domain, reserved production resources, disabled routes and crons");

const aud="a".repeat(64),issuer="https://fixture.cloudflareaccess.com";
const secure=makeTenantStageConfig({...fixture(),accessAudience:aud,accessIssuer:issuer,accessEmails:["reviewer@example.test"]});
assert.equal(secure.config.vars.TENANT_STAGE_ACCESS_ISSUER,issuer);
assert.equal(secure.config.vars.TENANT_STAGE_ACCESS_AUD,aud);
assert.equal(secure.config.vars.TENANT_STAGE_ACCESS_EMAILS,"reviewer@example.test");
assert.equal(secure.deployAllowed,false);
reject(f=>f.accessAudience=aud);
reject(f=>f.accessEmails=["reviewer@example.test"]);
reject(f=>{f.accessAudience="incorrect";f.accessIssuer=issuer;f.accessEmails=["reviewer@example.test"]});
reject(f=>{f.accessAudience=aud;f.accessIssuer=issuer;f.accessEmails=["bad@example.test,other@example.test"]});
reject(f=>{f.accessAudience=aud;f.accessIssuer=issuer;f.accessEmails=[]});
reject(f=>{f.accessAudience=aud;f.accessEmails=["reviewer@example.test"]});
reject(f=>{f.accessAudience=aud;f.accessIssuer="https://fixture.cloudflareaccess.com.attacker.test";f.accessEmails=["reviewer@example.test"]});

// Execute the actual isolated-stage guard, not a duplicate implementation.
const source=readFileSync(new URL("../workers/app.ts",import.meta.url),"utf8");
const start=source.indexOf("type TenantStageEnv =");
const end=source.indexOf("export default {",start);
assert.ok(start>=0&&end>start);
const js=ts.transpileModule(source.slice(start,end)+"\nexports.gate=tenantStageGate;exports.configured=tenantStageConfigured;",{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const exports={};
let jwks,certFetches=0;
runInNewContext(js,{exports,URL,Response,JSON,TextEncoder,TextDecoder,atob,crypto:webcrypto,fetch:async(url,options)=>{
 assert.equal(url,issuer+"/cdn-cgi/access/certs");assert.equal(options.redirect,"error");
 certFetches++;return Response.json(jwks);
}},{timeout:5000});
const {gate,configured}=exports;
const origin=secure.origin,id=secure.tenantId,marker=JSON.stringify([id,origin]);
let reads=0;
const bucket={async get(){reads++;return {size:marker.length,text:async()=>marker}}};
const env={...secure.config.vars,DB:{prepare(){reads++;return {first:async()=>({tenant_id:id,origin})}}},CACHE:{async get(){reads++;return marker}},CUSTOMER_DOCUMENTS:bucket,BRAND_ASSETS:bucket,BACKUPS:bucket,MOBILE_APP_DOWNLOADS:bucket};
const request=new Request(origin+"/login",{headers:{"Cf-Access-Authenticated-User-Email":"reviewer@example.test","Cf-Access-Jwt-Assertion":"forged"}});
const context=(email="reviewer@example.test",audience=aud)=>({access:{aud:audience,getIdentity:async()=>({email})}});
assert.equal(await gate(request,{},{}),null,"legacy production remains unchanged");
assert.equal(configured({TENANT_STAGE_ACCESS_AUD:aud}),true);
for(const [stage,ctx,status] of [
 [env,{},403],[env,context("other@example.test"),403],[env,context("reviewer@example.test","b".repeat(64)),403],
 [env,{access:{aud,getIdentity:async()=>{throw Error("unavailable")}}},403],
 [{...env,TENANT_STAGE_ACCESS_AUD:undefined},context(),503],
 [{...env,TENANT_STAGE_ACCESS_EMAILS:""},context(),503],
 [{...env,TENANT_STAGE_ACCESS_ISSUER:undefined},context(),503],
 [{...env,TENANT_STAGE_ACCESS_ISSUER:"https://other.example.test"},context(),503],
 [{TENANT_STAGE_ACCESS_AUD:aud},context(),503]
]){
 reads=0;assert.equal((await gate(request,stage,ctx))?.status,status);assert.equal(reads,0,"deny before accessing business resources");
}
assert.equal((await gate(new Request("https://wrong.example.test/login"),env,context()))?.status,421);
reads=0;assert.equal(await gate(request,env,context("REVIEWER@example.test",[aud])),null);assert.equal(reads,6);
assert.equal((await gate(request,{...env,CACHE:{get:async()=>null}},context()))?.status,503);
assert.equal((await gate(request,{...env,BACKUPS:{get:async()=>null}},context()))?.status,503);
console.log("PASS stage preview Access audience and operator identity, forged-header denial, no resource reads on denial, binding mismatch and unchanged legacy behavior");

 // Static Assets may drop ctx.access. Prove real RS256 signature verification
 // with local ephemeral keys, including rejection of forged and cross-app tokens.
const pair=await webcrypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
jwks={keys:[{...await webcrypto.subtle.exportKey("jwk",pair.publicKey),kid:"fixture-key",alg:"RS256",use:"sig"}]};
const t=Math.floor(Date.now()/1000);
const claims={iss:issuer,aud:[aud],type:"app",sub:"fixture-reviewer",email:"reviewer@example.test",iat:t-10,nbf:t-10,exp:t+300};
const enc=o=>Buffer.from(JSON.stringify(o)).toString("base64url");
async function jwt(p=claims,h={alg:"RS256",typ:"JWT",kid:"fixture-key"}){
 const value=enc(h)+"."+enc(p);
 return value+"."+Buffer.from(await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5",pair.privateKey,new TextEncoder().encode(value))).toString("base64url");
}
const jwtRequest=token=>new Request(origin+"/login",{headers:{"Cf-Access-Jwt-Assertion":token}});
const validToken=await jwt();
reads=0;assert.equal(await gate(jwtRequest(validToken),env,{}),null);assert.equal(reads,6);assert.equal(certFetches,1);
for(const p of [{iss:"https://other.cloudflareaccess.com"},{aud:["b".repeat(64)]},{exp:t-1},{nbf:t+100},{iat:t+100},{type:"org"},{sub:""},{email:"other@example.test"},{service_token_status:true}]){
 reads=0;assert.equal((await gate(jwtRequest(await jwt({...claims,...p})),env,{}))?.status,403);assert.equal(reads,0);
}
const [h,p,sig]=validToken.split(".");
const forged=h+"."+enc({...claims,sub:"forged-reviewer"})+"."+sig;
reads=0;assert.equal((await gate(jwtRequest(forged),env,{}))?.status,403);assert.equal(reads,0);
assert.equal((await gate(jwtRequest(await jwt(claims,{alg:"none",typ:"JWT",kid:"fixture-key"})),env,{}))?.status,403);
assert.equal((await gate(jwtRequest(await jwt(claims,{alg:"RS256",typ:"JWT",kid:"unknown"})),env,{}))?.status,403);
assert.equal((await gate(jwtRequest(validToken),env,context("other@example.test")) )?.status,403,"Contradictory trusted context cannot use fallback");
assert.equal(certFetches,1,"Cache must be issuer-scoped and avoid repeated certificate fetches");
console.log("PASS Static Assets Access fallback: real RS256 signature, issuer, audience, expiry, identity, no unsigned headers, cross-app denial");
