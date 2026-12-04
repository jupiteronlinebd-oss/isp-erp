#!/usr/bin/env node
// Real Ed25519 signatures and SQLite transaction predicates, synthetic data.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),ts=require('typescript');
const {DatabaseSync}=require('node:sqlite'),ROOT=path.resolve(__dirname,'..'),cache=new Map();
const sql=new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys=ON;CREATE TABLE staff(id INTEGER PRIMARY KEY);');
for(const file of ['2026-12-03-vpn-node-registry.sql','2026-12-03-vpn-node-authorities.sql']){const text=fs.readFileSync(path.join(ROOT,'migrations',file),'utf8');sql.exec(text);sql.exec(text);}
let race=null;
const DB={prepare(query){let values=[];const s={bind(...v){values=v;return s;},async first(){return sql.prepare(query).get(...values)??null;},async run(){if(race&&query.startsWith('INSERT INTO vpn_node_host_reports')){const operation=race;race=null;operation();}const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};return s;}};
const env={DB,tenant:'report-tenant'},id='11111111-1111-4111-8111-111111111111';
function current(){const row=sql.prepare('SELECT * FROM vpn_nodes WHERE tenant_id=? AND id=?').get(env.tenant,id);return {...JSON.parse(row.config_json),id:row.id,tenantId:row.tenant_id,configurationSha256:row.configuration_sha256,lifecycle:row.lifecycle,enrollment:JSON.parse(row.enrollment_json)};}
function load(file){const full=path.resolve(ROOT,file);if(cache.has(full))return cache.get(full);
 if(path.basename(full)==='installation-identity.server.ts')return {installationTenant:async env=>env.tenant};
 if(path.basename(full)==='vpn-nodes.server.ts')return {loadVpnNodePrivate:async(env,tenant,nodeId)=>{const row=sql.prepare('SELECT id FROM vpn_nodes WHERE tenant_id=? AND id=?').get(tenant,nodeId);if(!row)throw Response.json({error:'Missing node'},{status:404});return {node:current(),secrets:{}};}};
 const exports={};cache.set(full,exports);const code=ts.transpileModule(fs.readFileSync(full,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code,{exports,require:name=>load(path.resolve(path.dirname(full),name+'.ts')),crypto:crypto.webcrypto,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Date,URL,Response,Request,Error,atob,btoa,console},{filename:full});return exports;}
const api=load('app/lib/vpn-node-host-report.server.ts'),bridge=load('app/lib/router-tunnel-bridge.server.ts');
let negatives=0,sequence=0,signing;
const stamp=()=>new Date(Date.now()+(++sequence)).toISOString();
const report=()=>({kind:'vpn-node-host-preparation',state:'prepared',code:'prepared',directory:'/var/lib/erp-vpn-node/fixture',dependencyPlanSha256:'b'.repeat(64),
 packages:[{name:'fixture-package',version:'1.0-1',architecture:'arm64',sha256:'c'.repeat(64),url:'https://archive.ubuntu.com/fixture.deb',bytes:120,
  maintainerScripts:{postinst:'d'.repeat(64),triggers:'e'.repeat(64)},units:['usr/lib/systemd/system/fixture.service'],preservedDirectoryDifferenceCount:2}],
 applyCommand:['sudo','/usr/bin/python3','-I','-B','/var/lib/erp-vpn-node/fixture/source/onboard.py','apply','--directory','/var/lib/erp-vpn-node/fixture','--approve-dependency-plan','b'.repeat(64)],
 stages:[{name:'dependencies',ok:true,code:'prepared'}],activated:false,productionTunnelsVerified:false});
async function signed(changes={}){const body={schemaVersion:1,nodeId:id,configurationSha256:'a'.repeat(64),timestamp:stamp(),nonce:crypto.randomBytes(32).toString('base64url'),report:report(),...changes};
 return {...body,signature:Buffer.from(await crypto.webcrypto.subtle.sign('Ed25519',signing.privateKey,new TextEncoder().encode(bridge.canonicalTunnelJson(body)))).toString('base64url')};}
async function denied(call,status){let error;try{await call();}catch(e){error=e;}assert(error instanceof Response);assert.equal(error.status,status);assert.equal(typeof(await error.json()).error,'string');negatives++;}
async function main(){
 signing=await crypto.webcrypto.subtle.generateKey({name:'Ed25519'},true,['sign','verify']);
 const enrollment={responseKeyId:'response-fixture',responsePublicKey:Buffer.from(await crypto.webcrypto.subtle.exportKey('raw',signing.publicKey)).toString('base64url'),certificateExpiresAt:new Date(Date.now()+86400000).toISOString()};
 sql.prepare("INSERT INTO vpn_nodes(tenant_id,id,config_json,host_id,public_address,lifecycle,configuration_sha256,enrollment_json,change_id,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?,'enrolling',?,?,?,?,?)")
  .run(env.tenant,id,JSON.stringify({name:'Synthetic node'}),'host-fixture','8.8.8.8','a'.repeat(64),JSON.stringify(enrollment),'initial',Date.now(),Date.now());
 const good=await signed();assert.deepEqual(JSON.parse(JSON.stringify(await api.storeVpnNodeHostReport(env,good))),{ok:true,stored:true});
 const received=await api.readVpnNodeHostReport(env,current());assert.equal(received.report.dependencyPlanSha256,'b'.repeat(64));assert.equal(received.report.activated,false);
 assert.equal(sql.prepare('SELECT lifecycle,health_json FROM vpn_nodes').get().lifecycle,'enrolling');assert.equal(sql.prepare('SELECT health_json FROM vpn_nodes').get().health_json,null,'A report cannot grant controller health');
 await denied(()=>api.storeVpnNodeHostReport(env,good),409);
 for(const changes of [{configurationSha256:'f'.repeat(64)},{timestamp:new Date(Date.now()-121000).toISOString()},{timestamp:new Date(Date.now()+60000).toISOString()}])await denied(()=>signed(changes).then(body=>api.storeVpnNodeHostReport(env,body)),409);
 const tampered=await signed();tampered.report.code='forged';await denied(()=>api.storeVpnNodeHostReport(env,tampered),403);
 const altered=await signed();altered.signature=crypto.randomBytes(64).toString('base64url');await denied(()=>api.storeVpnNodeHostReport(env,altered),403);
 const oldKey=signing;signing=await crypto.webcrypto.subtle.generateKey({name:'Ed25519'},true,['sign','verify']);await denied(()=>signed().then(body=>api.storeVpnNodeHostReport(env,body)),403);signing=oldKey;
 const badReports=[{...report(),privateKey:'forbidden'},{...report(),productionTunnelsVerified:true},{...report(),activated:true},{...report(),directory:'/var/lib/../etc'},
  {...report(),applyCommand:['sudo','sh','-c','arbitrary command']},{...report(),applyCommand:report().applyCommand.map((x,i)=>i===9?'0'.repeat(64):x)},
  {...report(),packages:[{...report().packages[0],url:'https://user:password@archive.ubuntu.com/a'}]},
  {...report(),packages:[{...report().packages[0],maintainerScripts:{postinst:'unreviewed'}}]},
  {...report(),packages:[{...report().packages[0],units:['../../bad.service']}]},
  {...report(),packages:[{...report().packages[0],bytes:-1}]},
  {...report(),stages:[{name:'dependencies',ok:true,code:'unsafe\nmessage'}]}];
 for(const bad of badReports)await denied(()=>signed({report:bad}).then(body=>api.storeVpnNodeHostReport(env,body)),400);
 const foreign=await signed();await denied(()=>api.storeVpnNodeHostReport({...env,tenant:'foreign'},foreign),404);
 sql.prepare("UPDATE vpn_nodes SET lifecycle='disabled'").run();await denied(()=>signed().then(body=>api.storeVpnNodeHostReport(env,body)),409);sql.prepare("UPDATE vpn_nodes SET lifecycle='enrolling'").run();
 const before=sql.prepare('SELECT report_json FROM vpn_node_host_reports').get().report_json;
 race=()=>sql.prepare('UPDATE vpn_nodes SET configuration_sha256=?').run('f'.repeat(64));await denied(()=>signed().then(body=>api.storeVpnNodeHostReport(env,body)),409);
 assert.equal(sql.prepare('SELECT report_json FROM vpn_node_host_reports').get().report_json,before);assert.equal(await api.readVpnNodeHostReport(env,current()),null);
 sql.prepare('UPDATE vpn_nodes SET configuration_sha256=?').run('a'.repeat(64));
 const now=await signed({report:{...report(),kind:'vpn-node-host-installation',state:'installed',code:'installed',activated:true,applyCommand:null}});
 assert.equal((await api.storeVpnNodeHostReport(env,now)).stored,true);assert.equal(sql.prepare('SELECT count(*) n FROM vpn_node_host_reports').get().n,1,'Latest-only bounded persistence');
 console.log(`VPN signed host report tests passed: ${negatives} rejection boundaries; actual Ed25519 signatures, SQLite replay/config races, exact command validation and no health elevation.`);
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>sql.close());
