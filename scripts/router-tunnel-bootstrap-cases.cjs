const assert=require('node:assert/strict');
module.exports=async function bootstrapCases({fixture,setCurrent,identity,profile,config,pool,download,origin,credentials,tenant,master}){
 const requests=(f,operation)=>f.state.providerCalls.filter(row=>row.path.endsWith('/'+operation));
 async function saved(protocol,changes={}){
  const f=fixture();setCurrent(f);f.env.ROUTER_TUNNEL_PROVISIONER=f.provider;
  f.sql.exec("UPDATE erp_mikrotik_routers SET connection_mode='api'");
  assert.equal((await f.call(7,{operation:'save_pool',revision:0,pool})).status,200);
  const c={...config(protocol),clientCertificate:'',...changes};
  assert.equal((await f.call(7,{operation:'save',revision:0,poolRevision:1,config:c,...(protocol==='l2tp'?{ipsecSecret:'fixture-only-ipsec-secret'}:{})})).status,200);
  return f;
 }
 async function ticket(f){
  const prepared=await f.call(7,{operation:'prepare',revision:profile(f).value.revision,routerOsVersion:'7.99-fabricated',identityConfirmed:true});
  assert.equal(prepared.status,200,JSON.stringify(prepared.body));
  const issued=await f.call(7,{operation:'installer',revision:prepared.body.profile.revision});assert.equal(issued.status,200,JSON.stringify(issued.body));
  return {issued,token:issued.body.installer.line.match(/Bearer ([a-f0-9]{64})/)[1]};
 }
 const request=(token,id=7)=>new Request(origin+'/api/mikrotik/tunnel-install/'+id,{headers:{Authorization:'Bearer '+token}});
 for(const protocol of ['wireguard','l2tp','sstp','openvpn']){
  const f=await saved(protocol),{issued,token}=await ticket(f),dispatch=requests(f,'prepare')[0].body;
  assert.equal(dispatch.routerOsVersion,null,'An unseen NAT router keeps unknown observed version');
  assert.equal(profile(f).value.serverRouterOsVersion,null);assert.equal(profile(f).value.ticketIdentity,null);
  assert.equal(issued.body.identityConfirmed,false);assert.equal(issued.body.routerOsVersion,null);assert.equal(issued.body.profile.state,'server_ready','Prepared server never fabricates a connected router');
  assert.equal(f.sql.prepare("SELECT count(*) count FROM settings WHERE key LIKE 'mikrotik.transport.identity.%'").get().count,0,'No posted/declared identity is enrolled');
  assert.equal((await download(request(token,8),f.env,8)).status,401);
  const response=await download(request(token),f.env,7);assert.equal(response.status,200);const source=await response.text();
  assert(!source.includes('actualIdentity'));assert.match(source,/RouterOS version has not been validated/);
  assert(!/\/system (?:script|scheduler)|src-address=|check-certificate=no/.test(source));
  if(protocol==='openvpn'){assert.equal(dispatch.config.openvpnCompatibility,'routeros7');assert.equal(dispatch.config.clientCertificate,'');assert.match(source,/certificate=none/);assert.match(source,/verify-server-certificate=yes/);}
  assert.equal((await download(request(token),f.env,7)).status,401,'NAT bootstrap remains single use');
 }
 {
  const f=await saved('openvpn',{openvpnCompatibility:undefined});
  const denied=await f.call(7,{operation:'prepare',revision:1});assert.equal(denied.status,400);assert.match(denied.body.error,/Select RouterOS v6 or v7/);
  assert.equal(requests(f,'prepare').length,0);assert.equal(profile(f).value.state,'prepared','An absent compatibility choice fails before any dispatch');
  await identity(f);const {token}=await ticket(f);assert(!Object.hasOwn(requests(f,'prepare')[0].body.config,'openvpnCompatibility'),'Legacy immutable config omission is retained');
  assert.equal((await download(request(token),f.env,7)).status,200,'Legacy config can use actually confirmed RouterOS version');
 }
 for(const protocol of ['wireguard','openvpn']){
  const f=await saved(protocol);await identity(f,7,'KNOWN-SYSTEM','6.49.18');const denied=await f.call(7,{operation:'prepare',revision:1});
  assert.equal(denied.status,400,protocol);assert.equal(requests(f,'prepare').length,0);assert.equal(profile(f).value.state,'prepared');
 }
 {
  const f=await saved('openvpn',{openvpnCompatibility:'routeros6'});f.state.listeners={openvpn:{openvpnCompatibility:'routeros6',auth:'SHA1'}};
  const {token}=await ticket(f),source=await (await download(request(token),f.env,7)).text();
  assert.equal(requests(f,'prepare')[0].body.routerOsVersion,null);assert.match(source,/ovpnAuth "sha1"/);assert(!source.includes('$major != 6'));
 }
 {
  const f=await saved('openvpn',{openvpnCompatibility:'routeros6'});await identity(f);
  const denied=await f.call(7,{operation:'prepare',revision:1});assert.equal(denied.status,409,'Legacy choice cannot silently target a modern SHA256 listener');
  assert.equal(requests(f,'prepare').length,0);assert.equal(profile(f).value.state,'prepared');
  f.state.listeners={openvpn:{openvpnCompatibility:'routeros6',auth:'SHA1'}};const {token}=await ticket(f);
  assert.equal(requests(f,'prepare')[0].body.routerOsVersion,'7.24.5');assert.match(await (await download(request(token),f.env,7)).text(),/ovpnAuth "sha1"/);
 }
 {
  const f=await saved('wireguard'),{token}=await ticket(f);await identity(f);
  assert.equal((await download(request(token),f.env,7)).status,409,'Adding a known hardware pin requires a new ticket');
  const renewed=await f.call(7,{operation:'installer',revision:profile(f).value.revision});assert.equal(renewed.status,200);
  const knownToken=renewed.body.installer.line.match(/Bearer ([a-f0-9]{64})/)[1];
  f.sql.exec("DELETE FROM settings WHERE key LIKE 'mikrotik.transport.identity.v1.%'");
  assert.equal((await download(request(knownToken),f.env,7)).status,409,'A known hardware pin cannot disappear behind an outstanding ticket');
 }
 {
  const f=await saved('sstp'),before=profile(f);
  const denied=await f.call(7,{operation:'save',revision:before.value.revision,poolRevision:1,config:config('sstp'),username:'unsafe account'});
  assert.equal(denied.status,400);assert.match(denied.body.error,/Tunnel account must/);assert.deepEqual(profile(f),before,'A rejected new input cannot change existing encrypted credentials or reservations');
  const scope=credentials.routerTunnelCredentialScope(tenant,7,before.value.createdOperation,before.value.generation);
  const secrets=JSON.parse(await credentials.decryptRouterPassword(before.value.ciphertext,master,scope));secrets.username='legacy account';
  const legacy={...before.value,username:secrets.username,ciphertext:await credentials.encryptRouterPassword(JSON.stringify(secrets),master,scope)};
  f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(legacy),before.key);
  const existing=await f.call(7);assert.equal(existing.status,200);assert.equal(existing.body.profile.username,'legacy account');
  const prepare=await f.call(7,{operation:'prepare',revision:legacy.revision});assert.equal(prepare.status,400);assert.match(prepare.body.error,/Tunnel account must/);
  assert.equal(requests(f,'prepare').length,0);assert.deepEqual(profile(f).value,legacy,'A historical unsupported account is readable and remains unchanged; prepare fails before dispatch');
 }
 console.log('PASS actual NAT bootstrap: API-only/unseen-router prepare and single-use download for all four protocols, no fabricated observed identity/version, immutable declared OpenVPN choice, legacy observed-version compatibility, pre-dispatch mismatch refusal and known-pin addition/removal fencing.');
};
