/** Deployment-owned bridge to the separate Oracle VPN service. Public requests
 * cannot choose a host, key or tenant assignment. The existing service binding
 * remains supported; this adapter supplies its same small fetch contract. */
export type TunnelProvider={fetch(request:Request):Promise<Response>};
export type TunnelBridgeEnv=Partial<import("./auth.server").AuthEnv>&{NID_ENCRYPTION_KEY?:string;ROUTER_TUNNEL_PROVISIONER?:Fetcher;ROUTER_TUNNEL_BRIDGE_CONFIG?:string};
export type TunnelNodeBinding={tenantId:string;nodeId:string;configurationSha256:string};
export type PublicProtocolReadiness={protocol:"wireguard"|"l2tp"|"sstp"|"openvpn";ready:boolean;code:string;
  listeners:{transport:"tcp"|"udp";port:number}[];sessions:{active:number|null;observed:boolean;basis:"recent-handshake-180s"|"connected-session"}};
export type VpnNodeControllerProbe={health:import("./vpn-nodes").VpnNodeHealth;protocols:PublicProtocolReadiness[];code:string;error?:string};
type Connection={tenantIds:string[];hostId:string;keyId:string;endpoint:string;privateKeyPkcs8:string;responseKeys:{keyId:string;publicKey:string}[]};
type SignedRequest={schemaVersion:1;hostId:string;keyId:string;timestamp:string;nonce:string;operation:string;path:string;body:Record<string,unknown>};
const paths=new Set(["capabilities","enrollment","prepare","status","retire"].map(operation=>"/v1/router-tunnels/"+operation));
const identifier=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const headers={"Content-Type":"application/json","Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache"};
const bytes=new TextEncoder();
const deny=(status:number,message:string,code="invalid_request")=>new Response(JSON.stringify({schemaVersion:1,ok:false,code,error:message}),{status,headers});
const fields=(value:Record<string,unknown>,names:string[])=>Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
function textValid(value:string){
  for(const character of value){const code=character.codePointAt(0)!;if(code>=0xd800&&code<=0xdfff)return false;}
  return true;
}
/** Matches the host's compact UTF-8 JSON format. Refuse ambiguous numbers and
 * lone surrogates instead of letting two runtimes sign different bytes. */
export function canonicalTunnelJson(value:unknown,depth=0):string{
  if(depth>12)throw Error("Invalid VPN envelope.");
  if(value===null)return "null";
  if(typeof value==="boolean")return value?"true":"false";
  if(typeof value==="number"){
    if(!Number.isSafeInteger(value)||Object.is(value,-0))throw Error("Invalid VPN envelope.");
    return String(value);
  }
  if(typeof value==="string"){
    if([...value].length>32768||!textValid(value))throw Error("Invalid VPN envelope.");
    return JSON.stringify(value);
  }
  if(Array.isArray(value)){
    if(value.length>128)throw Error("Invalid VPN envelope.");
    return "["+Array.from(value,item=>canonicalTunnelJson(item,depth+1)).join(",")+"]";
  }
  if(record(value)){
    const keys=Object.keys(value).sort();
    if(keys.length>128||keys.some(key=>!/^[\x21-\x7e]{1,128}$/.test(key)))throw Error("Invalid VPN envelope.");
    return "{"+keys.map(key=>JSON.stringify(key)+":"+canonicalTunnelJson(value[key],depth+1)).join(",")+"}";
  }
  throw Error("Invalid VPN envelope.");
}
function encode(value:Uint8Array){return btoa(Array.from(value,byte=>String.fromCharCode(byte)).join("")).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
function decode(value:unknown,min:number,max=min){
  if(typeof value!=="string"||!/^[A-Za-z0-9_-]+$/.test(value)||value.length>max*2)throw Error("Invalid VPN key.");
  let result:Uint8Array<ArrayBuffer>;
  try{result=Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4)),character=>character.charCodeAt(0));}
  catch{throw Error("Invalid VPN key.");}
  if(result.length<min||result.length>max||encode(result)!==value)throw Error("Invalid VPN key.");
  return result;
}
function configured(raw:string):Connection[]{
  if(bytes.encode(raw).byteLength>65536)throw Error("Invalid VPN bridge configuration.");
  const parsed:unknown=JSON.parse(raw);
  if(!record(parsed)||!fields(parsed,["schemaVersion","connections"])||parsed.schemaVersion!==1||!Array.isArray(parsed.connections)||!parsed.connections.length||parsed.connections.length>32)
    throw Error("Invalid VPN bridge configuration.");
  const tenants=new Set<string>();
  return parsed.connections.map(value=>{
    if(!record(value)||!fields(value,["tenantIds","hostId","keyId","endpoint","privateKeyPkcs8","responseKeys"])||!identifier(value.hostId)||!identifier(value.keyId)||
      !Array.isArray(value.tenantIds)||!value.tenantIds.length||value.tenantIds.length>256||!value.tenantIds.every(identifier)||
      typeof value.endpoint!=="string"||!Array.isArray(value.responseKeys)||!value.responseKeys.length||value.responseKeys.length>3)throw Error("Invalid VPN bridge configuration.");
    const url=new URL(value.endpoint);
    if(url.protocol!=="https:"||url.origin!==value.endpoint||url.username||url.password||url.search||url.hash)throw Error("Invalid VPN bridge configuration.");
    for(const tenant of value.tenantIds){if(tenants.has(tenant))throw Error("Ambiguous VPN host assignment.");tenants.add(tenant);}
    decode(value.privateKeyPkcs8,48,128);
    const keys=new Set<string>();
    for(const key of value.responseKeys){
      if(!record(key)||!fields(key,["keyId","publicKey"])||!identifier(key.keyId)||keys.has(key.keyId))throw Error("Invalid VPN bridge configuration.");
      keys.add(key.keyId);decode(key.publicKey,32);
    }
    return value as unknown as Connection;
  });
}
async function boundedBytes(response:Response,limit=32768){
  const reader=response.body?.getReader();if(!reader)throw Error("Missing VPN response.");
  const parts:Uint8Array[]=[];let length=0;
  try{
    for(;;){const value=await reader.read();if(value.done)break;length+=value.value.byteLength;if(length>limit){await reader.cancel();throw Error("VPN response too large.");}parts.push(value.value);}
  }finally{reader.releaseLock();}
  const combined=new Uint8Array(length);let offset=0;for(const part of parts){combined.set(part,offset);offset+=part.byteLength;}
  return combined;
}
async function boundedBody(response:Response,limit=32768){return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await boundedBytes(response,limit))) as unknown;}
async function signRequest(connection:Connection,path:string,body:Record<string,unknown>){
  const unsigned:SignedRequest={schemaVersion:1,hostId:connection.hostId,keyId:connection.keyId,timestamp:new Date().toISOString(),
    nonce:encode(crypto.getRandomValues(new Uint8Array(24))),operation:path.split("/").pop()!,path,body};
  const payload=bytes.encode(canonicalTunnelJson(unsigned));
  const privateKey=await crypto.subtle.importKey("pkcs8",decode(connection.privateKeyPkcs8,48,128),{name:"Ed25519"},false,["sign"]);
  const signature=encode(new Uint8Array(await crypto.subtle.sign("Ed25519",privateKey,payload)));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",payload)),v=>v.toString(16).padStart(2,"0")).join("");
  return {unsigned,signed:{...unsigned,signature},hash};
}
async function verifyResponse(connection:Connection,request:Awaited<ReturnType<typeof signRequest>>,status:number,receipt:unknown){
  const unsigned=request.unsigned;
  if(!record(receipt)||!fields(receipt,["schemaVersion","hostId","keyId","timestamp","nonce","operation","path","requestHash","status","body","signature"])||
    receipt.schemaVersion!==1||receipt.hostId!==connection.hostId||receipt.nonce!==unsigned.nonce||receipt.operation!==unsigned.operation||receipt.path!==unsigned.path||
    receipt.requestHash!==request.hash||receipt.status!==status||!record(receipt.body)||typeof receipt.timestamp!=="string"||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(receipt.timestamp))throw Error("Invalid VPN receipt.");
  const age=Date.now()-Date.parse(receipt.timestamp),key=connection.responseKeys.find(item=>item.keyId===receipt.keyId);
  if(!key||!Number.isFinite(age)||age< -5000||age>60000)throw Error("Invalid VPN receipt.");
  const {signature:receivedSignature,...verified}=receipt;
  const publicKey=await crypto.subtle.importKey("raw",decode(key.publicKey,32),{name:"Ed25519"},false,["verify"]);
  if(!await crypto.subtle.verify("Ed25519",publicKey,decode(receivedSignature,64),bytes.encode(canonicalTunnelJson(verified))))throw Error("Invalid VPN receipt.");
  return receipt.body;
}
async function signedFetch(raw:string,request:Request):Promise<Response>{
  let connections:Connection[];
  try{connections=configured(raw);}catch{return deny(503,"The VPN host bridge configuration needs review.","bridge_config_invalid");}
  const url=new URL(request.url);
  if(request.method!=="POST"||!paths.has(url.pathname)||url.search||url.hash)return deny(400,"Unsupported VPN host operation.");
  let body:Record<string,unknown>;
  try{
    const input=await request.text();if(bytes.encode(input).byteLength>16384)throw Error();
    const value:unknown=JSON.parse(input);
    if(!record(value)||value.schemaVersion!==1||!identifier(value.tenantId)||!Number.isSafeInteger(value.routerId)||Number(value.routerId)<1)throw Error();
    canonicalTunnelJson(value);body=value;
  }catch{return deny(400,"Invalid VPN host request.");}
  const connection=connections.find(item=>item.tenantIds.includes(String(body.tenantId)));
  if(!connection)return deny(403,"No VPN host is assigned to this tenant.","tenant_not_assigned");
  try{
    const signed=await signRequest(connection,url.pathname,body);
    // Never retry: prepare/retire may have reached the server before a timeout.
    const response=await fetch(connection.endpoint+url.pathname,{method:"POST",redirect:"error",headers,
      body:canonicalTunnelJson(signed.signed),signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)])});
    if(!response.headers.get("content-type")?.toLowerCase().startsWith("application/json")){await response.body?.cancel();throw Error();}
    const receipt=await verifyResponse(connection,signed,response.status,await boundedBody(response));
    if(url.pathname==="/v1/router-tunnels/enrollment"&&response.ok){
      const scope=["schemaVersion","tenantId","routerId","profileId","generation","protocol","endpoint","port","pool"];
      if(!fields(body,scope)||body.protocol!=="l2tp"||body.port!==1701||!fields(receipt,[...scope,"ipsecSecret","checkedAt"])||
        scope.some(name=>canonicalTunnelJson(receipt[name])!==canonicalTunnelJson(body[name]))||
        typeof receipt.ipsecSecret!=="string"||!receipt.ipsecSecret.length||receipt.ipsecSecret.length>256||/[\u0000-\u001f\u007f]/.test(receipt.ipsecSecret)||
        typeof receipt.checkedAt!=="string")throw Error();
      const age=Date.now()-Date.parse(receipt.checkedAt);
      if(!Number.isFinite(age)||age< -5000||age>60000)throw Error();
    }
    return new Response(JSON.stringify(receipt),{status:response.status,headers});
  }catch{return deny(502,"The signed VPN server receipt could not be verified. Check its status before trying another operation.","bridge_receipt_unverified");}
}
async function nodeConnection(env:TunnelBridgeEnv,binding:TunnelNodeBinding,requireActive=true){
  if(!env.DB||!identifier(binding.tenantId)||!identifier(binding.nodeId)||!/^[a-f0-9]{64}$/.test(binding.configurationSha256))throw Error("Invalid VPN node binding.");
  const {loadVpnNodePrivate}=await import("./vpn-nodes.server");
  const {node,secrets}=await loadVpnNodePrivate(env as import("./vpn-nodes.server").VpnNodeEnv,binding.tenantId,binding.nodeId);
  if(node.tenantId!==binding.tenantId||node.id!==binding.nodeId||node.configurationSha256!==binding.configurationSha256||
    (requireActive?node.lifecycle!=="active":node.lifecycle==="disabled")||!node.enrollment||!Number.isFinite(Date.parse(node.enrollment.certificateExpiresAt))||Date.parse(node.enrollment.certificateExpiresAt)<=Date.now()||!secrets||
    secrets.requestKeyId!==node.enrollment.requestKeyId||secrets.responseKeyId!==node.enrollment.responseKeyId||secrets.responsePublicKey!==node.enrollment.responsePublicKey)
    throw Error("VPN node identity or configuration is unavailable.");
  const connection=configured(JSON.stringify({schemaVersion:1,connections:[{tenantIds:[node.tenantId],hostId:node.hostId,keyId:secrets.requestKeyId,
    endpoint:node.controlOrigin,privateKeyPkcs8:secrets.requestPrivateKeyPkcs8,responseKeys:[{keyId:secrets.responseKeyId,publicKey:secrets.responsePublicKey}]}]}))[0];
  return{node,connection};
}
async function gatewayConnection(env:TunnelBridgeEnv,tenantId:string,binding?:TunnelNodeBinding){
  if(binding){if(binding.tenantId!==tenantId)throw Error("VPN tenant mismatch.");return(await nodeConnection(env,binding)).connection;}
  if(!env.ROUTER_TUNNEL_BRIDGE_CONFIG)return null;
  return configured(env.ROUTER_TUNNEL_BRIDGE_CONFIG).find(item=>item.tenantIds.includes(tenantId))??null;
}
export async function assertTunnelNodeBinding(env:TunnelBridgeEnv,binding:TunnelNodeBinding){await nodeConnection(env,binding);}
export function approvedTunnelProvisioner(env:TunnelBridgeEnv,binding?:TunnelNodeBinding):TunnelProvider|null{
  if(binding)return{fetch:async request=>{
    try{const {connection}=await nodeConnection(env,binding);return await signedFetch(JSON.stringify({schemaVersion:1,connections:[connection]}),request);}
    catch{return deny(409,"The selected VPN node is inactive, expired or changed. Verify its saved identity and configuration.","node_binding_unavailable");}
  }};
  if(env.ROUTER_TUNNEL_PROVISIONER)return env.ROUTER_TUNNEL_PROVISIONER;
  if(!env.ROUTER_TUNNEL_BRIDGE_CONFIG)return null;
  return {fetch:request=>signedFetch(env.ROUTER_TUNNEL_BRIDGE_CONFIG!,request)};
}

/** Only a nonce-bound signed controller response can attest native readiness.
 * HTTPS success and host readiness do not assert external UDP reachability. */
export async function probeVpnNodeController(env:TunnelBridgeEnv,expected:import("./vpn-nodes").VpnNode,challenge:string):Promise<VpnNodeControllerProbe>{
  const health:import("./vpn-nodes").VpnNodeHealth={checkedAt:new Date().toISOString(),configurationRevision:expected.configurationRevision,
    configurationSha256:expected.configurationSha256,hostId:expected.hostId,version:"router-tunnel-host-v1",signatureVerified:false,tlsVerified:false,
    hostReady:false,externalIngressVerified:false,ingressEvidenceSha256:null};
  try{
    if(!/^[A-Za-z0-9_-]{16,128}$/.test(challenge))throw Error();
    const {node,connection}=await nodeConnection(env,{tenantId:expected.tenantId,nodeId:expected.id,configurationSha256:expected.configurationSha256},false);
    if(node.configurationRevision!==expected.configurationRevision)throw Error();
    const scope={schemaVersion:1,tenantId:node.tenantId,nodeId:node.id,configurationSha256:node.configurationSha256,challenge};
    const signed=await signRequest(connection,"/v1/router-tunnels/node-health",scope);
    const response=await fetch(connection.endpoint+signed.unsigned.path,{method:"POST",redirect:"error",headers,body:canonicalTunnelJson(signed.signed),signal:AbortSignal.timeout(15000)});
    health.tlsVerified=true;
    if(!response.headers.get("content-type")?.toLowerCase().startsWith("application/json")){await response.body?.cancel();throw Error();}
    const receipt=await verifyResponse(connection,signed,response.status,await boundedBody(response));
    if(!response.ok)return{health,protocols:[],code:"controller_rejected",error:"The signed controller rejected this node enrollment or configuration. Review its host assignment."};
    if(!fields(receipt,[...Object.keys(scope),"hostId","checkedAt","version","ready","protocols"])||
      Object.entries(scope).some(([key,value])=>receipt[key]!==value)||receipt.hostId!==node.hostId||receipt.version!=="router-tunnel-host-v1"||
      typeof receipt.ready!=="boolean"||typeof receipt.checkedAt!=="string"||!Array.isArray(receipt.protocols))throw Error();
    const age=Date.now()-Date.parse(receipt.checkedAt);if(!Number.isFinite(age)||age< -5000||age>60000)throw Error();
    const expectedProtocols=[...new Set(node.allowedPorts.filter(port=>port.protocol!=="controller").map(port=>port.protocol.startsWith("l2tp_")?"l2tp":port.protocol))];
    if(receipt.protocols.length!==expectedProtocols.length||receipt.protocols.length>4)throw Error();
    const seen=new Set<string>(),protocols:PublicProtocolReadiness[]=[];
    for(const value of receipt.protocols){
      if(!record(value)||!fields(value,["protocol","ready","code","listeners","sessions"])||typeof value.protocol!=="string"||!expectedProtocols.includes(value.protocol as "wireguard"|"l2tp"|"sstp"|"openvpn")||seen.has(value.protocol)||
        typeof value.ready!=="boolean"||typeof value.code!=="string"||! /^[a-z][a-z0-9_]{0,95}$/.test(value.code)||value.ready!==(value.code==="verified")||!Array.isArray(value.listeners)||
        !record(value.sessions)||!fields(value.sessions,["active","observed","basis"])||typeof value.sessions.observed!=="boolean"||
        value.sessions.basis!==(value.protocol==="wireguard"?"recent-handshake-180s":"connected-session")||
        !(value.sessions.active===null||Number.isSafeInteger(value.sessions.active)&&Number(value.sessions.active)>=0&&Number(value.sessions.active)<=1000000)||
        value.sessions.observed!==(value.sessions.active!==null)||!value.ready&&value.sessions.observed)throw Error();
      const listeners=node.allowedPorts.filter(port=>value.protocol==="l2tp"?port.protocol.startsWith("l2tp_"):port.protocol===value.protocol).map(({transport,port})=>({transport,port}));
      if(value.protocol==="l2tp")listeners.push({transport:"udp",port:1701});
      if(value.listeners.length!==listeners.length)throw Error();const checked=new Set<string>();
      for(const listener of value.listeners){if(!record(listener)||!fields(listener,["transport","port"])||!listeners.some(port=>port.transport===listener.transport&&port.port===listener.port)||checked.has(listener.transport+":"+listener.port))throw Error();checked.add(listener.transport+":"+listener.port);}
      seen.add(value.protocol);protocols.push(value as unknown as PublicProtocolReadiness);
    }
    if(receipt.ready!==(protocols.length>0&&protocols.every(protocol=>protocol.ready)))throw Error();
    health.checkedAt=receipt.checkedAt;health.signatureVerified=true;health.hostReady=receipt.ready;
    return{health,protocols,code:receipt.ready?"controller_ready":"native_setup_incomplete",...(!receipt.ready?{error:"The controller identity is verified. One or more native VPN services still require setup."}:{})};
  }catch{return{health,protocols:[],code:"controller_unverified",error:"The controller TLS connection or signed node-health receipt could not be verified."};}
}

export type TunnelStreamScope={schemaVersion:1;tenantId:string;routerId:number;profileId:string;generation:string;transport:"api"|"api_ssl";port:number;serverName:string;timeoutMs:number};
export type TunnelNativeSocket={readable:ReadableStream<Uint8Array>;writable:WritableStream<Uint8Array>;opened:Promise<void>;closed:Promise<void>;close:()=>Promise<void>};
export const privateGatewayMessages:Record<string,string>={
  private_tls_validation_failed:"TLS certificate validation failed on the private router connection.",
  private_connection_timeout:"The private router connection timed out.",
  private_connection_refused:"The private router refused the selected API port.",
  private_connection_failed:"The private router connection failed.",
  stream_generation_unavailable:"The private router tunnel is no longer available.",
  stream_replayed:"The private router connection request was already consumed.",
  stream_limit:"The private router gateway is busy. Refresh before trying again.",
  assignment_changed:"The private router gateway assignment changed.",
  namespace_switch_unavailable:"The private router namespace is unavailable.",
  namespace_restore_failed:"The private router namespace could not be verified.",
  websocket_unavailable:"The private router stream service is unavailable.",
  private_rest_operation_rejected:"The private REST operation is not supported.",
  private_rest_invalid_response:"The private router returned an invalid REST response.",
  private_rest_response_limit:"The private router REST response exceeded its limit.",
  private_tunnel_config_invalid:"The private router tunnel configuration is invalid.",
  private_tunnel_not_ready:"The private router tunnel is not ready for management.",
  private_tunnel_changed:"The private router tunnel changed during the operation.",
};
class PrivateGatewayError extends Error{}
export const isPrivateGatewayError=(error:unknown):error is Error=>error instanceof PrivateGatewayError;
export const privateGatewayFailure=(code:string)=>new PrivateGatewayError(Object.hasOwn(privateGatewayMessages,code)?privateGatewayMessages[code]:"The private router gateway could not be verified. Check the tunnel connection.");
export type TunnelRestScope=Omit<TunnelStreamScope,"transport">&{transport:"direct_rest";path:string;method:string;authorization:string;body:string|null};
export async function relayTunnelRest(env:TunnelBridgeEnv,scope:TunnelRestScope,address:string,signal?:AbortSignal,binding?:TunnelNodeBinding):Promise<Response>{
  signal?.throwIfAborted();
  let response:Response|undefined;
  try{
    if(!env.ROUTER_TUNNEL_BRIDGE_CONFIG&&!binding||scope.transport!=="direct_rest"||!scope.path.startsWith("/rest/")||scope.path.length>2053||/[\u0000-\u0020\u007f#]/.test(scope.path)||
      !["GET","POST","PUT","PATCH","DELETE"].includes(scope.method)||!/^Basic [A-Za-z0-9+/]+=*$/.test(scope.authorization)||scope.authorization.length>4096||
      !(scope.body===null||typeof scope.body==="string"&&scope.body.length<=8192))throw Error();
    const connection=await gatewayConnection(env,scope.tenantId,binding);if(!connection)throw Error();
    const signed=await signRequest(connection,"/v1/router-tunnels/rest",scope),wire=canonicalTunnelJson(signed.signed);
    if(bytes.encode(wire).byteLength>32768)throw Error();
    response=await fetch(connection.endpoint+signed.unsigned.path,{method:"POST",redirect:"error",headers,body:wire,
      signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(15000)])});
    const raw=response.headers.get("X-Jupiter-VPN-Response");
    const metadata=await verifyResponse(connection,signed,response.status,raw?
      JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(decode(raw,1,16384))):await boundedBody(response));
    if(typeof metadata.code==="string"&&Object.hasOwn(privateGatewayMessages,metadata.code))throw new PrivateGatewayError(privateGatewayMessages[metadata.code]);
    for(const name of ["schemaVersion","tenantId","routerId","profileId","generation","transport","port","serverName"] as const)if(metadata[name]!==scope[name])throw Error();
    const age=Date.now()-Date.parse(String(metadata.checkedAt));
    if(!raw||metadata.code!=="private_rest_response"||metadata.address!==address||metadata.status!==response.status||!Number.isFinite(age)||age< -5000||age>90000||
      !Number.isSafeInteger(metadata.bodyLength)||Number(metadata.bodyLength)<0||Number(metadata.bodyLength)>16777216||typeof metadata.bodySha256!=="string"||!/^[a-f0-9]{64}$/.test(metadata.bodySha256)||
      typeof metadata.contentType!=="string"||metadata.contentType.length>200||/[\r\n]/.test(metadata.contentType)||metadata.contentType!==(response.headers.get("Content-Type")??""))throw Error();
    const payload=response.body?await boundedBytes(response,Number(metadata.bodyLength)):new Uint8Array(0);
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",payload)),v=>v.toString(16).padStart(2,"0")).join("");
    if(payload.byteLength!==metadata.bodyLength||digest!==metadata.bodySha256)throw Error();
    return new Response([204,205,304].includes(response.status)?null:payload,{status:response.status,headers:{"Content-Type":metadata.contentType,"Cache-Control":"private, no-store, max-age=0"}});
  }catch(error){
    try{await response?.body?.cancel();}catch{/* The bounded reader already released/cancelled it. */}
    if(error instanceof PrivateGatewayError)throw error;
    throw new PrivateGatewayError("The private router gateway could not be verified. Check the tunnel connection.");
  }
}
/** The host supplies only a scoped byte transport. RouterOS authentication,
 * identity verification and every read/write allowlist stay in the existing
 * native API adapter; no host-side PPP command implementation is introduced. */
export async function connectTunnelNative(env:TunnelBridgeEnv,scope:TunnelStreamScope,address:string,signal?:AbortSignal,binding?:TunnelNodeBinding):Promise<TunnelNativeSocket>{
  signal?.throwIfAborted();
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!env.ROUTER_TUNNEL_BRIDGE_CONFIG&&!binding||scope.schemaVersion!==1||!identifier(scope.tenantId)||!Number.isSafeInteger(scope.routerId)||scope.routerId<1||
    !uuid.test(scope.profileId)||!uuid.test(scope.generation)||!["api","api_ssl"].includes(scope.transport)||!Number.isInteger(scope.port)||scope.port<1||scope.port>65535||
    typeof scope.serverName!=="string"||scope.serverName.length>253||(scope.transport==="api"?scope.serverName!=="":!/^[A-Za-z0-9_.:-]+$/.test(scope.serverName))||
    !Number.isInteger(scope.timeoutMs)||scope.timeoutMs<500||scope.timeoutMs>15000)
    throw Error("The private router gateway is not configured.");
  const connection=await gatewayConnection(env,scope.tenantId,binding);
  if(!connection)throw Error("The private router gateway is not configured.");
  let socket:WebSocket|undefined;
  const handshake=new AbortController(),handshakeTimer=setTimeout(()=>handshake.abort(),scope.timeoutMs);
  try{
    const signed=await signRequest(connection,"/v1/router-tunnels/connect",scope);
    const response=await fetch(connection.endpoint+signed.unsigned.path,{method:"GET",redirect:"error",headers:{Upgrade:"websocket",
      "X-Jupiter-VPN-Request":encode(bytes.encode(canonicalTunnelJson(signed.signed)))},signal:AbortSignal.any([...(signal?[signal]:[]),handshake.signal])});
    socket=response.webSocket??undefined;
    if(response.status!==101||!socket){
      const receipt=await verifyResponse(connection,signed,response.status,await boundedBody(response));
      if(typeof receipt.code==="string"&&Object.hasOwn(privateGatewayMessages,receipt.code))throw new PrivateGatewayError(privateGatewayMessages[receipt.code]);
      throw Error();
    }
    const raw=response.headers.get("X-Jupiter-VPN-Response");if(!raw)throw Error();
    const receipt=await verifyResponse(connection,signed,101,JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(decode(raw,1,16384))));
    for(const name of ["schemaVersion","tenantId","routerId","profileId","generation","transport","port","serverName"] as const)if(receipt[name]!==scope[name])throw Error();
    const age=Date.now()-Date.parse(String(receipt.checkedAt));
    if(receipt.address!==address||receipt.state!=="stream_open"||receipt.code!=="private_stream_open"||!Number.isFinite(age)||age< -5000||age>90000||
      !Number.isInteger(receipt.maxDurationMs)||Number(receipt.maxDurationMs)<1||Number(receipt.maxDurationMs)>300000||
      !Number.isInteger(receipt.maxBytes)||Number(receipt.maxBytes)<1||Number(receipt.maxBytes)>33554432)throw Error();
    return nativeWebSocketStream(socket,Number(receipt.maxDurationMs),Number(receipt.maxBytes),signal);
  }catch(error){
    try{socket?.accept();}catch{/* Already accepted or unavailable. */}
    try{socket?.close(1000,"Connection rejected");}catch{/* No unverified socket remains usable. */}
    if(error instanceof PrivateGatewayError)throw error;
    if(signal?.aborted)throw Error("Router request cancelled.");
    if(handshake.signal.aborted)throw privateGatewayFailure("private_connection_timeout");
    throw Error("The private router gateway could not be verified. Check the tunnel connection.");
  }finally{clearTimeout(handshakeTimer);}
}

function nativeWebSocketStream(socket:WebSocket,duration:number,limit:number,signal?:AbortSignal):TunnelNativeSocket{
  const pending:Uint8Array[]=[];let pendingBytes=0,received=0,sent=0,finished=false;
  let stream:ReadableStreamDefaultController<Uint8Array>,resolveClosed:()=>void;
  const closed=new Promise<void>(resolve=>{resolveClosed=resolve;});
  let timer:ReturnType<typeof setTimeout>|undefined;
  function finish(error?:Error){
    if(finished)return;finished=true;if(timer)clearTimeout(timer);signal?.removeEventListener("abort",abort);
    socket.removeEventListener("message",message);socket.removeEventListener("close",close);socket.removeEventListener("error",failed);
    try{if(error)stream.error(error);else {for(const chunk of pending)stream.enqueue(chunk);stream.close();}}catch{/* The consumer may already have cancelled. */}
    pending.length=0;pendingBytes=0;
    try{socket.close(1000,"Router session complete");}catch{/* Closed transport. */}
    resolveClosed();
  }
  function drain(){
    while(!finished&&pending.length&&(stream.desiredSize??0)>0){const chunk=pending.shift()!;pendingBytes-=chunk.byteLength;stream.enqueue(chunk);}
  }
  function message(event:MessageEvent){
    if(finished)return;
    if(!(event.data instanceof ArrayBuffer)){finish(Error("Invalid private router stream."));return;}
    const chunk=new Uint8Array(event.data);received+=chunk.byteLength;pendingBytes+=chunk.byteLength;
    if(received+sent>limit||pendingBytes>1048576){finish(Error("Private router stream exceeded its limit."));return;}
    if(chunk.byteLength)pending.push(chunk);drain();
  }
  const close=()=>finish(),failed=()=>finish(Error("Private router stream failed.")),abort=()=>finish(Error("Router request cancelled."));
  const readable=new ReadableStream<Uint8Array>({start(controller){stream=controller;},pull(){drain();},cancel(){finish();}},new ByteLengthQueuingStrategy({highWaterMark:65536}));
  const writable=new WritableStream<Uint8Array>({write(chunk){
    if(finished||!(chunk instanceof Uint8Array))throw Error("Router API session has finished.");
    sent+=chunk.byteLength;if(sent+received>limit){finish(Error("Private router stream exceeded its limit."));throw Error("Private router stream exceeded its limit.");}
    try{socket.send(chunk);}catch{finish(Error("Private router stream failed."));throw Error("Private router stream failed.");}
  },close(){finish();},abort(){finish();}});
  socket.binaryType="arraybuffer";
  socket.addEventListener("message",message);socket.addEventListener("close",close);socket.addEventListener("error",failed);
  signal?.addEventListener("abort",abort,{once:true});timer=setTimeout(()=>finish(Error("Private router stream timed out.")),duration);
  try{if(signal?.aborted)abort();else socket.accept();}catch{finish(Error("Private router stream failed."));throw Error("Private router stream failed.");}
  return {readable,writable,opened:Promise.resolve(),closed,close:async()=>{finish();}};
}
