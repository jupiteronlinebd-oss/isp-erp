const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),{webcrypto}=require('node:crypto');
const cache=new Map();
function load(file){file=path.resolve(file);if(cache.has(file))return cache.get(file);const exports={};cache.set(file,exports);
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(code,{exports,require:id=>id.startsWith('.')?load(path.resolve(path.dirname(file),id+'.ts')):require(id),URL,Request,Response,TextEncoder,TextDecoder,ReadableStream,WritableStream,AbortController,crypto:webcrypto,Date,Error,console,setTimeout,clearTimeout,Uint8Array});return exports;}
const shared=load('app/lib/vpn-node-ingress.ts'),ingress=load('app/lib/vpn-node-ingress.server.ts');
const now=Date.now(),stamp=new Date(now).toISOString();
const node={id:'11111111-1111-4111-8111-111111111111',name:'Scoped node',tenantId:'fixture',vpnEndpoint:'vpn.fixture.example',publicAddress:'130.210.35.101',controlOrigin:'https://control.fixture.example:8443',controlPort:8443,configurationRevision:4,configurationSha256:'a'.repeat(64),
  allowedPorts:[{protocol:'wireguard',transport:'udp',port:51999},{protocol:'l2tp_ike',transport:'udp',port:500},{protocol:'l2tp_nat_t',transport:'udp',port:4500},{protocol:'sstp',transport:'tcp',port:4443},{protocol:'openvpn',transport:'tcp',port:11194},{protocol:'controller',transport:'tcp',port:8443}]};
const copy=x=>JSON.parse(JSON.stringify(x));
const dns=addresses=>async(url,options)=>{assert.equal(new URL(url).origin,'https://cloudflare-dns.com');assert.equal(options.redirect,'error');return Response.json({Status:0,Answer:addresses.map(data=>({type:1,data}))});};
const envelope=()=>({schemaVersion:1,nodeId:node.id,configurationRevision:4,configurationSha256:node.configurationSha256,publicAddress:node.publicAddress,vpnEndpoint:node.vpnEndpoint,observedAt:stamp});
const bindingBad=[{nodeId:'other'},{configurationRevision:3},{configurationSha256:'b'.repeat(64)},{publicAddress:'1.1.1.1'},{vpnEndpoint:'another.example'},{observedAt:new Date(now-600001).toISOString()},{observedAt:new Date(now+10000).toISOString()}];
for(const ip of ['0.0.0.0','10.0.1.1','127.0.0.1','169.254.169.254','100.64.0.1','172.31.0.1','192.168.1.1','192.0.0.1','192.0.2.10','198.18.0.1','198.51.100.1','203.0.113.1','224.0.0.1','255.255.255.255','001.1.1.1','1.2.3.999','::1'])assert.equal(shared.vpnNodePublicIpv4(ip),false,ip);
assert(shared.vpnNodePublicIpv4(node.publicAddress));assert(shared.vpnNodeHostname(node.vpnEndpoint));
for(const host of ['localhost','router.internal','router.local','127.0.0.1','-bad.example','good.example/','good.example:8443','Upper.example'])assert.equal(shared.vpnNodeHostname(host),false,host);
const templates=ingress.vpnNodeIngressTemplates(node),oci=JSON.parse(templates.ociJson);
assert.equal(oci.ingressSecurityRules.length,6);assert(templates.ufw.includes('51999/udp'));assert(!templates.ufw.includes('51820'));assert(templates.nftables.includes('tcp dport 11194'));assert(!templates.nftables.includes('flush'));
const importedRules={...envelope(),document:oci};
assert(ingress.importOciIngressRules(node,importedRules,now).matches.every(item=>item.matchingRules===1));
const restricted=copy(importedRules);restricted.document.ingressSecurityRules[0].source='192.0.2.0/24';restricted.document.ingressSecurityRules[3].tcpOptions.sourcePortRange={min:1,max:1};
const matching=ingress.importOciIngressRules(node,restricted,now).matches;assert.equal(matching[0].matchingRules,0);assert.equal(matching[3].matchingRules,0);
for(const change of bindingBad)assert.throws(()=>ingress.importOciIngressRules(node,{...importedRules,...change},now),/another node|last ten minutes/);
assert.throws(()=>ingress.importOciIngressRules(node,' '.repeat(131073),now),/128 KiB/);
const session=new Uint8Array([1,2,3,4,5,6,7,8]);
function resetReply(sid){const bytes=new Uint8Array(28);bytes[1]=26;bytes[2]=64;bytes.fill(10,3,11);bytes[11]=1;bytes.set(sid,16);return bytes;}
assert.equal(ingress.openVpnProbePacket(session).length,16);assert(ingress.validOpenVpnProbeReply(resetReply(session),session));
for(const position of [0,1,2,11,16,27]){const bytes=resetReply(session);bytes[position]^=1;assert.equal(ingress.validOpenVpnProbeReply(bytes,session),false,'Reject altered OpenVPN response '+position);}
const nonce='11111111-2222-3333-4444-555555555555';
const imported={...envelope(),kind:'vpn-node-external-ingress',challenge:nonce,checks:node.allowedPorts.map(port=>({...port,status:'OPEN',latencyMs:5,reason:'Synthetic external protocol reply'}))};
const result=ingress.importVpnNodeIngress(node,nonce,imported,now);assert.equal(result.externalIngressVerified,false);assert(result.checks.every(row=>row.status==='UNVERIFIED'&&row.assurance==='unverified-import'));
for(const change of [...bindingBad,{challenge:'wrong-challenge-111111'}])assert.throws(()=>ingress.importVpnNodeIngress(node,nonce,{...imported,...change},now));
const wrongPort=copy(imported);wrongPort.checks[0].port=51820;assert.throws(()=>ingress.importVpnNodeIngress(node,nonce,wrongPort,now),/invalid/);
const duplicate=copy(imported);duplicate.checks[1]=duplicate.checks[0];assert.throws(()=>ingress.importVpnNodeIngress(node,nonce,duplicate,now),/Duplicate/);
(async()=>{
 let dials=0;
 for(const addresses of [['127.0.0.1'],['169.254.169.254'],['1.1.1.1'],[node.publicAddress,'1.1.1.1']]){
  const report=await ingress.probeVpnNodeIngress(node,{fetch:dns(addresses),connect:()=>{dials++;throw Error('must not dial');}});
  assert(report.checks.every(row=>row.status==='UNVERIFIED'));assert.equal(report.dns.matchesPublicAddress,false);
 }
 assert.equal(dials,0,'DNS mismatches cannot create arbitrary or private-address probes');
 let active=0,maximum=0,closed=0;
 const connect=(target,options)=>{
  dials++;assert.equal(target.hostname,node.publicAddress);assert(node.allowedPorts.some(row=>row.port===target.port&&row.transport==='tcp'));active++;maximum=Math.max(maximum,active);
  let controller,done=false;
  const socket={opened:new Promise(resolve=>setTimeout(resolve,2)),closed:Promise.resolve(),readable:new ReadableStream({start(value){controller=value;}}),
   writable:new WritableStream({write(bytes){if(target.port===11194){controller.enqueue(resetReply(bytes.subarray(3,11)));controller.close();}else if(target.port===4443){assert.match(new TextDecoder().decode(bytes),/^SSTP_DUPLEX_POST /);controller.enqueue(new TextEncoder().encode('HTTP/1.1 200 OK\r\nContent-Length: 18446744073709551615\r\n\r\n'));controller.close();}}}),
   startTls({expectedServerHostname}){assert.equal(expectedServerHostname,node.vpnEndpoint);return socket;},
   async close(){if(!done){done=true;active--;closed++;}}};return socket;
 };
 const report=await ingress.probeVpnNodeIngress(node,{fetch:dns([node.publicAddress]),connect});
 assert.equal(dials,3);assert(maximum<=3);assert.equal(closed,3);assert.equal(report.externalIngressVerified,false);
 assert(report.checks.filter(row=>row.transport==='udp').every(row=>row.status==='UNVERIFIED'));
 for(const protocol of ['sstp','openvpn'])assert.equal(report.checks.find(row=>row.protocol===protocol).assurance,'protocol-response');
 assert.equal(report.checks.find(row=>row.protocol==='controller').assurance,'tcp-connect');
 const single={...node,allowedPorts:[node.allowedPorts[5]]};
 const refused=await ingress.probeVpnNodeIngress(single,{fetch:dns([node.publicAddress]),connect:()=>{throw Error('ECONNREFUSED');}});assert.equal(refused.checks[0].status,'CLOSED');
 let timedOutClosed=false;
 const timed=await ingress.probeVpnNodeIngress(single,{fetch:dns([node.publicAddress]),timeoutMs:100,connect:()=>({opened:new Promise(()=>{}),closed:Promise.resolve(),async close(){timedOutClosed=true;}})});
 assert.equal(timed.checks[0].status,'FILTERED_OR_BLOCKED');assert(timedOutClosed);assert.match(timed.checks[0].reason,/cannot be distinguished/);
 console.log('VPN node ingress tests passed: public-only pinned DNS/TCP, bounded concurrency/deadlines, protocol replies, precise rules and unverified scoped imports.');
})().catch(error=>{console.error(error);process.exitCode=1;});
