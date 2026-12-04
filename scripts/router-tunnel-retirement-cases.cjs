const assert=require('node:assert/strict');
module.exports=async function retirementCases({fixture,setCurrent,save,identity,profile,config,pool,download,origin}){
 const leases=f=>f.sql.prepare("SELECT key,value FROM settings WHERE key LIKE 'mikrotik.tunnel.lease.v1.%'").all();
 const requests=(f,operation)=>f.state.providerCalls.filter(row=>row.path.endsWith('/'+operation));
 async function ready(){const f=fixture();setCurrent(f);f.env.ROUTER_TUNNEL_PROVISIONER=f.provider;await f.call(7,{operation:'save_pool',revision:0,pool});await save(f);await identity(f);const r=await f.call(7,{operation:'prepare',revision:1});assert.equal(r.status,200);return f;}
 const retire=(f,extra={})=>f.call(7,{operation:'retire',revision:profile(f).value.revision,confirmDisconnect:true,...extra});
 {
  const f=await ready();let issued=await f.call(7,{operation:'installer',revision:profile(f).value.revision});assert.equal(issued.status,200);
  const token=issued.body.installer.line.match(/Bearer ([a-f0-9]{64})/)[1],before=profile(f),oldKey=before.value.publicKey;
  assert.equal((await retire(f,{confirmDisconnect:false})).status,400);assert.deepEqual(profile(f),before);assert.equal(requests(f,'retire').length,0);
  assert.equal((await retire(f,{revision:before.value.revision-1})).status,409);assert.equal(requests(f,'retire').length,0);
  // Upgrade an existing reservation without generation only under the exact
  // current owner/profile CAS, then invalidate the ticket before host dispatch.
  const legacy=leases(f)[0],legacyValue=JSON.parse(legacy.value);delete legacyValue.generation;f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(legacyValue),legacy.key);
  let release,dispatched;const waiting=new Promise(resolve=>{dispatched=resolve;}),hold=new Promise(resolve=>{release=resolve;});
  f.state.retireHook=async()=>{dispatched();await hold;};const pending=retire(f);await waiting;
  const during=profile(f).value;assert.equal(during.state,'retiring');assert.equal(during.ticketHash,null);assert.equal(during.receipt,null);assert.equal(JSON.parse(leases(f)[0].value).generation,during.generation);
  assert.equal((await download(new Request(origin+'/api/mikrotik/tunnel-install/7',{headers:{Authorization:'Bearer '+token}}),f.env,7)).status,401);
  assert.equal((await f.call(7,{operation:'installer',revision:during.revision})).status,409);
  release();let result=await pending;assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.profile.state,'retired');assert.equal(leases(f).length,0);
  const retired=profile(f).value;assert.equal(retired.ciphertext,'');assert.equal(retired.publicKey,'');assert.equal(retired.username,'');assert.equal(retired.ticketHash,null);assert.equal(retired.retirement.code,'retired_verified');
  assert.equal((await retire(f)).status,200);assert.equal(requests(f,'retire').length,1,'A completed local retirement is idempotent without another host mutation');
  const other=await save(f,8);assert.equal(other.profile.address,before.value.address,'Another router may reserve the now-released address');
  result=await f.call(7,{operation:'save',revision:retired.revision,poolRevision:1,config:config()});assert.equal(result.status,200,JSON.stringify(result.body));
  const replacement=profile(f).value;assert.notEqual(replacement.address,before.value.address);assert.notEqual(replacement.generation,before.value.generation);assert.notEqual(replacement.publicKey,oldKey,'Reusing WireGuard protocol after retirement creates a fresh keypair');
  assert.equal(JSON.parse(leases(f).find(row=>JSON.parse(row.value).routerId===7).value).generation,replacement.generation);
  assert(!JSON.stringify(result.body).includes('ciphertext'));assert(!JSON.stringify(result.body).includes('privateKey'));
 }
 {
  const f=await ready();f.state.server='retire_lost';let result=await retire(f);assert.equal(result.status,503);assert.equal(result.body.profile.state,'retire_unconfirmed');assert.equal(profile(f).value.ticketHash,null);assert.equal(leases(f).length,1);
  const before=profile(f).value;assert.equal((await f.call(7,{operation:'save',revision:before.revision,poolRevision:1,config:config('sstp')})).status,409);
  // A fresh authenticated status envelope can carry an old exact tombstone;
  // it must reconcile absence without replaying a removal mutation.
  f.state.tombstone.checkedAt=new Date(Date.now()-3600000).toISOString();
  result=await f.call(7,{operation:'status',revision:before.revision});assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.profile.state,'retired');assert.equal(leases(f).length,0);assert.equal(requests(f,'retire').length,1);assert.equal(requests(f,'status').length,1);
  result=await f.call(7,{operation:'save',revision:result.body.profile.revision,poolRevision:1,config:config('sstp')});assert.equal(result.status,200);assert.equal(result.body.profile.config.protocol,'sstp');assert.equal(result.body.profile.secretConfigured,true);
 }
 for(const [name,change] of Object.entries({tenant:{tenantId:'foreign'},router:{routerId:8},profile:{profileId:crypto.randomUUID()},generation:{generation:crypto.randomUUID()},address:{address:'10.77.20.99'},protocol:{protocol:'sstp'},schema:{schemaVersion:2},state:{state:'connected'},code:{code:'prepared'},transport:{transports:['api']},extra:{password:'synthetic-secret'},stale:{checkedAt:new Date(Date.now()-3600000).toISOString()},future:{checkedAt:new Date(Date.now()+60000).toISOString()},falseReplay:{alreadyRetired:false}})){
  const f=await ready();f.state.retireChanges=change;const result=await retire(f);assert.equal(result.status,502,name);assert.equal(result.body.profile.state,'retire_unconfirmed',name);assert.equal(leases(f).length,1,name);assert(profile(f).value.ciphertext,name+' preserves current generation until absence is verified');assert(!JSON.stringify(result.body).includes('synthetic-secret'));
 }
 {
  const f=await ready(),lease=leases(f)[0],foreign={...JSON.parse(lease.value),routerId:8,profileId:crypto.randomUUID()};f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(foreign),lease.key);
  assert.equal((await retire(f)).status,409);assert.equal(requests(f,'retire').length,0,'An unrelated lease cannot be adopted before dispatch');assert.deepEqual(JSON.parse(leases(f)[0].value),foreign);
 }
 {
  const f=await ready();let newer,lease;
  f.state.retireHook=async()=>{const current=profile(f);newer={...current.value,generation:crypto.randomUUID(),revision:current.value.revision+20,state:'prepared',retirement:null};f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(newer),current.key);const old=leases(f)[0];lease={...JSON.parse(old.value),generation:newer.generation};f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(lease),old.key);};
  assert.equal((await retire(f)).status,409);assert.deepEqual(profile(f).value,newer,'Delayed retirement cannot alter a newer generation');assert.deepEqual(JSON.parse(leases(f)[0].value),lease,'Delayed retirement cannot release a newer generation lease');
 }
 {
  const f=await ready(),before=profile(f).value;f.state.retireHook=async()=>{f.state.mayWrite=false;};assert.equal((await retire(f)).status,403);assert.equal(leases(f).length,1,'Current write authorization is rechecked before releasing a reservation');assert.equal(profile(f).value.generation,before.generation);
 }
 {
  const f=await ready(),configured=profile(f).value.serverRouterOsVersion;
  for(const row of f.sql.prepare('SELECT key,value FROM settings').all()){const value=JSON.parse(row.value);if(value.versionSchema===1&&value.routerId===7){value.version='7.24.6';f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(value),row.key);}}
  assert.equal((await retire(f)).status,200);assert.equal(requests(f,'retire')[0].body.routerOsVersion,configured,'Retirement uses the immutable provisioned RouterOS compatibility snapshot');
 }
 for(const code of ['protocol_not_available','assignment_mismatch','openvpn_trust_unverified','l2tp_shared_psk_mismatch','generation_conflict','retirement_unconfirmed','adapter_unconfirmed','bridge_config_invalid','tenant_not_assigned','bridge_receipt_unverified','untrusted_unknown']){
  const f=fixture();setCurrent(f);f.env.ROUTER_TUNNEL_PROVISIONER=f.provider;f.state.errorCode=code;const view=await f.call(7);assert.equal(view.status,200);assert.equal(view.body.provider.available,false);assert(!JSON.stringify(view.body).includes('synthetic-host-secret'));if(code!=='untrusted_unknown')assert.notEqual(view.body.provider.reason,'The VPN server provisioner did not provide a verified capability receipt.');
 }
 console.log('PASS actual tunnel retirement: explicit disconnect confirmation, pre-dispatch ticket revocation, exact-generation lease CAS, verified-only release, historical signed tombstone reconciliation, no mutation replay, fresh replacement secrets/address, delayed/foreign/permission-race guards and fixed safe provider diagnostics.');
};
