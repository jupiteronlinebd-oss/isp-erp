// Actual HTTP-handler and encryption tests with public-only synthetic CA data.
const assert=require('node:assert/strict');
const {trust,rotatedTrust,metadata}=require('./fixtures/router-tunnel-public-trust.cjs');
module.exports=async function trustCases({fixture,setCurrent,identity,profile,config,pool,download,origin,credentials,tenant,master,pure}){
 const count=(f,operation)=>f.state.providerCalls.filter(row=>row.path.endsWith('/'+operation)).length;
 const request=token=>new Request(origin+'/api/mikrotik/tunnel-install/7',{headers:{Authorization:'Bearer '+token}});
 async function initial(protocol='sstp'){
  const f=fixture();setCurrent(f);f.env.ROUTER_TUNNEL_PROVISIONER=f.provider;
  assert.equal((await f.call(7,{operation:'save_pool',revision:0,pool})).status,200);
  if(protocol!=='l2tp')assert.equal((await f.call(7,{operation:'save',revision:0,poolRevision:1,config:config(protocol)})).status,200);
  return f;
 }
 async function issue(f){
  const prepared=await f.call(7,{operation:'prepare',revision:profile(f).value.revision});assert.equal(prepared.status,200,JSON.stringify(prepared.body));
  const issued=await f.call(7,{operation:'installer',revision:prepared.body.profile.revision});assert.equal(issued.status,200,JSON.stringify(issued.body));
  return {token:issued.body.installer.line.match(/Bearer ([a-f0-9]{64})/)[1],line:issued.body.installer.line};
 }
 {
  const f=await initial(),page=await f.call(7);
  assert.equal(page.body.provider.installerTrustReady,true);assert.equal(page.body.provider.listeners.length,4);
  assert.deepEqual(page.body.provider.installerCaFingerprints,[trust.certificates[0].sha256]);
  assert.equal(page.body.provider.listeners.find(item=>item.protocol==='wireguard').serverPublicKey,config().serverPublicKey);
  assert(!JSON.stringify(page.body).includes('BEGIN CERTIFICATE'),'Routine browser responses expose fingerprints, not full trust bundles');
  await identity(f);const {line,token}=await issue(f);
  assert(line.indexOf('actualIdentity')<line.indexOf('/certificate find'),'Known hardware pin is checked before certificate writes');
  assert(line.indexOf('/certificate import')<line.indexOf('/tool fetch'),'Approved public CA is embedded before the first HTTPS fetch');
  assert.match(line,/trusted=no/);assert.match(line,/fingerprint="[a-f0-9]{64}"/);assert.match(line,/http-max-redirect-count=0/);assert.match(line,/check-certificate=yes/);
  assert.equal((line.match(/\/tool fetch /g)||[]).length,1,'No untrusted initial network request obtains the CA');
  assert(!/check-certificate=no|trusted=yes\s*\[find\]|\/certificate remove/.test(line));
  const source=await (await download(request(token),f.env,7)).text();
  assert(source.indexOf('/certificate import')<source.indexOf('/interface sstp-client add'),'VPN CA import precedes the TLS client');
  assert.match(source,/verify-server-address-from-certificate=yes/);
  assert.equal(profile(f).value.ticketTrustDigest,null);
 }
 for(const changed of [
  {installerTrust:null},
  {installerTrust:{origin:'https://foreign.fixture.invalid',...trust}},
  {installerTrust:{origin,certificates:[{...trust.certificates[0],sha256:'0'.repeat(64)}]}},
  {installerTrust:{origin,certificates:[{...trust.certificates[0],pem:trust.certificates[0].pem+'-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n'}]}}
 ]){
  const f=await initial();f.state.capabilityChanges=changed;
  const before=profile(f).value,prepared=await f.call(7,{operation:'prepare',revision:before.revision});
  if(prepared.status===200){
   const denied=await f.call(7,{operation:'installer',revision:prepared.body.profile.revision});assert.equal(denied.status,409);
  }else assert.equal(count(f,'prepare'),0,'Unverified capability metadata never dispatches server mutation');
  assert.equal(profile(f).value.ticketHash,null);
  const page=await f.call(7);assert.equal(page.body.provider.installerTrustReady,false);assert(!JSON.stringify(page.body).includes('BEGIN PRIVATE KEY'));
 }
 {
  const f=await initial(),{token}=await issue(f),before=profile(f).value;
  f.state.capabilityChanges={installerTrust:{origin,...rotatedTrust}};
  assert.equal((await download(request(token),f.env,7)).status,409,'A public ERP CA change invalidates the outstanding ticket');
  assert.deepEqual(profile(f).value,before,'A refused download does not consume or change the encrypted profile');
  delete f.state.capabilityChanges;f.state.listeners={sstp:{serverTrust:rotatedTrust}};
  assert.equal((await download(request(token),f.env,7)).status,409,'VPN server CA change also invalidates the outstanding ticket');
 }
 {
  const f=await initial(),{token}=await issue(f);
  f.state.disabledByRole.admin=['action.installer'];
  f.state.capabilityHook=async()=>{f.sql.exec("UPDATE staff SET role='admin'");};
  assert.equal((await download(request(token),f.env,7)).status,403,'Role changes while checking the host use the current role visibility policy');
  assert(profile(f).value.ticketHash,'A denied request releases no credentials and consumes no ticket');
 }
 {
  const f=await initial('l2tp'),result=await f.call(7,{operation:'save',revision:0,poolRevision:1,config:config('l2tp')});
  assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(count(f,'enrollment'),1);assert.equal(count(f,'prepare'),0);
  const record=profile(f).value,scope=credentials.routerTunnelCredentialScope(tenant,7,record.createdOperation,record.generation);
  const secrets=JSON.parse(await credentials.decryptRouterPassword(record.ciphertext,master,scope));
  assert.equal(secrets.ipsecSecret,'fixture-only-enrolled-ipsec-secret');
  const enrollment=f.state.providerCalls.find(row=>row.path.endsWith('/enrollment')).body;
  assert.equal(enrollment.generation,record.generation);assert.equal(enrollment.profileId,record.profileId);assert.deepEqual(enrollment.pool,pool);
  assert(!JSON.stringify(result.body).includes(secrets.ipsecSecret));
  for(const row of f.sql.prepare('SELECT value FROM settings').all())assert(!row.value.includes(secrets.ipsecSecret));
  for(const row of f.sql.prepare('SELECT after_json FROM erp_audit_logs').all())assert(!row.after_json.includes(secrets.ipsecSecret));
  const again=await f.call(7,{operation:'save',revision:record.revision,poolRevision:1,config:config('l2tp'),ipsecSecret:''});
  assert.equal(again.status,200);assert.equal(count(f,'enrollment'),1,'An existing encrypted secret is retained without another enrollment');
 }
 for(const change of [{generation:crypto.randomUUID()},{tenantId:'foreign'},{pool:{...pool,gateway:'10.77.20.9'}},{ipsecSecret:'line\nbreak'},{checkedAt:new Date(Date.now()-61000).toISOString()},{unexpected:true}]){
  const f=await initial('l2tp');f.state.enrollmentChanges=change;
  const before=f.sql.prepare('SELECT count(*) n FROM settings').get().n;
  const denied=await f.call(7,{operation:'save',revision:0,poolRevision:1,config:config('l2tp')});assert.equal(denied.status,502);
  assert.equal(count(f,'enrollment'),1);assert.equal(count(f,'prepare'),0);assert.equal(f.sql.prepare('SELECT count(*) n FROM settings').get().n,before,'An invalid private receipt reserves neither profile nor address');
  assert(!JSON.stringify(denied.body).includes('fixture-only-enrolled-ipsec-secret'));
 }
 {
  const f=await initial('l2tp');f.state.enrollmentHook=async()=>{f.state.mode=false;};
  const denied=await f.call(7,{operation:'save',revision:0,poolRevision:1,config:config('l2tp')});assert.equal(denied.status,404);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM settings WHERE key LIKE 'mikrotik.tunnel.profile.%' OR key LIKE 'mikrotik.tunnel.lease.%'").get().n,0,'OFF during enrollment is checked before saving encrypted secrets or reserving an IP');
 }
 {
  const f=await initial('l2tp');delete f.env.ROUTER_TUNNEL_PROVISIONER;
  const saved=await f.call(7,{operation:'save',revision:0,poolRevision:1,config:config('l2tp'),ipsecSecret:'manual-existing-server-secret'});
  assert.equal(saved.status,200);assert.equal(count(f,'enrollment'),0,'Manual existing PSK remains compatible when the provisioner is absent');
 }
 assert.throws(()=>pure.validateTunnelTrustBundle({certificates:[trust.certificates[0],trust.certificates[0]]}),/Approved public CA/);
 const c=config('sstp');assert.throws(()=>pure.buildTunnelScript({routerId:7,profileId:crypto.randomUUID(),pool,address:'10.77.20.2',config:c,secrets:{username:'fixture',password:'fixture'},identity:null}),/Approved VPN server CA/);
 console.log('PASS approved bootstrap trust and private enrollment: exact public DER hashes, CA-before-first-HTTPS command, host-profile matching, origin/CA ticket binding, post-readback role checks, no browser/audit/unencrypted PSK, exact generation scope and pre-reservation refusal. Native RouterOS execution remains separate.');
};
