// Actual tunnel validation, AES envelope, SQLite CAS and HTTP handler tests.
// The provisioner and staff session are synthetic; no host/router is changed.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const pure=require('../app/lib/mikrotik-tunnel.ts'),credentials=require('../app/lib/mikrotik-credentials.server.ts');
const auth=require('../app/lib/auth.server.ts'),workspace=require('../app/lib/mikrotik-workspace.server.ts'),visibility=require('../app/lib/device-visibility.server.ts');
const enterprise=require('../app/lib/enterprise-controls.server.ts');
const {routerTransportIdentityKeys}=require('../app/lib/mikrotik-transport-identity.server.ts');
const {handleRouterTunnel:handle,handleRouterTunnelInstaller:download}=require('../app/lib/mikrotik-tunnel.server.ts');
const tenant='owner_standalone',origin='https://erp.fixture.invalid',master='ab'.repeat(32);
const {trust,rotatedTrust,metadata}=require('./fixtures/router-tunnel-public-trust.cjs');
const pool={cidr:'10.77.20.0/24',gateway:'10.77.20.1'};
const config=(protocol='wireguard',id=7)=>({protocol,endpoint:'vpn.fixture.invalid',port:{wireguard:51820,l2tp:1701,sstp:443,openvpn:1194}[protocol],interfaceName:'fixture-tunnel-'+id,
  managementCidrs:[pool.cidr],serverPublicKey:protocol==='wireguard'?'A'.repeat(43)+'=':'',clientCertificate:protocol==='openvpn'?'fixture-client':'',keepalive:25,...(protocol==='openvpn'?{openvpnCompatibility:'routeros7'}:{})});
const actor={staffId:1,role:'super_admin',name:'Fixture operator',email:'fixture@example.invalid',permissions:['network.mikrotik.view','network.mikrotik.manage']};
function fixture(){
  const sql=new DatabaseSync(':memory:');sql.exec(`
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
    INSERT INTO staff VALUES(1,'Fixture operator','fixture@example.invalid','super_admin',1);
    CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
    INSERT INTO hrm_staff_account_controls VALUES(1,1,0);
    CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,username TEXT,password_ciphertext TEXT,connection_mode TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
    INSERT INTO erp_mikrotik_routers VALUES(7,'Fixture A','fixture.invalid','','','router_agent',1,1,2),(8,'Fixture B','fixture.invalid','','','router_agent',1,1,2),(9,'Foreign router','fixture.invalid','','','router_agent',1,3,4);
    CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER,created_operation TEXT);INSERT INTO mikrotik_managed_routers VALUES('owner_standalone',7,NULL),('owner_standalone',8,NULL),('foreign_tenant',9,NULL);
    CREATE TABLE ip_networks(network_cidr TEXT,status TEXT);
    CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
  let tail=Promise.resolve();
  const db={prepare(query){let args=[];const s={bind(...v){args=v;return s;},async first(column){const row=sql.prepare(query).get(...args)??null;return column&&row?row[column]:row;},async all(){return {results:sql.prepare(query).all(...args),meta:{changes:0}};},async run(){const result=sql.prepare(query).run(...args);return {results:[],meta:{changes:Number(result.changes)}};}};return s;},batch(statements){const job=tail.then(async()=>{sql.exec('BEGIN');try{const rows=[];for(const s of statements)rows.push(await s.run());sql.exec('COMMIT');return rows;}catch(e){sql.exec('ROLLBACK');throw e;}});tail=job.catch(()=>{});return job;}};
  const env={DB:db,CACHE:{},PAYMENT_POLICY_MODE:'owner_standalone',ERP_INSTALL_ORIGIN:origin,NID_ENCRYPTION_KEY:master};
  const state={disabled:[],disabledByRole:{},blocked:false,mayWrite:true,mode:true,feature:true,server:'server_ready',providerCalls:[],mayManagePool:true};
  const req=(id=7,body,header={})=>new Request(origin+'/api/mikrotik/tunnel?router_id='+id,{method:body?'POST':'GET',headers:{'X-Fixture-Actor':'1',...(body?{'Content-Type':'application/json',Origin:origin}:{}),...header},...(body?{body:JSON.stringify(body)}:{})});
  const call=async(id,body,headers)=>{const response=await handle(req(id,body,headers),env);return {status:response.status,body:await response.json()};};
  const provider={async fetch(request){const b=await request.json();state.providerCalls.push({path:new URL(request.url).pathname,body:b});if(state.server==='http_error')return new Response('fixture',{status:503});
    if(state.errorCode&&(!state.errorOperation||request.url.endsWith('/'+state.errorOperation)))return Response.json({schemaVersion:1,ok:false,code:state.errorCode,message:'synthetic-host-secret must never escape'},{status:409});
    if(request.url.endsWith('/capabilities')){
      if(state.capabilityHook)await state.capabilityHook(b);
      return Response.json({schemaVersion:1,tenantId:b.tenantId,routerId:b.routerId,protocols:Object.keys(pure.tunnelProtocols),idempotent:true,checkedAt:new Date().toISOString(),
        ...metadata(origin,config,state.listeners),...state.capabilityChanges});
    }
    if(request.url.endsWith('/enrollment')){
      assert.deepEqual(Object.keys(b).sort(),['schemaVersion','tenantId','routerId','profileId','generation','protocol','endpoint','port','pool'].sort());
      if(state.enrollmentHook)await state.enrollmentHook(b);
      return Response.json({...b,ipsecSecret:'fixture-only-enrolled-ipsec-secret',checkedAt:new Date().toISOString(),...state.enrollmentChanges});
    }
    if(request.url.endsWith('/retire')){
      assert.deepEqual(Object.keys(b).sort(),['schemaVersion','tenantId','routerId','profileId','generation','pool','address','config','routerOsVersion'].sort(),'Retirement sends only the immutable public profile, never credentials');
      state.tombstone={schemaVersion:1,tenantId:b.tenantId,routerId:b.routerId,profileId:b.profileId,generation:b.generation,address:b.address,protocol:b.config.protocol,state:'retired',checkedAt:new Date().toISOString(),code:'retired_verified',transports:[]};
      if(state.retireHook)await state.retireHook(b);
      if(state.server==='retire_lost')throw Error('fixture lost retirement response');
      return Response.json({...state.tombstone,...state.retireChanges});
    }
    if(request.url.endsWith('/status')&&state.tombstone)return Response.json({...state.tombstone,alreadyRetired:true});
    const result={tenantId:b.tenantId,routerId:b.routerId,generation:b.generation,address:b.address,protocol:b.config.protocol,state:state.server==='connected'?'connected':'server_ready',checkedAt:new Date().toISOString(),code:'fixture_verified',transports:['api','api_ssl','direct_rest','snmp']};
    if(state.server==='foreign')result.routerId=99;if(state.server==='stale')result.checkedAt=new Date(Date.now()-3600000).toISOString();if(state.server==='lost')throw Error('fixture network timeout after dispatch');
    return Response.json(result);
  }};
  return {env,sql,state,req,call,provider};
}
async function identity(f,id=7,value='FIXTURE-SYSTEM-'+id,version='7.24.5'){
  const data={kind:'system-id',value,identity:'fixture-'+id,version,boardName:'CHR',versionSchema:1,tenantId:tenant,routerId:id,actorId:1,confirmedAt:new Date().toISOString()};
  const k=await routerTransportIdentityKeys(tenant,id,data);f.sql.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(k.router,JSON.stringify(data));
}
async function save(f,id=7,protocol='wireguard'){
  const body={operation:'save',revision:0,poolRevision:1,config:config(protocol,id),...(protocol==='l2tp'?{ipsecSecret:'fixture-only-ipsec-secret'}:{})};
  const r=await f.call(id,body);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;
}
function profile(f,id=7){const row=f.sql.prepare("SELECT key,value FROM settings WHERE key LIKE ?").get('mikrotik.tunnel.profile.v1.%.'+id);return {key:row.key,value:JSON.parse(row.value)};}

module.exports={fixture,identity,profile,config,pool,tenant,origin,actor,auth,workspace,visibility,enterprise,handle};
if(require.main===module)(async()=>{
  assert.deepEqual(pure.validateTunnelPool(pool),pool);
  for(const invalid of [{cidr:'0.0.0.0/0',gateway:'1.1.1.1'},{cidr:'203.0.113.0/24',gateway:'203.0.113.1'},{cidr:'10.77.20.1/24',gateway:'10.77.20.1'},{...pool,gateway:'10.77.20.255'},{...pool,gateway:'10.77.21.1'}])assert.throws(()=>pure.validateTunnelPool(invalid));
  assert.equal(pure.nextTunnelAddress(pool,[]),'10.77.20.2');assert.equal(pure.nextTunnelAddress(pool,['10.77.20.2','10.77.20.3']),'10.77.20.4');
  assert.throws(()=>pure.nextTunnelAddress({cidr:'192.168.7.0/30',gateway:'192.168.7.1'},['192.168.7.2']),/pool is full/);
  for(const endpoint of ['10.8.0.2','203.0.113.7','dynamic.example.invalid'])assert.equal(pure.validateTunnelConfig({...config(),endpoint},pool).endpoint,endpoint,'No mandatory source or target IP lock');
  for(const changed of [{managementCidrs:['0.0.0.0/0']},{endpoint:'evil.invalid/path'},{interfaceName:'x;:error bad'},{serverPublicKey:'bad'}])assert.throws(()=>pure.validateTunnelConfig({...config(),...changed},pool));
  assert.equal(pure.tunnelRosQuote('a"b\\c$d'),'"a\\"b\\\\c\\$d"');
  for(const protocol of Object.keys(pure.tunnelProtocols)){
    const p=config(protocol),secrets=protocol==='wireguard'?{privateKey:'B'.repeat(43)+'=',publicKey:'C'.repeat(43)+'='}:{username:'fixture-user',password:'$fixture"\\secret',ipsecSecret:'fixture-shared'};
    const script=pure.buildTunnelScript({routerId:7,profileId:'12345678-1234-1234-1234-123456789abc',pool,address:'10.77.20.2',config:p,secrets,identity:{kind:'system-id',value:'fixture-system'},serverTrust:trust});
    assert.match(script,/Tunnel installer belongs to another router/);assert(!/\/system (?:script|scheduler)|check-certificate=no|add-default-route=yes|src-address=|address-list/.test(script));
    if(protocol==='wireguard')assert.match(script,/WireGuard requires RouterOS v7/);
    if(protocol==='l2tp')assert.match(script,/use-ipsec=yes/);
    if(['sstp','openvpn'].includes(protocol))assert.match(script,/verify-server-certificate=yes/);
    assert.match(script,/comment="erp-tunnel:12345678/,'Managed entries have stable ownership, unrelated interfaces are rejected');
  }
  for(const target of ['routeros6','routeros7']){
    const c={...config('openvpn'),clientCertificate:'',openvpnCompatibility:target},input={routerId:7,profileId:'12345678-1234-1234-1234-123456789abc',pool,address:'10.77.20.2',config:c,secrets:{username:'fixture',password:'fixture-only'},identity:null,routerOsVersion:null,serverTrust:trust};
    assert.equal(pure.validateTunnelConfig(c,pool).clientCertificate,'');const source=pure.buildTunnelScript(input);
    if(target==='routeros7'){assert.match(source,/\$major != 7/);assert(source.indexOf('selected OpenVPN compatibility')<source.indexOf('/certificate find'),'Runtime modern-version mismatch aborts before any certificate writes');}
    else{assert(!source.includes('$major != 6'),'Explicit legacy compatibility is supported by actual v6 or v7');assert.match(source,/ovpnAuth "sha1"/);}
    assert.match(source,/certificate=none .*tls-version=only-1.2 verify-server-certificate=yes/);assert(!source.includes('actualIdentity'));
    if(target==='routeros7')assert.throws(()=>pure.buildTunnelScript({...input,routerOsVersion:'6.49.18'}),/does not match the observed/);
    else assert.match(pure.buildTunnelScript({...input,routerOsVersion:'7.24.5'}),/ovpnAuth "sha1"/,'Modern routers may explicitly opt into a legacy server profile');
  }
  assert.throws(()=>pure.validateTunnelConfig({...config(),openvpnCompatibility:'routeros7'},pool),/compatibility/);
  assert.throws(()=>pure.validateTunnelConfig({...config('openvpn'),openvpnCompatibility:'automatic'},pool),/compatibility/);
  {
    const legacy={...config('openvpn')};delete legacy.openvpnCompatibility;
    const input={routerId:7,profileId:'12345678-1234-1234-1234-123456789abc',pool,address:'10.77.20.2',config:legacy,secrets:{username:'fixture',password:'fixture-only'},identity:{kind:'system-id',value:'fixture-system',version:'7.24.5'},serverTrust:trust};
    assert.match(pure.buildTunnelScript(input),/\$major != 7/,'Legacy helper callers can pass an actually confirmed identity version');
    assert.throws(()=>pure.buildTunnelScript({...input,routerOsVersion:null}),/Select RouterOS v6 or v7/,'An explicit immutable unknown is never replaced by a later identity version');
  }
  const a=credentials.routerTunnelCredentialScope(tenant,7,null,crypto.randomUUID()),cipher=await credentials.encryptRouterPassword('fixture-tunnel-secret',master,a);
  assert.equal(await credentials.decryptRouterPassword(cipher,master,a),'fixture-tunnel-secret');
  for(const other of [credentials.routerEndpointCredentialScope(tenant,7,null,'tunnel_rest'),credentials.routerTunnelCredentialScope('foreign_tenant',7,null,a.purpose.slice(7)),credentials.routerTunnelCredentialScope(tenant,8,null,a.purpose.slice(7)),credentials.routerTunnelCredentialScope(tenant,7,null,crypto.randomUUID())])await assert.rejects(credentials.decryptRouterPassword(cipher,master,other));
  const original={session:auth.getStaffSession,access:workspace.routerAccess,policy:workspace.workspacePolicy,overrides:visibility.deviceOverrides,feature:enterprise.featureEnabled};let current;
  auth.getStaffSession=async(_env,r)=>r.headers.get('X-Fixture-Actor')==='1'?actor:null;
  workspace.routerAccess=async(_env,_actor,id,write)=>{if(current.state.blocked||id===9||write&&!current.state.mayWrite)throw Response.json({error:'Outside location'},{status:403});return {tenant,router:{id,branch_id:1,pop_id:2},access:{head:current.state.mayManagePool,grants:[{branch_id:1,pop_id:2,grants_json:null}]},mayWrite:current.state.mayWrite};};
  workspace.workspacePolicy=async()=>({policy:{routes:[{key:'tunnel_rest',enabled:current.state.mode}],tabs:['routers']}});
  visibility.deviceOverrides=async(_db,_tenant,role)=>[...current.state.disabled,...current.state.disabledByRole[role]??[]];
  enterprise.featureEnabled=async()=>current.state.feature;
  try{
    current=fixture();const f=current;
    assert.equal((await f.call(7,undefined,{'X-Fixture-Actor':''})).status,401);
    assert.equal((await f.call(9)).status,403);
    assert.equal((await f.call(7,{operation:'save_pool',revision:0,pool},{Origin:'https://foreign.invalid'})).status,403);
    f.state.disabled=['mode.tunnel_rest'];assert.equal((await f.call(7)).status,404);f.state.disabled=[];
    let r=await f.call(7);assert.equal(r.status,200);assert.equal(r.body.provider.available,false);assert.equal(r.body.profile,null);
    assert.equal(r.body.mayEdit,true);assert.equal(r.body.mayInstall,true);
    // OFF is enforced by the actual handler before any configuration, lease,
    // provider dispatch or ticket mutation, including direct/manual HTTP calls.
    f.state.disabled=['action.edit'];r=await f.call(7);assert.equal(r.status,200);assert.equal(r.body.mayEdit,false);assert.equal(r.body.mayInstall,false);assert.equal(r.body.mayManagePool,false);
    f.env.ROUTER_TUNNEL_PROVISIONER=f.provider;const beforeCalls=f.state.providerCalls.length;
    for(const operation of ['save_pool','save','prepare','status','installer','retire'])assert.equal((await f.call(7,{operation,revision:0,pool})).status,403,operation+' respects edit OFF');
    assert.equal(f.state.providerCalls.length,beforeCalls);assert.equal(f.sql.prepare('SELECT count(*) count FROM settings').get().count,0);assert.equal(f.sql.prepare('SELECT count(*) count FROM erp_audit_logs').get().count,0);
    delete f.env.ROUTER_TUNNEL_PROVISIONER;f.state.disabled=['action.installer'];r=await f.call(7);assert.equal(r.body.mayEdit,true);assert.equal(r.body.mayInstall,false);
    assert.equal((await f.call(7,{operation:'installer',revision:0})).status,403,'Installer OFF denies issue before looking up a profile');f.state.disabled=[];
    f.state.mayWrite=false;r=await f.call(7);assert.equal(r.body.mayEdit,false);assert.equal(r.body.mayInstall,false);assert.equal((await f.call(7,{operation:'save',revision:0})).status,403);f.state.mayWrite=true;
    f.state.mayManagePool=false;assert.equal((await f.call(7,{operation:'save_pool',revision:0,pool})).status,403);f.state.mayManagePool=true;
    f.sql.exec("INSERT INTO ip_networks VALUES('10.77.20.0/24','active')");assert.equal((await f.call(7,{operation:'save_pool',revision:0,pool})).status,409);f.sql.exec('DELETE FROM ip_networks');
    r=await f.call(7,{operation:'save_pool',revision:0,pool});assert.equal(r.status,200,JSON.stringify(r.body));
    const parallel=await Promise.all([save(f,7),save(f,8)]);assert.notEqual(parallel[0].profile.address,parallel[1].profile.address,'Atomic IP reservation excludes concurrent duplicates');
    assert.equal(f.sql.prepare("SELECT count(*) count FROM settings WHERE key LIKE 'mikrotik.tunnel.lease.v1.%'").get().count,2);
    assert(!JSON.stringify(parallel).includes('ciphertext'));assert(!JSON.stringify(parallel).includes('privateKey'));
    const encrypted=profile(f).value;assert.match(encrypted.ciphertext,/^v2\./);assert(!JSON.stringify(encrypted).includes('privateKey'));
    assert.equal((await f.call(7,{operation:'save_pool',revision:1,pool:{cidr:'10.77.21.0/24',gateway:'10.77.21.1'}})).status,409,'Pool edits never orphan existing reservations');
    assert.equal((await f.call(7,{operation:'prepare',revision:1})).status,409,'No fabricated server without installed capability');
    assert.equal((await f.call(7,{operation:'installer',revision:1})).status,409,'No connect script before a real matching server receipt');
    f.env.ROUTER_TUNNEL_PROVISIONER=f.provider;await identity(f);
    r=await f.call(7,{operation:'prepare',revision:1});assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.profile.state,'server_ready');
    const dispatched=f.state.providerCalls.find(x=>x.path.endsWith('/prepare'));assert(dispatched);assert.equal(dispatched.body.tenantId,tenant);assert.equal(dispatched.body.routerId,7);assert(dispatched.body.clientPublicKey);assert(!JSON.stringify(dispatched).includes('privateKey'));
    const preparedRevision=r.body.profile.revision;
    assert.equal((await f.call(7,{operation:'prepare',revision:preparedRevision})).status,409,'Ambiguous or existing server operations are not replayed');
    r=await f.call(7,{operation:'installer',revision:preparedRevision});assert.equal(r.status,200,JSON.stringify(r.body));assert.match(r.body.installer.line,/check-certificate=yes/);assert(!r.body.installer.line.includes('?token='));
    const token=r.body.installer.line.match(/Bearer ([a-f0-9]{64})/)[1],request=(id=7,auth=token)=>new Request(origin+'/api/mikrotik/tunnel-install/'+id,{headers:{Authorization:'Bearer '+auth}});
    assert(!f.sql.prepare('SELECT value FROM settings WHERE key=?').get(profile(f).key).value.includes(token),'Only the ticket hash is persisted');
    assert.equal((await download(request(8),f.env,8)).status,401,'Ticket cannot cross routers');
    f.state.feature=false;assert.equal((await download(request(),f.env,7)).status,404,'Enterprise OFF hides the machine installer');f.state.feature=true;
    f.state.disabled=['mode.tunnel_rest'];assert.equal((await download(request(),f.env,7)).status,403,'Global mode OFF denies a previously issued ticket');f.state.disabled=[];
    for(const action of ['action.edit','action.installer']){
      f.state.disabled=[action];assert.equal((await download(request(),f.env,7)).status,403,action+' OFF denies an outstanding ticket');
      assert.equal((await f.call(7,{operation:'installer',revision:r.body.profile.revision})).status,403,action+' OFF denies ticket renewal');f.state.disabled=[];
      f.state.disabledByRole[actor.role]=[action];assert.equal((await download(request(),f.env,7)).status,403,action+' role override also applies to bearer downloads');
      assert.equal((await f.call(7)).body.mayInstall,false);f.state.disabledByRole={};
    }
    f.state.mayWrite=false;assert.equal((await download(request(),f.env,7)).status,403,'Revoked router/location write permission invalidates an outstanding ticket');f.state.mayWrite=true;
    f.sql.exec('UPDATE staff SET is_active=0');assert.equal((await download(request(),f.env,7)).status,403,'Inactive issuing staff cannot redeem an outstanding ticket');f.sql.exec('UPDATE staff SET is_active=1');
    f.sql.exec('UPDATE hrm_staff_account_controls SET login_enabled=0');assert.equal((await download(request(),f.env,7)).status,403,'Disabled issuing account cannot redeem an outstanding ticket');f.sql.exec('UPDATE hrm_staff_account_controls SET login_enabled=1');
    f.sql.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=?').run(Date.now()+1);assert.equal((await download(request(),f.env,7)).status,403,'Revoked staff credentials invalidate an outstanding ticket');f.sql.exec('UPDATE hrm_staff_account_controls SET revoked_after_ms=0');
    const missingIssuer=profile(f),savedIssuer=missingIssuer.value.ticketActor;delete missingIssuer.value.ticketActor;f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(missingIssuer.value),missingIssuer.key);
    assert.equal((await download(request(),f.env,7)).status,403,'Older tickets without issuer identity require regeneration');missingIssuer.value.ticketActor=savedIssuer;f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(missingIssuer.value),missingIssuer.key);
    const page=await download(request(),f.env,7);assert.equal(page.status,200);assert.match(page.headers.get('cache-control'),/no-store/);const source=await page.text();assert.match(source,/FIXTURE-SYSTEM-7/);assert.match(source,/private-key=/);
    assert.equal((await download(request(),f.env,7)).status,401,'Single-use ticket replay rejected');
    f.state.server='connected';r=await f.call(7,{operation:'status',revision:r.body.profile.revision});assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.profile.state,'connected');
    // A stale observation is never presented as live, and secrets never enter audit receipts.
    const stale=profile(f);stale.value.receipt.checkedAt=new Date(Date.now()-3600000).toISOString();f.sql.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(stale.value),stale.key);
    r=await f.call(7);assert.equal(r.body.profile.state,'unconfirmed');assert.equal(r.body.profile.receipt,null);
    for(const row of f.sql.prepare('SELECT after_json FROM erp_audit_logs').all())assert(!/ciphertext|privateKey|password|ticketHash/.test(row.after_json));
    // Each protocol uses encrypted material and rejects forged/stale provider receipts.
    for(const scenario of ['foreign','stale','lost']){
      current=fixture();const g=current;g.env.ROUTER_TUNNEL_PROVISIONER=g.provider;await g.call(7,{operation:'save_pool',revision:0,pool});await save(g,7,scenario==='foreign'?'l2tp':scenario==='stale'?'sstp':'openvpn');g.state.server=scenario;
      const response=await g.call(7,{operation:'prepare',revision:1});assert([502,503].includes(response.status),scenario+JSON.stringify(response));
      assert.equal(profile(g).value.state,'unconfirmed');assert.equal(profile(g).value.ticketHash,null);
      assert.equal((await g.call(7,{operation:'prepare',revision:3})).status,409,'Only status reconciliation follows an ambiguous dispatch');
    }
    current=fixture();const g=current;g.env.ROUTER_TUNNEL_PROVISIONER=g.provider;await g.call(7,{operation:'save_pool',revision:0,pool});await save(g);await identity(g);
    let body=(await g.call(7,{operation:'prepare',revision:1})).body;body=(await g.call(7,{operation:'installer',revision:body.profile.revision})).body;
    const ticket=body.installer.line.match(/Bearer ([a-f0-9]{64})/)[1];await identity(g,7,'CHANGED-SYSTEM');
    assert.equal((await download(new Request(origin+'/api/mikrotik/tunnel-install/7',{headers:{Authorization:'Bearer '+ticket}}),g.env,7)).status,409,'Identity changes invalidate an outstanding installer');
    g.sql.exec("UPDATE reseller_wallet_installation SET tenant_id='foreign_tenant'");assert.equal((await g.call(7)).status,503,'Changed installation identity fails closed before reading a credential');
    await require('./router-tunnel-bootstrap-cases.cjs')({fixture,setCurrent:value=>{current=value;},identity,profile,config,pool,download,origin,credentials,tenant,master});
    await require('./router-tunnel-trust-cases.cjs')({fixture,setCurrent:value=>{current=value;},identity,profile,config,pool,download,origin,credentials,tenant,master,pure});
    await require('./router-tunnel-retirement-cases.cjs')({fixture,setCurrent:value=>{current=value;},save,identity,profile,config,pool,download,origin});
  }finally{auth.getStaffSession=original.session;workspace.routerAccess=original.access;workspace.workspacePolicy=original.policy;visibility.deviceOverrides=original.overrides;enterprise.featureEnabled=original.feature;}
  await require('./router-tunnel-retirement-ui-cases.cjs')();
  console.log('PASS tunnel API: actual SQLite atomic address reservations/CAS, tenant/router/creation/generation AES isolation, optional IP-free identity, protocol validation, provider capability/receipt gates, ambiguous dispatch protection, edit/installer OFF enforcement, issuer/account/location revocation, HTTPS single-use scoped downloads, hardware fencing and secret-free audit.');
})().catch(error=>{console.error(error);process.exitCode=1});
