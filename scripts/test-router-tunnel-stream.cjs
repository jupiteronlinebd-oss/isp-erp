// Actual signed gateway handshake, WebSocket byte-stream lifecycle and unchanged
// native RouterOS writer against SQLite + synthetic bytes; no external traffic.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
require.extensions['.ts']=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {connectTunnelNative,canonicalTunnelJson}=require('../app/lib/router-tunnel-bridge.server.ts');
const {privateRouterTunnel}=require('../app/lib/router-tunnel-connection.server.ts');
const {withNativeApi}=require('../app/lib/mikrotik-native.server.ts');
const {encryptRouterPassword,routerEndpointCredentialScope}=require('../app/lib/mikrotik-credentials.server.ts');
const {legacyPolicy}=require('../app/lib/mikrotik-workspace.ts');
const {routerOperationFailure}=require('../app/lib/mikrotik-cascade.server.ts');
const key=()=>crypto.generateKeyPairSync('ed25519'),erp=key(),host=key(),b64=value=>Buffer.from(value).toString('base64url');
const tenant='owner_standalone',profileId='11111111-1111-4111-8111-111111111111',generation='22222222-2222-4222-8222-222222222222',created='33333333-3333-4333-8333-333333333333';
const address='10.77.20.2',connection={tenantIds:[tenant],hostId:'fixture-host',keyId:'fixture-erp',endpoint:'https://control.fixture.invalid',privateKeyPkcs8:b64(erp.privateKey.export({format:'der',type:'pkcs8'})),responseKeys:[{keyId:'fixture-host-key',publicKey:b64(host.publicKey.export({format:'der',type:'spki'}).subarray(-32))}]};
const bridge={ROUTER_TUNNEL_BRIDGE_CONFIG:JSON.stringify({schemaVersion:1,connections:[connection]})};
const scope={schemaVersion:1,tenantId:tenant,routerId:7,profileId,generation,transport:'api',port:8728,serverName:'',timeoutMs:1000};
class Socket extends EventTarget{
  accepted=false;ended=false;sent=[];
  accept(){assert(!this.ended);this.accepted=true;}
  send(value){assert(this.accepted&&!this.ended);const bytes=new Uint8Array(value);this.sent.push(bytes);if(wireReply)queueMicrotask(()=>{if(!this.ended)this.receive(wireReply(bytes));});}
  receive(value){this.dispatchEvent(new MessageEvent('message',{data:typeof value==='string'?value:new Uint8Array(value).buffer}));}
  close(){if(!this.ended){this.ended=true;this.dispatchEvent(new Event('close'));}}
}
let websocket,calls=0,change=null,replyStatus=101,wireReply=null,lastEnvelope,delayMs=0;
const originalFetch=global.fetch;
global.fetch=async(url,options)=>{
  calls++;options.signal.throwIfAborted();assert.equal(url,connection.endpoint+'/v1/router-tunnels/connect');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');
  if(delayMs)await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,delayMs);options.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(options.signal.reason);},{once:true});});
  const input=JSON.parse(Buffer.from(new Headers(options.headers).get('X-Jupiter-VPN-Request'),'base64url').toString('utf8')),{signature,...unsigned}=input;lastEnvelope=input;
  assert.equal(input.operation,'connect');assert.equal(input.path,'/v1/router-tunnels/connect');
  assert(crypto.verify(null,Buffer.from(canonicalTunnelJson(unsigned)),erp.publicKey,Buffer.from(signature,'base64url')));
  assert.equal(Object.hasOwn(input.body,'address'),false,'The caller cannot choose a proxy destination');
  const response={schemaVersion:1,hostId:connection.hostId,keyId:'fixture-host-key',timestamp:new Date().toISOString(),nonce:input.nonce,operation:input.operation,path:input.path,
    requestHash:crypto.createHash('sha256').update(canonicalTunnelJson(unsigned)).digest('hex'),status:replyStatus,
    body:{...input.body,address,state:'stream_open',checkedAt:new Date().toISOString(),code:'private_stream_open',maxDurationMs:300000,maxBytes:33554432}};
  delete response.body.timeoutMs;change?.(response);
  const signed={...response,signature:b64(crypto.sign(null,Buffer.from(canonicalTunnelJson(response)),host.privateKey))};
  if(replyStatus!==101)return Response.json(signed,{status:replyStatus});
  websocket=new Socket();return {status:101,webSocket:websocket,headers:new Headers({'X-Jupiter-VPN-Response':b64(Buffer.from(canonicalTunnelJson(signed)))})};
};
function database(){
  const sql=new DatabaseSync(':memory:');sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
    INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,host TEXT,port INTEGER,username TEXT,password_ciphertext TEXT,timeout_seconds INTEGER,connection_mode TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER,endpoints_json TEXT,created_operation TEXT,revision INTEGER);
    CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT,revision INTEGER);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
  return {sql,db:{prepare(query){let values=[];return {bind(...args){values=args;return this;},async first(column){const r=sql.prepare(query).get(...values)??null;return column?r?.[column]??null:r;},async all(){return {results:sql.prepare(query).all(...values)};},async run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)},results:[]};}};},async batch(statements){sql.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}}};
}
const frame=(...words)=>Buffer.concat([...words.flatMap(word=>{const b=Buffer.from(word);assert(b.length<128);return [Buffer.from([b.length]),b];}),Buffer.from([0])]);
const decode=data=>{const words=[];for(let at=0;at<data.length;){const n=data[at++];if(!n)break;assert(n<128);words.push(Buffer.from(data.subarray(at,at+n)).toString());at+=n;}return words;};
(async()=>{
  try{
    let socket=await connectTunnelNative(bridge,scope,address),reader=socket.readable.getReader(),writer=socket.writable.getWriter();
    assert.equal(websocket.binaryType,'arraybuffer','Binary delivery is explicit across Workers compatibility-date defaults');
    websocket.receive(Buffer.from([1,2,3]));assert.deepEqual([...(await reader.read()).value],[1,2,3]);
    await writer.write(Uint8Array.of(4,5));assert.deepEqual([...websocket.sent[0]],[4,5]);
    websocket.receive(Buffer.alloc(70000,6));websocket.receive(Buffer.alloc(20000,7));websocket.close();
    assert.equal((await reader.read()).value.length,70000);assert.equal((await reader.read()).value.length,20000,'Orderly close drains already received bytes');assert.equal((await reader.read()).done,true);await socket.closed;
    for(const mutate of [r=>r.body.routerId=8,r=>r.body.generation=crypto.randomUUID(),r=>r.body.address='10.77.20.3',r=>r.body.transport='api_ssl',r=>r.body.port=8729,r=>r.body.serverName='foreign.invalid',r=>r.body.maxBytes=33554433,r=>r.body.maxDurationMs=300001,r=>r.nonce='foreign']){
      change=mutate;const before=calls;await assert.rejects(connectTunnelNative(bridge,scope,address),/could not be verified/);assert.equal(calls,before+1);assert(websocket.ended);assert.equal(websocket.sent.length,0,'No RouterOS bytes reach a scope-mismatched stream');
    }change=null;
    socket=await connectTunnelNative(bridge,scope,address);reader=socket.readable.getReader();websocket.receive('invalid-text');await assert.rejects(reader.read(),/Invalid private router stream/);assert(websocket.ended);
    change=r=>r.body.maxBytes=16;socket=await connectTunnelNative(bridge,scope,address);writer=socket.writable.getWriter();await assert.rejects(writer.write(new Uint8Array(17)),/limit/);assert.equal(websocket.sent.length,0);assert(websocket.ended);change=null;
    const controller=new AbortController();socket=await connectTunnelNative(bridge,scope,address,controller.signal);reader=socket.readable.getReader();controller.abort();await assert.rejects(reader.read(),/cancelled/);await socket.closed;assert(websocket.ended);
    replyStatus=502;change=r=>r.body={schemaVersion:1,ok:false,code:'private_tls_validation_failed',message:'untrusted raw fixture diagnostic'};
    await assert.rejects(connectTunnelNative(bridge,{...scope,transport:'api_ssl',serverName:address,port:8729},address),error=>{
      assert.equal(routerOperationFailure(error),'TLS certificate validation failed on the private router connection.');assert(!error.message.includes('raw fixture'));return true;
    });replyStatus=101;change=null;
    delayMs=1500;let beforeTimeout=calls;
    await assert.rejects(connectTunnelNative(bridge,{...scope,timeoutMs:500},address),/private router connection timed out/);
    assert.equal(calls,beforeTimeout+1,'The saved router handshake deadline cancels one attempt without retry');delayMs=0;

    const {sql,db}=database(),env={...bridge,DB:db,PAYMENT_POLICY_MODE:'owner_standalone',NID_ENCRYPTION_KEY:'ab'.repeat(32)},policy=legacyPolicy([],true);
    const api=await encryptRouterPassword('fixture-secret',env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,7,created,'api'));
    const ssl=await encryptRouterPassword('fixture-ssl-secret',env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,7,created,'api_ssl'));
    const endpoints={api:{host:address,port:8728,username:'fixture-user',cipher:api,tlsVerify:false},api_ssl:{host:address,port:8729,username:'fixture-user',cipher:ssl,tlsVerify:true}};
    sql.prepare('INSERT INTO erp_mikrotik_routers VALUES(?,?,?,?,?,?,?,1,NULL,NULL)').run(7,address,8728,'fixture-user',api,3,'api');
    sql.prepare('INSERT INTO mikrotik_managed_routers VALUES(?,?,?,?,1)').run(tenant,7,JSON.stringify(endpoints),created);
    sql.prepare('INSERT INTO mikrotik_sync_policy VALUES(?,?,?,1)').run(tenant,7,JSON.stringify(policy));
    const profile={version:1,tenantId:tenant,routerId:7,profileId,generation,address,createdOperation:created,state:'connected'},profileKey='mikrotik.tunnel.profile.v1.'+crypto.createHash('sha256').update(tenant).digest('hex')+'.7';
    const save=()=>sql.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(profileKey,JSON.stringify(profile));save();
    assert.equal(await privateRouterTunnel({...env,ROUTER_TUNNEL_BRIDGE_CONFIG:undefined},tenant,7,address,created),null,'Unconfigured bridges leave established direct modes unchanged');
    assert.equal(await privateRouterTunnel(env,tenant,7,'192.0.2.7',created),null,'Public endpoints retain their direct route');
    assert.equal(await privateRouterTunnel(env,tenant,7,'10.77.20.3',created),null,'Only the exact router reservation routes through this gateway');
    assert.equal(await privateRouterTunnel(env,'foreign',7,address,created),null,'Foreign tenant cannot use the selected namespace');
    let route=await privateRouterTunnel(env,tenant,7,address,created);assert(route);profile.state='retiring';save();await assert.rejects(route.assertCurrent(),/changed during/);await assert.rejects(privateRouterTunnel(env,tenant,7,address,created),/not ready/);profile.state='connected';save();
    const commands=[];let changeBeforeWrite=false;
    wireReply=bytes=>{
      const words=decode(bytes);commands.push(words);const resource=words[0];
      if(resource==='/login'){assert(words.includes('=password='+(lastEnvelope.body.transport==='api'?'fixture-secret':'fixture-ssl-secret')));return frame('!done');}
      const row=value=>Buffer.concat([frame('!re',...Object.entries(value).map(([k,v])=>'='+k+'='+v)),frame('!done')]);
      if(resource==='/system/resource/print')return row({version:'7.24.5','board-name':'CHR'});
      if(resource==='/system/identity/print')return row({name:'fixture-router'});
      if(resource==='/system/routerboard/print')return frame('!done');
      if(resource==='/system/license/print')return row({'system-id':'FIXTURE-SYSTEM'});
      if(resource==='/interface/print'){if(changeBeforeWrite){profile.state='retiring';save();}return row({name:'ether-fixture',running:'true'});}
      if(resource==='/ppp/secret/set')return frame('!done');
      assert.fail('Unexpected fixture command '+resource);
    };
    for(const mode of ['api','api_ssl']){
      await withNativeApi(env,7,async call=>{assert.equal((await call('/interface?.proplist=name,running'))[0].name,'ether-fixture');await call('/ppp/secret/*4','PATCH',{disabled:'true'});},{mode,tenantId:tenant,enrollActorId:1,verifyIdentity:true});
      assert.equal(lastEnvelope.body.transport,mode);assert.equal(lastEnvelope.body.serverName,mode==='api_ssl'?address:'');assert(websocket.ended);
    }
    const writes=commands.filter(row=>row[0]==='/ppp/secret/set').length;changeBeforeWrite=true;
    await assert.rejects(withNativeApi(env,7,async call=>{await call('/interface?.proplist=name,running');await call('/ppp/secret/*4','PATCH',{disabled:'false'});},{mode:'api',tenantId:tenant,verifyIdentity:true}),/tunnel changed during/);
    assert.equal(commands.filter(row=>row[0]==='/ppp/secret/set').length,writes,'Retirement blocks the existing native writer before sending its mutation');assert(websocket.ended);
    sql.close();
    console.log('PASS private API stream: signed exact-generation handshake, API/API-SSL credentials and original native identity/writer, FIFO close, byte bounds, abort, TLS diagnostics, tenant isolation and retirement-before-write fence.');
  }finally{global.fetch=originalFetch;websocket?.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
