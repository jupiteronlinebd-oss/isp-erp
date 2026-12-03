import {address, cidrRange, inRange} from "./ipam-prefix";

export const tunnelProtocols = {
  wireguard: "WireGuard · RouterOS v7",
  l2tp: "L2TP / IPsec · RouterOS v6 & v7",
  sstp: "SSTP · RouterOS v6 & v7",
  openvpn: "OpenVPN · RouterOS v6 & v7",
} as const;
export type TunnelProtocol = keyof typeof tunnelProtocols;
export type OpenvpnCompatibility = "routeros6"|"routeros7";
export type TunnelPool = {cidr:string; gateway:string};
export type TunnelConfig = {
  protocol:TunnelProtocol; endpoint:string; port:number; interfaceName:string;
  managementCidrs:string[]; serverPublicKey:string; clientCertificate:string;
  keepalive:number;
  // An operator's installer target is separate from an observed RouterOS version.
  // Omission remains valid for a legacy profile with a confirmed version.
  openvpnCompatibility?:OpenvpnCompatibility;
};
export type TunnelSecrets = {privateKey?:string; publicKey?:string; username?:string; password?:string; ipsecSecret?:string};
export type TunnelIdentity = {kind:"routerboard"|"software-id"|"system-id"; value:string};
export type TunnelReceipt = {
  tenantId:string; routerId:number; generation:string; address:string; protocol:TunnelProtocol;
  state:"server_ready"|"connected"|"failed"; checkedAt:string; code:string;
  // A gateway must explicitly prove which private management adapters it can route.
  transports:("api"|"api_ssl"|"direct_rest"|"snmp")[];
};

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const tunnelKeyValid=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9+/]{43}=$/.test(value);
export const tunnelText=(value:unknown,max=256):value is string=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value);
function privateRange(cidr:string){
  const range=cidrRange(cidr);
  if(!range||range.bits!==32||range.prefix<8||range.prefix>30)return null;
  // RFC1918 classification, not a destination or source-IP authentication rule.
  const privateRanges=[cidrRange("10.0.0.0/8")!,cidrRange("172.16.0.0/12")!,cidrRange("192.168.0.0/16")!];
  return privateRanges.some(p=>range.start>=p.start&&range.end<=p.end)?range:null;
}
export function tunnelIpv4(value:bigint){
  return [24n,16n,8n,0n].map(shift=>Number((value>>shift)&255n)).join(".");
}
export function validateTunnelPool(value:unknown):TunnelPool{
  if(!value||typeof value!=="object")throw Error("Enter a private tunnel pool and gateway.");
  const p=value as TunnelPool,range=typeof p.cidr==="string"?privateRange(p.cidr):null,gateway=typeof p.gateway==="string"?address(p.gateway):null;
  if(!range||range.prefix<16||p.cidr!==tunnelIpv4(range.start)+"/"+range.prefix||!gateway||gateway.bits!==32||gateway.canonical!==p.gateway||gateway.value<=range.start||gateway.value>=range.end)
    throw Error("Use an aligned private IPv4 pool between /16 and /30 and a usable gateway inside it.");
  return {cidr:p.cidr,gateway:p.gateway};
}
export function nextTunnelAddress(pool:TunnelPool,reserved:Iterable<string>){
  const p=validateTunnelPool(pool),range=cidrRange(p.cidr)!,used=new Set(reserved);used.add(p.gateway);
  for(let ip=range.start+1n;ip<range.end;ip++){const candidate=tunnelIpv4(ip);if(!used.has(candidate))return candidate;}
  throw Error("The tunnel address pool is full. Keep existing reservations and configure another approved pool.");
}
function hostValid(host:unknown):host is string{
  if(!tunnelText(host,253)||host.trim()!==host||/[\s\/\\?#@%:]/.test(host))return false;
  if(/^[0-9.]+$/.test(host)){const ip=address(host);return !!ip&&ip.bits===32&&ip.canonical===host;}
  return host.split(".").every(v=>v.length>0&&v.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(v));
}
export function validateTunnelConfig(value:unknown,pool:TunnelPool):TunnelConfig{
  validateTunnelPool(pool);
  if(!value||typeof value!=="object")throw Error("Enter the tunnel server settings.");
  const c=value as TunnelConfig;
  if(!Object.hasOwn(tunnelProtocols,c.protocol)||!hostValid(c.endpoint)||!Number.isInteger(c.port)||c.port<1||c.port>65535||
    !/^[A-Za-z][A-Za-z0-9_-]{0,30}$/.test(c.interfaceName)||!Number.isInteger(c.keepalive)||c.keepalive<0||c.keepalive>3600)
    throw Error("Check the protocol, server hostname, port, interface name and keepalive interval.");
  // RouterOS L2TP client has no configurable destination-port property.
  if(c.protocol==="l2tp"&&c.port!==1701)throw Error("RouterOS L2TP uses UDP 1701; select a compatible L2TP/IPsec server endpoint.");
  if(!Array.isArray(c.managementCidrs)||!c.managementCidrs.length||c.managementCidrs.length>8||new Set(c.managementCidrs).size!==c.managementCidrs.length||
    c.managementCidrs.some(v=>typeof v!=="string"||!privateRange(v)||v!==tunnelIpv4(privateRange(v)!.start)+"/"+privateRange(v)!.prefix))
    throw Error("Enter one to eight aligned private management networks; a default route is not permitted.");
  if(!c.managementCidrs.some(v=>inRange(pool.gateway,cidrRange(v)!)))throw Error("The management networks must include the tunnel gateway.");
  if(c.protocol==="wireguard"&&!tunnelKeyValid(c.serverPublicKey))throw Error("Enter the WireGuard server public key.");
  if(c.protocol!=="wireguard"&&c.serverPublicKey!=="")throw Error("WireGuard server keys are only used by WireGuard.");
  if(typeof c.clientCertificate!=="string"||c.clientCertificate.length>64||/[\u0000-\u001f\u007f]/.test(c.clientCertificate)||c.protocol==="openvpn"&&c.clientCertificate!==""&&!c.clientCertificate.trim())
    throw Error("Check the existing RouterOS client certificate name, or leave it blank.");
  if(c.openvpnCompatibility!==undefined&&(c.protocol!=="openvpn"||!["routeros6","routeros7"].includes(c.openvpnCompatibility)))
    throw Error("Select RouterOS v6 or v7 compatibility for OpenVPN.");
  return {protocol:c.protocol,endpoint:c.endpoint,port:c.port,interfaceName:c.interfaceName,managementCidrs:[...c.managementCidrs],
    serverPublicKey:c.serverPublicKey,clientCertificate:c.clientCertificate,keepalive:c.keepalive,
    ...(c.openvpnCompatibility!==undefined?{openvpnCompatibility:c.openvpnCompatibility}:{})};
}
/** Validate compatibility before dispatch; never treat the selected target as
 * evidence that a router has been reached or its version has been observed. */
export function tunnelCompatibilityMajor(config:TunnelConfig,observedVersion?:string|null):6|7|null{
  const match=observedVersion?.match(/^([67])\./),observed=match?Number(match[1]) as 6|7:null;
  if(observedVersion&&!observed)throw Error("RouterOS version has not been validated for this tunnel installer.");
  if(config.protocol==="wireguard"&&observed===6)throw Error("WireGuard requires RouterOS v7.");
  if(config.protocol!=="openvpn")return observed;
  const declared=config.openvpnCompatibility==="routeros6"?6:config.openvpnCompatibility==="routeros7"?7:null;
  if(declared&&observed&&declared!==observed)throw Error("The selected OpenVPN compatibility does not match the observed RouterOS version.");
  if(!declared&&!observed)throw Error("Select RouterOS v6 or v7 compatibility for OpenVPN before preparing the server peer.");
  return declared??observed;
}
export function validateTunnelSecrets(protocol:TunnelProtocol,value:TunnelSecrets){
  if(protocol==="wireguard"){
    if(!tunnelKeyValid(value.privateKey)||!tunnelKeyValid(value.publicKey))throw Error("WireGuard client key pair is unavailable.");
  }else if(!tunnelText(value.username,protocol==="openvpn"?27:128)||!tunnelText(value.password,protocol==="openvpn"?233:256))throw Error("Tunnel account credentials are unavailable.");
  if(protocol==="l2tp"&&!tunnelText(value.ipsecSecret,256))throw Error("L2TP requires an IPsec secret.");
}
/** Server accounts use fixed CLI arguments/owned filenames. Validate new inputs
 * and prepare separately so existing encrypted profiles remain retireable. */
export function validateTunnelAccount(protocol:TunnelProtocol,value:unknown){
  const maximum=protocol==="openvpn"?27:128;
  if(typeof value!=="string"||!new RegExp("^[A-Za-z0-9][A-Za-z0-9_.@-]{0,"+(maximum-1)+"}$").test(value))
    throw Error("Tunnel account must start with a letter or number and use only letters, numbers, '.', '_', '@' or '-'. Maximum "+maximum+" characters.");
}
export function validTunnelReceipt(value:unknown,expected:{tenantId:string;routerId:number;generation:string;address:string;protocol:TunnelProtocol},now=Date.now()):value is TunnelReceipt{
  if(!value||typeof value!=="object")return false;
  const r=value as TunnelReceipt,age=now-Date.parse(r.checkedAt);
  return r.tenantId===expected.tenantId&&r.routerId===expected.routerId&&r.generation===expected.generation&&r.address===expected.address&&r.protocol===expected.protocol&&
    ["server_ready","connected","failed"].includes(r.state)&&Number.isFinite(age)&&age>=-5000&&age<=90000&&
    typeof r.code==="string"&&/^[a-z][a-z0-9_.-]{0,79}$/.test(r.code)&&Array.isArray(r.transports)&&new Set(r.transports).size===r.transports.length&&
    r.transports.every(v=>["api","api_ssl","direct_rest","snmp"].includes(v));
}
// RouterOS quotes are generated once here. No UI value is interpolated as code.
export function tunnelRosQuote(value:string){
  if(typeof value!=="string"||/[\u0000-\u001f\u007f]/.test(value))throw Error("Invalid RouterOS string.");
  return '"'+value.replace(/\\/g,"\\\\").replace(/\"/g,'\\"').replace(/\$/g,"\\$")+'"';
}
export function buildTunnelScript(input:{routerId:number;profileId:string;pool:TunnelPool;address:string;config:TunnelConfig;secrets:TunnelSecrets;identity:(TunnelIdentity&{version?:string})|null;routerOsVersion?:string|null}){
  const {routerId,profileId,identity}=input,pool=validateTunnelPool(input.pool),c=validateTunnelConfig(input.config,pool),s=input.secrets;
  validateTunnelSecrets(c.protocol,s);
  const range=cidrRange(pool.cidr)!,ip=address(input.address);
  if(!Number.isSafeInteger(routerId)||routerId<1||!uuid.test(profileId)||!ip||ip.bits!==32||ip.canonical!==input.address||ip.value<=range.start||ip.value>=range.end||input.address===pool.gateway)
    throw Error("Invalid router tunnel reservation.");
  if(identity!==null&&(!identity||!["routerboard","software-id","system-id"].includes(identity.kind)||!tunnelText(identity.value,66)))throw Error("Invalid confirmed router hardware identity.");
  const compatibility=tunnelCompatibilityMajor(c,input.routerOsVersion===undefined?identity?.version??null:input.routerOsVersion);
  const q=tunnelRosQuote,marker="erp-tunnel:"+profileId,iface=q(c.interfaceName),comment=q(marker);
  const identityPath=identity?.kind==="routerboard"?"/system routerboard get serial-number":"/system license get "+identity?.kind;
  const lines=["{",...(identity?[`:local actualIdentity [${identityPath}];`,`:if ($actualIdentity != ${q(identity.value)}) do={ :error "Tunnel installer belongs to another router" };`]:[]),
    ':local rosVersion [/system resource get version];',':local major [:tonum [:pick $rosVersion 0 [:find $rosVersion "."]]];',
    ':if (($major < 6) || ($major > 7)) do={ :error "RouterOS version has not been validated for this tunnel installer" };',
    ...(c.protocol==="wireguard"?[':if ($major < 7) do={ :error "WireGuard requires RouterOS v7" };']:[]),
    ...(c.protocol==="openvpn"?[`:if ($major != ${compatibility}) do={ :error "RouterOS version does not match the selected OpenVPN compatibility" };`]:[]),
    `:if ([:len [/interface find where name=${iface}]] > 0) do={ :if ([/interface get [find where name=${iface}] comment] != ${comment}) do={ :error "Tunnel interface name already belongs to another configuration" } };`];
  const upsert=(path:string,attributes:string)=>lines.push(`:if ([:len [${path} find where name=${iface}]] = 0) do={ ${path} add name=${iface} comment=${comment} ${attributes} } else={ ${path} set [find where name=${iface}] ${attributes} };`);
  if(c.protocol==="wireguard"){
    upsert("/interface wireguard",`private-key=${q(s.privateKey!)} disabled=no`);
    lines.push(`:if ([:len [/interface wireguard peers find where interface=${iface} and comment=${comment}]] > 1) do={ :error "Multiple managed WireGuard peers need review" };`);
    const attrs=`interface=${iface} public-key=${q(c.serverPublicKey)} endpoint-address=${q(c.endpoint)} endpoint-port=${c.port} allowed-address=${q(c.managementCidrs.join(","))} persistent-keepalive=${c.keepalive}s disabled=no`;
    lines.push(`:if ([:len [/interface wireguard peers find where interface=${iface} and comment=${comment}]] = 0) do={ /interface wireguard peers add comment=${comment} ${attrs} } else={ /interface wireguard peers set [find where interface=${iface} and comment=${comment}] ${attrs} };`);
    lines.push(`:if ([:len [/ip address find where comment=${comment}]] > 1) do={ :error "Multiple managed tunnel addresses need review" };`);
    lines.push(`:if ([:len [/ip address find where comment=${comment}]] = 0) do={ /ip address add address=${q(input.address+"/32")} network=${q(pool.gateway)} interface=${iface} comment=${comment} } else={ /ip address set [find where comment=${comment}] address=${q(input.address+"/32")} network=${q(pool.gateway)} interface=${iface} };`);
  }else{
    const attrs=`connect-to=${q(c.endpoint)} user=${q(s.username!)} password=${q(s.password!)} add-default-route=no disabled=no`;
    if(c.protocol==="l2tp")upsert("/interface l2tp-client",attrs+` use-peer-dns=no use-ipsec=yes ipsec-secret=${q(s.ipsecSecret!)} allow=mschap2`);
    if(c.protocol==="sstp")upsert("/interface sstp-client",attrs+` port=${c.port} authentication=mschap2 tls-version=only-1.2 verify-server-certificate=yes verify-server-address-from-certificate=yes`+(c.clientCertificate?` certificate=${q(c.clientCertificate)}`:""));
    if(c.protocol==="openvpn"){
      lines.push(':local ovpnCipher "aes256-cbc"; :local ovpnAuth "sha256"; :if ($major = 6) do={ :set ovpnCipher "aes256"; :set ovpnAuth "sha1" };');
      // RouterOS v6 uses TCP implicitly; the protocol attribute is v7-specific.
      upsert("/interface ovpn-client",attrs+` use-peer-dns=no port=${c.port} mode=ip certificate=${c.clientCertificate?q(c.clientCertificate):"none"} auth=$ovpnAuth cipher=$ovpnCipher tls-version=only-1.2 verify-server-certificate=yes`);
      lines.push(`:if ($major = 7) do={ /interface ovpn-client set [find where name=${iface}] protocol=tcp route-nopull=yes };`);
    }
  }
  for(const network of c.managementCidrs){
    const routeComment=q(marker+":"+network);
    lines.push(`:if ([:len [/ip route find where comment=${routeComment}]] > 1) do={ :error "Multiple managed tunnel routes need review" };`);
    lines.push(`:if ([:len [/ip route find where comment=${routeComment}]] = 0) do={ /ip route add dst-address=${q(network)} gateway=${iface} comment=${routeComment} } else={ /ip route set [find where comment=${routeComment}] dst-address=${q(network)} gateway=${iface} disabled=no };`);
  }
  lines.push(`:put ${q("Tunnel configuration applied for Router ID "+routerId+". Verify the connection in ERP.")};`,"}");
  return lines.join("\n")+"\n";
}
export function tunnelInstallerLine(origin:string,routerId:number,token:string,profileId:string){
  const url=new URL(origin);
  if(url.protocol!=="https:"||url.origin!==origin||!Number.isSafeInteger(routerId)||routerId<1||!/^[a-f0-9]{64}$/.test(token)||!uuid.test(profileId))throw Error("Invalid tunnel installation ticket.");
  const q=tunnelRosQuote,file="erp-tunnel-"+profileId.slice(0,8)+".rsc";
  return `{ :local f ${q(file)}; :do { /tool fetch url=${q(origin+"/api/mikrotik/tunnel-install/"+routerId)} http-header-field=${q("Authorization: Bearer "+token)} check-certificate=yes dst-path=$f; /import file-name=$f; /file remove [find where name=$f] } on-error={ :do { /file remove [find where name=$f] } on-error={}; :error "Tunnel install failed; review the RouterOS error and ERP setup status" } }`;
}
