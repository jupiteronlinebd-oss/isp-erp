// Real WebCrypto signing and response verification; an independent Python JSON
// canonicalizer and Node crypto host fixture. No external HTTP or host mutation.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
require.extensions['.ts']=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {approvedTunnelProvisioner,canonicalTunnelJson}=require('../app/lib/router-tunnel-bridge.server.ts');
const canonical=value=>execFileSync('python3',['-I','-B','-c','import sys,json; print(json.dumps(json.load(sys.stdin),sort_keys=True,ensure_ascii=False,separators=(",",":")),end="")'],{input:JSON.stringify(value),encoding:'utf8',timeout:5000});
const key=()=>crypto.generateKeyPairSync('ed25519'),erp=key(),host=key(),foreign=key();
const b64=value=>Buffer.from(value).toString('base64url');
const clientPrivate=b64(erp.privateKey.export({format:'der',type:'pkcs8'}));
const rawPublic=pair=>b64(pair.publicKey.export({format:'der',type:'spki'}).subarray(-32));
const connection={tenantIds:['fixture_tenant'],hostId:'fixture-host',keyId:'erp-fixture-1',endpoint:'https://vpn-control.fixture.invalid',privateKeyPkcs8:clientPrivate,responseKeys:[{keyId:'host-fixture-1',publicKey:rawPublic(host)}]};
const envFor=connections=>({ROUTER_TUNNEL_BRIDGE_CONFIG:JSON.stringify({schemaVersion:1,connections})});
const env=envFor([connection]),tenant='fixture_tenant',body={schemaVersion:1,tenantId:tenant,routerId:7};
const request=(operation='capabilities',value=body,extra={})=>new Request('https://erp.fixture.invalid/v1/router-tunnels/'+operation,{method:'POST',headers:{'Content-Type':'application/json',Cookie:'fixture-never-forward',Authorization:'fixture-never-forward'},body:JSON.stringify(value),...extra});
const originalFetch=global.fetch;
let calls=0,change=null,rawReply=null,replyStatus=200,replyType='application/json',seenNonces=new Set(),lastRequest;
global.fetch=async(url,options)=>{
  calls++;options.signal.throwIfAborted();assert.equal(new URL(url).origin,connection.endpoint);assert.equal(options.redirect,'error');
  assert.equal(new Headers(options.headers).get('Cookie'),null);assert.equal(new Headers(options.headers).get('Authorization'),null);
  const input=JSON.parse(options.body),{signature,...unsigned}=input;lastRequest=input;
  assert.deepEqual(Object.keys(input).sort(),['schemaVersion','hostId','keyId','timestamp','nonce','operation','path','body','signature'].sort());
  assert.equal(input.hostId,connection.hostId);assert.equal(input.keyId,connection.keyId);assert.equal(input.body.tenantId,tenant);
  assert.match(input.timestamp,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);assert.equal(Buffer.from(input.nonce,'base64url').length,24);
  assert(!seenNonces.has(input.nonce),'Every independent operation has a fresh nonce');seenNonces.add(input.nonce);
  const canonicalRequest=canonical(unsigned);assert.equal(canonicalRequest,canonicalTunnelJson(unsigned),'Python and Workers sign identical UTF-8 bytes');
  assert(crypto.verify(null,Buffer.from(canonicalRequest),erp.publicKey,Buffer.from(signature,'base64url')),'The host independently verifies the actual request signature');
  if(rawReply instanceof Error)throw rawReply;
  if(rawReply!==null)return new Response(rawReply,{status:replyStatus,headers:{'Content-Type':replyType}});
  const reply={schemaVersion:1,hostId:input.hostId,keyId:'host-fixture-1',timestamp:new Date().toISOString(),nonce:input.nonce,
    operation:input.operation,path:input.path,requestHash:crypto.createHash('sha256').update(canonicalRequest).digest('hex'),status:replyStatus,
    body:{schemaVersion:1,tenantId:tenant,routerId:7,protocols:['wireguard'],idempotent:true,checkedAt:new Date().toISOString()}};
  if(change?.before)change.before(reply);
  const signed={...reply,signature:b64(crypto.sign(null,Buffer.from(canonical(reply)),change?.wrongKey?foreign.privateKey:host.privateKey))};
  if(change?.after)change.after(signed);
  return new Response(JSON.stringify(signed),{status:replyStatus,headers:{'Content-Type':replyType}});
};
async function rejected(label,mutation){
  change=mutation;const before=calls,result=await approvedTunnelProvisioner(env).fetch(request());
  assert.equal(result.status,502,label);assert.equal(calls,before+1,label+' never retries');
  assert.match((await result.json()).error,/signed VPN server receipt/);change=null;
}
(async()=>{
  try{
    assert.equal(approvedTunnelProvisioner({}),null,'An absent host is not an available server');
    const installed={fetch:()=>{}};assert.equal(approvedTunnelProvisioner({...env,ROUTER_TUNNEL_PROVISIONER:installed}),installed,'Existing approved service binding remains preferred');
    for(const value of [NaN,Infinity,1.2,-0,undefined,()=>{},new Array(2),{'বাংলা':'key'},'\ud800',{'a':undefined}])assert.throws(()=>canonicalTunnelJson(value));
    const international={z:[1,true,null,'বাংলা 😀 " \\'],a:{b:2,a:'é'}};
    assert.equal(canonicalTunnelJson(international),canonical(international),'Canonicalization handles non-ASCII values without Python/JS divergence');
    let response=await approvedTunnelProvisioner(env).fetch(request());assert.equal(response.status,200);assert.deepEqual((await response.json()).protocols,['wireguard']);
    assert.match(response.headers.get('Cache-Control'),/no-store/);
    for(const operation of ['prepare','status','retire']){
      response=await approvedTunnelProvisioner(env).fetch(request(operation,{...body,fixtureUnicode:'বাংলা 😀'}));assert.equal(response.status,200);assert.equal(lastRequest.operation,operation);
    }
    const enrollment={...body,profileId:'11111111-1111-4111-8111-111111111111',generation:'22222222-2222-4222-8222-222222222222',
      protocol:'l2tp',endpoint:'vpn.fixture.invalid',port:1701,pool:{cidr:'10.77.20.0/24',gateway:'10.77.20.1'}};
    const enrolled={...enrollment,ipsecSecret:'synthetic-enrollment-secret',checkedAt:new Date().toISOString()};
    change={before:r=>r.body=structuredClone(enrolled)};
    response=await approvedTunnelProvisioner(env).fetch(request('enrollment',enrollment));
    assert.equal(response.status,200);assert.deepEqual(lastRequest.body,enrollment);
    assert.equal(lastRequest.path,'/v1/router-tunnels/enrollment');assert.equal(lastRequest.operation,'enrollment');
    assert.match(response.headers.get('Cache-Control'),/private.*no-store/);assert.equal(response.headers.get('Pragma'),'no-cache');
    assert.deepEqual(await response.json(),enrolled);
    for(const override of [{tenantId:'other'},{routerId:8},{generation:'33333333-3333-4333-8333-333333333333'},
      {endpoint:'foreign.fixture.invalid'},{port:1702},{pool:{cidr:'10.77.21.0/24',gateway:'10.77.21.1'}},
      {checkedAt:new Date(Date.now()-61000).toISOString()},{ipsecSecret:'bad\nsecret'},{unexpected:'secret'}]){
      change={before:r=>r.body={...enrolled,...override}};const before=calls;
      response=await approvedTunnelProvisioner(env).fetch(request('enrollment',enrollment));assert.equal(response.status,502);
      assert.equal(calls,before+1,'Private enrollment receipt failures never retry');
      assert(!JSON.stringify(await response.json()).includes('synthetic-enrollment-secret'));
    }
    change={before:r=>r.body=structuredClone(enrolled),after:r=>r.body.ipsecSecret='changed-after-signature'};
    response=await approvedTunnelProvisioner(env).fetch(request('enrollment',enrollment));assert.equal(response.status,502);change=null;
    for(const [label,mutation] of [
      ['wrong host',{before:r=>r.hostId='foreign-host'}],['unknown response key',{before:r=>r.keyId='unknown'}],
      ['wrong nonce',{before:r=>r.nonce=b64(Buffer.alloc(24))}],['wrong operation',{before:r=>r.operation='retire'}],
      ['wrong path',{before:r=>r.path='/v1/router-tunnels/retire'}],['wrong request digest',{before:r=>r.requestHash='f'.repeat(64)}],
      ['HTTP status substitution',{before:r=>r.status=201}],['stale response',{before:r=>r.timestamp=new Date(Date.now()-61000).toISOString()}],
      ['future response',{before:r=>r.timestamp=new Date(Date.now()+6000).toISOString()}],['unrecognized field',{before:r=>r.extra=true}],
      ['wrong signing key',{wrongKey:true}],['tampered body',{after:r=>r.body.tenantId='foreign'}],
      ['tampered signature',{after:r=>r.signature=b64(Buffer.alloc(64))}],['untrusted signature encoding',{after:r=>r.signature+='='}]
    ])await rejected(label,mutation);
    for(const invalid of [
      {...connection,endpoint:'http://vpn-control.fixture.invalid'},
      {...connection,endpoint:'https://vpn-control.fixture.invalid/path'},
      {...connection,endpoint:'https://user:pass@vpn-control.fixture.invalid'},
      {...connection,privateKeyPkcs8:'not-a-key'},
      {...connection,responseKeys:[...connection.responseKeys,...connection.responseKeys]}
    ]){
      const before=calls;assert.equal((await approvedTunnelProvisioner(envFor([invalid])).fetch(request())).status,503);assert.equal(calls,before);
    }
    let before=calls;
    assert.equal((await approvedTunnelProvisioner(envFor([connection,connection])).fetch(request())).status,503,'Duplicate tenant mappings are refused');
    assert.equal((await approvedTunnelProvisioner(env).fetch(request('capabilities',{...body,tenantId:'foreign'}))).status,403);
    assert.equal((await approvedTunnelProvisioner(env).fetch(request('shell'))).status,400);
    assert.equal((await approvedTunnelProvisioner(env).fetch(request('capabilities?host=foreign'))).status,400);
    for(const invalid of [{...body,schemaVersion:2},{...body,routerId:0},{...body,routerId:1.5},{...body,extra:'x'.repeat(17000)}])assert.equal((await approvedTunnelProvisioner(env).fetch(request('prepare',invalid))).status,400);
    assert.equal(calls,before,'Invalid or foreign requests never contact a host');
    rawReply='not JSON';await rejected('invalid response JSON',null);rawReply='x'.repeat(40000);await rejected('oversized response',null);
    rawReply=null;replyType='text/html';await rejected('wrong response content type',null);replyType='application/json';
    rawReply=Error('fixture host timeout containing fixture-only-secret');before=calls;response=await approvedTunnelProvisioner(env).fetch(request('prepare'));
    assert.equal(response.status,502);assert.equal(calls,before+1);assert(!JSON.stringify(await response.json()).includes('fixture-only-secret'),'Transport diagnostics never expose raw errors');rawReply=null;
    replyStatus=409;change={before:r=>r.body={schemaVersion:1,ok:false,code:'generation_conflict',message:'Generation already retired.'}};
    response=await approvedTunnelProvisioner(env).fetch(request('prepare'));assert.equal(response.status,409);assert.equal((await response.json()).code,'generation_conflict');change=null;replyStatus=200;
    const abort=new AbortController();abort.abort();response=await approvedTunnelProvisioner(env).fetch(request('status',body,{signal:abort.signal}));assert.equal(response.status,502);
    console.log('PASS Oracle tunnel bridge: Python/Workers canonical interop, Ed25519 request/response, exact scope/hash/status, freshness, tenant mapping, bounded bodies, redaction, cancellation and no mutation retry.');
  }finally{global.fetch=originalFetch;}
})().catch(error=>{console.error(error);process.exitCode=1;});
