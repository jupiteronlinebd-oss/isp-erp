/** Isolated runtime test of the real /api/session-location action and token parser.
 * Uses memory-only KV/D1/auth doubles: no production sessions, GPS, or network.
 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';
import {createRequire} from 'node:module';
const ts=createRequire(import.meta.url)('typescript');
function loadTs(path, imports={}) {
 const code=ts.transpileModule(readFileSync(path,'utf8'), {
   fileName:path, compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
 }).outputText;
 const exports={};
 runInNewContext(code,{
   exports,require(id){assert.ok(Object.hasOwn(imports,id),'unexpected import '+id);return imports[id]},
   crypto:webcrypto,TextEncoder,URL,Request,Response,console
 },{filename:path,timeout:5000});
 return exports;
}
const auth=loadTs('app/lib/auth.server.ts');
assert.equal(typeof auth.readSessionToken,'function');
const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64);
const users=new Map([[a,{staffId:101,role:'staff'}],[b,{staffId:202,role:'staff'}],
 [c,{staffId:303,role:'staff'}]]);
const cache=new Map(),events=[],revoked=new Set();
let mode='alert';
const env={
 CACHE:{get:async key=>cache.get(key)??null,put:async(key,value)=>{cache.set(key,value)}},
 DB:{prepare(query){return {bind(...params){return {
   first:async()=>({mode}),
   all:async()=>({results:[{id:1,name:'Test location',latitude:23,longitude:90,radius_m:100}]}),
   run:async()=>{
     assert.match(query,/INSERT INTO staff_geo_session_checkpoints/);
     events.push({staffId:params[0],type:params[1],verdict:params[2]});
     return {success:true};
   }
 }}}}}
};
const authStubs={
 getStaffSession:async(_env,request)=>{
   const token=auth.readSessionToken(request);
   return token&&!revoked.has(token)?users.get(token)??null:null;
 },
 isSameOrigin:auth.isSameOrigin,
 refreshStaffGeoVerification:async()=>true,
 destroyAdminSession:async(_env,request)=>{revoked.add(auth.readSessionToken(request))},
 digestHex:auth.digestHex,
 isStaffGeoEnforced:async()=>true,
 staffGeoPolicyMode:async()=>mode,
 readSessionToken:auth.readSessionToken
};
const geoStubs={
 assessLoginLocation:lat=>({verdict:lat<0?'outside':'inside',nearest_location_id:1}),
 geoLoginDecision:(policy,verdict)=>verdict==='outside'?(policy==='block'?'block':'alert'):'allow'
};
const route=loadTs('app/routes/api.session-location.tsx',{
 '../lib/auth.server':authStubs,'../lib/hrm-login-geofence':geoStubs
});
function request(token,{cookie=false,lat=23,origin='https://erp.jupiterbd.net',stamp=Date.now()}={}){
 const headers={Origin:origin,'Content-Type':'application/json'};
 if(token)headers[cookie?'Cookie':'Authorization']=cookie?'jupiter_session='+token:'Bearer '+token;
 return new Request('https://erp.jupiterbd.net/api/session-location',{
   method:'POST',headers,body:JSON.stringify({latitude:lat,longitude:90,accuracy:25,captured_at:stamp})
 });
}
const execute=async req=>route.action({request:req,context:{cloudflare:{env}}});
const success=async req=>{
 const r=await execute(req);assert.equal(r.status,200,'expected success but received '+r.status);
};
await success(request(a));
assert.equal(events.length,1);
await success(request(a));
assert.equal(events.length,1,'unchanged verdict for one token is sampled once');
await success(request(b));
assert.equal(events.length,2,'distinct native bearer-only sessions must not share audit sampling');
assert.deepEqual(events.map(e=>e.staffId),[101,202]);
await success(request(a,{lat:-23}));
assert.equal(events.length,3,'verdict change must log');
assert.equal(events[2].verdict,'outside');
await success(request(c,{cookie:true}));
assert.equal(events.length,4,'browser cookie session must log independently');
const keys=[...cache.keys()];
assert.equal(keys.length,3);
for(const key of keys){
 assert.match(key,/^auth:geo:sample:[a-f0-9]{64}$/);
 for(const token of [a,b,c])assert.ok(!key.includes(token),'raw token cannot appear in sample key');
}
assert.equal((await execute(request(null))).status,401,'missing auth must fail closed');
assert.equal((await execute(request('d'.repeat(64)))).status,401,'invalid auth must fail closed');
assert.equal((await execute(request(a,{origin:'https://untrusted.example'}))).status,403);
assert.equal((await execute(request(a,{stamp:Date.now()-120000}))).status,400);
assert.equal(events.length,4,'rejected calls cannot insert audit rows');
mode='block';
const blocked=await execute(request(b,{lat:-23}));
assert.equal(blocked.status,403);
assert.ok(revoked.has(b),'block must revoke the session');
assert.equal(events.length,5);
assert.equal(events[4].type,'geofence_block');
assert.equal((await execute(request(b))).status,401,'revoked auth must fail closed');
console.log('PASS: isolated GPS audit bearer/cookie isolation, verdict change, block/revocation, invalid and stale requests');
