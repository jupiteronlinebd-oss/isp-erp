#!/usr/bin/env node
/* Actual SQLite profile/CAS/default routing and Ed25519 gateway requests.
 * Synthetic pre-enrolled identity rows; PKI issuance has its own suite. */
const assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const f=require('./test-mikrotik-tunnel.cjs'),registry=require('../app/lib/vpn-nodes.server.ts');
const routing=require('../app/lib/vpn-node-routing.server.ts'),bridge=require('../app/lib/router-tunnel-bridge.server.ts');
const {privateRouterTunnel}=require('../app/lib/router-tunnel-connection.server.ts');
const {metadata,trust}=require('./fixtures/router-tunnel-public-trust.cjs');
const admin={...f.actor,permissions:[...f.actor.permissions,'network.manage']};
const sha=x=>crypto.createHash('sha256').update(x).digest('hex'),b64=x=>Buffer.from(x).toString('base64url');
const original={fetch:global.fetch,session:f.auth.getStaffSession,access:f.workspace.routerAccess,policy:f.workspace.workspacePolicy,overrides:f.visibility.deviceOverrides,feature:f.enterprise.featureEnabled};
let current,requests=[],healthMutation=null,replyMutation=null,connectFailure=false;
const hosts=new Map();
async function denied(operation,status){try{await operation();assert.fail('Expected rejection');}catch(error){assert(error instanceof Response);assert.equal(error.status,status);}}
async function prepareNode(index){
  const draft={name:'Synthetic node '+index,vpnEndpoint:'vpn-'+index+'.fixture.invalid',publicAddress:'8.8.4.'+index,controlOrigin:'https://control-'+index+'.fixture.invalid:8443',controlPort:8443,hostId:'fixture-node-'+index,namespace:'jrt-fixture-'+index,subnetCidr:'10.77.'+(20+index)+'.0/24',gateway:'10.77.'+(20+index)+'.1',allowedPorts:[{protocol:'wireguard',transport:'udp',port:51820},{protocol:'controller',transport:'tcp',port:8443}]};
  let node=await registry.saveVpnNode(current.env,admin,draft);
  const request=await crypto.webcrypto.subtle.generateKey({name:'Ed25519'},true,['sign','verify']),response=await crypto.webcrypto.subtle.generateKey({name:'Ed25519'},true,['sign','verify']);
  const secrets={requestPrivateKeyPkcs8:b64(await crypto.webcrypto.subtle.exportKey('pkcs8',request.privateKey)),requestKeyId:'request-'+index,responsePublicKey:b64(await crypto.webcrypto.subtle.exportKey('raw',response.publicKey)),responseKeyId:'response-'+index};
  const enrollment={enrolledAt:new Date().toISOString(),requestKeyId:secrets.requestKeyId,requestPublicKey:b64(await crypto.webcrypto.subtle.exportKey('raw',request.publicKey)),responseKeyId:secrets.responseKeyId,responsePublicKey:secrets.responsePublicKey,wireguardPublicKey:'A'.repeat(43)+'=',csrPem:'synthetic CSR tested by separate PKI suite',csrSha256:'1'.repeat(64),certificatePem:trust.certificates[0].pem,certificateSha256:trust.certificates[0].sha256,caPem:trust.certificates[0].pem,caSha256:trust.certificates[0].sha256,certificateExpiresAt:new Date(Date.now()+3600000).toISOString()};
  const cipher=await registry.sealVpnSecret(current.env,f.tenant,node.id,'node-identity',JSON.stringify(secrets));
  current.sql.prepare("UPDATE vpn_nodes SET lifecycle='active',enrollment_json=?,secrets_ciphertext=? WHERE id=?").run(JSON.stringify(enrollment),cipher,node.id);
  node=await registry.loadVpnNodePublic(current.env,admin,node.id);hosts.set(node.controlOrigin,{node,request,response,secrets});return node;
}
async function signedReply(host,wire,body,status=200){
  const {signature,...unsigned}=wire;assert(await crypto.webcrypto.subtle.verify('Ed25519',host.request.publicKey,Buffer.from(signature,'base64url'),Buffer.from(bridge.canonicalTunnelJson(unsigned))));
  const envelope={schemaVersion:1,hostId:host.node.hostId,keyId:host.secrets.responseKeyId,timestamp:new Date().toISOString(),nonce:wire.nonce,operation:wire.operation,path:wire.path,requestHash:sha(bridge.canonicalTunnelJson(unsigned)),status,body};
  if(replyMutation)replyMutation(envelope);
  return{...envelope,signature:b64(await crypto.webcrypto.subtle.sign('Ed25519',host.response.privateKey,Buffer.from(bridge.canonicalTunnelJson(envelope))))};
}
(async()=>{
  current=f.fixture();
  f.auth.getStaffSession=async()=>admin;
  f.workspace.routerAccess=async(_env,_actor,id,write)=>{if(id===9||current.state.blocked||write&&!current.state.mayWrite)throw Response.json({error:'Outside location'},{status:403});return {tenant:f.tenant,router:{id,branch_id:1,pop_id:2},access:{head:true,grants:[]},mayWrite:true};};
  f.workspace.workspacePolicy=async()=>({policy:{routes:[{key:'tunnel_rest',enabled:true}],tabs:['routers']}});
  f.visibility.deviceOverrides=async()=>current.state.disabled;f.enterprise.featureEnabled=async()=>true;
  // No registry migration keeps the pre-existing backend functional.
  assert.equal((await current.call(7)).status,200);assert.equal(await routing.readVpnNodeDefault(current.env,f.tenant),null);
  current.sql.exec('CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);');
  for(const path of ['migrations/2026-12-03-vpn-node-registry.sql','migrations/2026-12-03-vpn-node-authorities.sql'])current.sql.exec(fs.readFileSync(path,'utf8'));
  current.env.ROUTER_TUNNEL_PROVISIONER=current.provider;
  assert.equal((await current.call(7,{operation:'save_pool',revision:0,pool:f.pool})).status,200);
  assert.equal((await current.call(7,{operation:'save',revision:0,poolRevision:1,config:f.config()})).status,200);
  const legacy=f.profile(current,7).value;assert.equal(legacy.nodeId,undefined);
  const a=await prepareNode(1),b=await prepareNode(2);
  global.fetch=async(url,options)=>{
    if(connectFailure)throw Error('Synthetic TLS/network failure with private data');
    const host=hosts.get(new URL(url).origin);assert(host,'Only the saved tenant node origin is used');assert.equal(options.redirect,'error');
    const wire=JSON.parse(options.body??Buffer.from(options.headers["X-Jupiter-VPN-Request"],"base64url").toString());requests.push({origin:new URL(url).origin,wire});let result;
    if(wire.path.endsWith('/node-health')){
      assert.deepEqual(Object.keys(wire.body).sort(),['schemaVersion','tenantId','nodeId','configurationSha256','challenge'].sort());
      result={...wire.body,hostId:host.node.hostId,checkedAt:new Date().toISOString(),version:'router-tunnel-host-v1',ready:true,protocols:[{protocol:'wireguard',ready:true,code:'verified',listeners:[{transport:'udp',port:51820}],sessions:{active:0,observed:true,basis:'recent-handshake-180s'}}]};if(healthMutation)healthMutation(result);
    }else if(wire.path.endsWith('/rest')){
      assert.equal(wire.body.nodeId,undefined);assert.equal(wire.body.transport,'direct_rest');
      const body='[{"name":"fixture-private-router"}]',ct='application/json';
      const meta={...wire.body,address:wire.body.serverName,status:200,checkedAt:new Date().toISOString(),code:'private_rest_response',bodyLength:Buffer.byteLength(body),bodySha256:sha(body),contentType:ct};
      return new Response(body,{headers:{'Content-Type':ct,'X-Jupiter-VPN-Response':b64(JSON.stringify(await signedReply(host,wire,meta)))}});
    }else if(wire.path.endsWith('/connect')){
      assert.equal(wire.body.nodeId,undefined);assert.equal(wire.body.tenantId,f.tenant);
      return Response.json(await signedReply(host,wire,{code:'private_connection_refused'},409),{status:409});
    }else if(wire.path.endsWith('/capabilities')){
      assert.equal(wire.body.nodeId,undefined);
      const m=metadata(f.origin,protocol=>({...f.config(protocol),endpoint:host.node.vpnEndpoint}));
      result={schemaVersion:1,tenantId:f.tenant,routerId:wire.body.routerId,protocols:['wireguard'],idempotent:true,checkedAt:new Date().toISOString(),...m,listeners:m.listeners.filter(x=>x.protocol==='wireguard')};
    }else{
      assert.equal(wire.body.nodeId,undefined,'Host RPC shape remains unchanged');
      const provider=await current.provider.fetch(new Request('https://provider.invalid'+wire.path,{method:'POST',body:JSON.stringify(wire.body)}));result=await provider.json();
    }
    return Response.json(await signedReply(host,wire,result));
  };
  const challenge='test-node-health-challenge-32';
  const good=await bridge.probeVpnNodeController(current.env,a,challenge);assert.equal(good.code,'controller_ready');assert.equal(good.health.signatureVerified,true);assert.equal(good.health.tlsVerified,true);assert.equal(good.health.externalIngressVerified,false);assert.equal(good.health.ingressEvidenceSha256,null);assert.equal(good.protocols[0].sessions.active,0);
  for(const mutation of [r=>r.nodeId=b.id,r=>r.configurationSha256='0'.repeat(64),r=>r.challenge='another-challenge',r=>r.checkedAt=new Date(Date.now()-70000).toISOString(),r=>r.protocols[0].listeners[0].port=52999,r=>r.protocols[0].code='not_ready',r=>r.protocols[0].sessions.active=1000001,r=>r.ready=false,r=>r.protocols.push(r.protocols[0])]){
    healthMutation=mutation;const bad=await bridge.probeVpnNodeController(current.env,a,challenge);assert.equal(bad.code,'controller_unverified');assert.equal(bad.health.signatureVerified,false);assert.equal(bad.health.hostReady,false);assert.deepEqual(bad.protocols,[]);
  }
  healthMutation=r=>{r.ready=false;r.protocols[0]={...r.protocols[0],ready:false,code:'native_setup_incomplete',sessions:{active:null,observed:false,basis:'recent-handshake-180s'}};};
  const incomplete=await bridge.probeVpnNodeController(current.env,a,challenge);assert.equal(incomplete.health.signatureVerified,true);assert.equal(incomplete.health.hostReady,false);assert.equal(incomplete.code,'native_setup_incomplete');healthMutation=null;
  replyMutation=r=>r.requestHash='0'.repeat(64);assert.equal((await bridge.probeVpnNodeController(current.env,a,challenge)).health.signatureVerified,false);replyMutation=null;
  connectFailure=true;const disconnected=await bridge.probeVpnNodeController(current.env,a,challenge);assert.equal(disconnected.health.tlsVerified,false);assert(!JSON.stringify(disconnected).includes('private data'));connectFailure=false;
  // Defaults affect only new profiles, including legacy-null bindings.
  await routing.setVpnNodeDefault(current.env,admin,a.id,a.revision);
  assert.equal((await routing.selectVpnNodeForTunnel(current.env,f.tenant,null)).id,a.id);
  assert.equal(await routing.selectVpnNodeForTunnel(current.env,f.tenant,legacy),null);
  const before=current.state.providerCalls.length;const legacyView=await current.call(7);assert.equal(legacyView.body.selectedNodeId,null);assert.equal(current.state.providerCalls.length,before+1,'Legacy service binding is preserved');
  let view=await current.call(8);assert.equal(view.body.selectedNodeId,a.id);assert.equal(view.body.nodePoolManaged,true);assert.equal(view.body.mayManagePool,false);assert.equal(view.body.pool.cidr,a.subnetCidr);
  let saved=await current.call(8,{operation:'save',revision:0,poolRevision:a.configurationRevision,nodeId:a.id,config:{...f.config('wireguard',8),endpoint:a.vpnEndpoint,managementCidrs:[a.subnetCidr]}});assert.equal(saved.status,200,JSON.stringify(saved.body));
  const p=f.profile(current,8).value;assert.equal(p.nodeId,a.id);assert.equal(p.nodeConfigurationSha256,a.configurationSha256);assert.equal(p.address,'10.77.21.2');
  const lease=current.sql.prepare("SELECT key,value FROM settings WHERE key LIKE ?").get('%node.'+a.id+'.'+p.address);assert(lease);assert.equal(JSON.parse(lease.value).nodeId,a.id);
  await routing.setVpnNodeDefault(current.env,admin,b.id,b.revision);assert.equal((await routing.selectVpnNodeForTunnel(current.env,f.tenant,null)).id,b.id);assert.equal((await routing.selectVpnNodeForTunnel(current.env,f.tenant,p)).id,a.id);
  await denied(()=>routing.selectVpnNodeForTunnel(current.env,f.tenant,p,b.id),409);await denied(()=>routing.selectVpnNodeForTunnel(current.env,'foreign-tenant',null),403);
  current.sql.exec("INSERT INTO erp_mikrotik_routers VALUES(10,'Fixture C','fixture.invalid','','','router_agent',1,1,2);INSERT INTO mikrotik_managed_routers VALUES('owner_standalone',10,NULL);");
  saved=await current.call(10,{operation:'save',revision:0,poolRevision:b.configurationRevision,nodeId:b.id,config:{...f.config('wireguard',10),endpoint:b.vpnEndpoint,managementCidrs:[b.subnetCidr]}});assert.equal(saved.status,200,JSON.stringify(saved.body));assert.equal(f.profile(current,10).value.address,'10.77.22.2');
  assert.equal((await current.call(8,{operation:'save_pool',revision:1,pool:f.pool})).status,409);
  requests=[];const legacyDispatchCount=current.state.providerCalls.length;await f.identity(current,8);
  saved=await current.call(8,{operation:'prepare',revision:p.revision});assert.equal(saved.status,200,JSON.stringify(saved.body));assert(requests.some(r=>r.wire.path.endsWith('/prepare')));assert(requests.every(r=>r.origin===a.controlOrigin));assert.equal(current.state.providerCalls.length,legacyDispatchCount+1,'Only the synthetic host applies the bound request');
  const active=f.profile(current,8).value;
  const privateRoute=await privateRouterTunnel(current.env,f.tenant,8,active.address,null);assert(privateRoute);
  requests=[];const response=await privateRoute.rest(443,'/rest/system/identity','GET','Basic Zml4dHVyZTpwYXNz',null,5000);assert.equal(response.status,200);assert.match(await response.text(),/fixture-private-router/);assert.equal(requests[0].origin,a.controlOrigin);assert.equal(requests[0].wire.body.generation,active.generation);
  await assert.rejects(privateRoute.connect('api',8728,5000),/refused the selected API port/);assert.equal(requests.at(-1).origin,a.controlOrigin);
  assert.equal(await privateRouterTunnel(current.env,f.tenant,8,'8.8.4.1',null),null,'Ordinary direct routes remain direct');
  const bound={tenantId:f.tenant,nodeId:a.id,configurationSha256:a.configurationSha256};
  const provider=bridge.approvedTunnelProvisioner(current.env,bound);const request=()=>new Request('https://provider.invalid/v1/router-tunnels/capabilities',{method:'POST',body:JSON.stringify({schemaVersion:1,tenantId:f.tenant,routerId:8})});
  for(const invalid of ['disabled','changed','expired']){
    const row=current.sql.prepare('SELECT lifecycle,configuration_sha256,enrollment_json FROM vpn_nodes WHERE id=?').get(a.id);
    if(invalid==='disabled')current.sql.prepare("UPDATE vpn_nodes SET lifecycle='disabled' WHERE id=?").run(a.id);
    if(invalid==='changed')current.sql.prepare('UPDATE vpn_nodes SET configuration_sha256=? WHERE id=?').run('0'.repeat(64),a.id);
    if(invalid==='expired'){const e=JSON.parse(row.enrollment_json);e.certificateExpiresAt=new Date(Date.now()-1000).toISOString();current.sql.prepare('UPDATE vpn_nodes SET enrollment_json=? WHERE id=?').run(JSON.stringify(e),a.id);}
    const count=requests.length;assert.equal((await provider.fetch(request())).status,409);await assert.rejects(privateRoute.assertCurrent(),/tunnel changed/);assert.equal(requests.length,count,'Invalidated bindings never fall through to a legacy or direct route');
    current.sql.prepare('UPDATE vpn_nodes SET lifecycle=?,configuration_sha256=?,enrollment_json=? WHERE id=?').run(row.lifecycle,row.configuration_sha256,row.enrollment_json,a.id);
  }
  // Write-time authority survives scope changes after the initial read.
  for(const table of ['enterprise_staff_scopes','staff_branch_scopes']){
    const batch=current.env.DB.batch;current.env.DB.batch=async statements=>{current.env.DB.batch=batch;current.sql.exec('INSERT INTO '+table+' VALUES(1)');return batch(statements);};
    await denied(()=>routing.setVpnNodeDefault(current.env,admin,a.id,a.revision),409);assert.equal(await routing.readVpnNodeDefault(current.env,f.tenant),b.id);current.sql.exec('DELETE FROM '+table);
  }
  current.state.disabled=['vpn.field.routerNode'];view=await current.call(8);assert.equal(view.body.nodeChoices,undefined);
  const hidden=new Request(f.origin+'/api/mikrotik/tunnel?router_id=8&node_id='+b.id);assert.equal((await f.handle(hidden,current.env)).status,403);current.state.disabled=[];
  assert(!JSON.stringify(view.body).includes('privateKeyPkcs8'));assert(!JSON.stringify(current.sql.prepare('SELECT after_json FROM erp_audit_logs').all()).includes('privateKeyPkcs8'));
  console.log('PASS managed VPN node routing: actual SQLite/CAS/encrypted identity, new-profile defaults only, fixed saved node/configuration/lease binding, signed nonce/scope/freshness/native health, strict incomplete evidence, tenant/role/scope races, direct and legacy preservation, private REST/API node routing, disabled/changed/expired pre-dispatch refusal and hidden selector denial.');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{global.fetch=original.fetch;f.auth.getStaffSession=original.session;f.workspace.routerAccess=original.access;f.workspace.workspacePolicy=original.policy;f.visibility.deviceOverrides=original.overrides;f.enterprise.featureEnabled=original.feature;current?.sql.close();});
