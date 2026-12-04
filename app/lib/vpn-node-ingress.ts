import type {VpnNodeProtocol} from "./vpn-nodes";

export type VpnNodeIngressStatus="OPEN"|"CLOSED"|"FILTERED_OR_BLOCKED"|"UNVERIFIED";
export type VpnNodeIngressCheck={
  protocol:VpnNodeProtocol;transport:"tcp"|"udp";port:number;status:VpnNodeIngressStatus;
  assurance:"tcp-connect"|"protocol-response"|"unverified-import"|"none";
  latencyMs:number|null;reason:string;checkedAt:string;
};
export type VpnNodeIngressTemplates={ociJson:string;ufw:string;nftables:string;notes:string[]};
export type VpnNodeCloudRuleReview={
  source:"oci-json-import";observedAt:string;assurance:"unverified-import";
  matches:{protocol:VpnNodeProtocol;transport:"tcp"|"udp";port:number;matchingRules:number}[];
  reason:string;
};
export type VpnNodeIngressReport={
  schemaVersion:1;nodeId:string;configurationRevision:number;configurationSha256:string;checkedAt:string;challenge:string;
  source:"worker"|"external-import";externalIngressVerified:false;
  dns:{hostname:string;addresses:string[];matchesPublicAddress:boolean;reason:string};
  checks:VpnNodeIngressCheck[];templates:VpnNodeIngressTemplates;importedCloudRules?:VpnNodeCloudRuleReview;
};

/** Conservative global IPv4 scope for diagnostics. Never dial private,
 * shared, link-local, documentation, benchmark, multicast or reserved ranges. */
export function vpnNodePublicIpv4(value:unknown):value is string{
  if(typeof value!=="string"||! /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value))return false;
  const p=value.split(".").map(Number);if(p.some(v=>v>255))return false;
  const [a,b,c]=p;
  return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||
    a===172&&b>=16&&b<=31||a===192&&(b===0&&(c===0||c===2)||b===168||b===88&&c===99)||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
export function vpnNodeHostname(value:unknown):value is string{
  return typeof value==="string"&&value.length<=253&&value===value.toLowerCase()&&value.includes(".")&&
    !/^\d+(?:\.\d+){3}$/.test(value)&&value.split(".").every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))&&
    !value.endsWith(".localhost")&&!value.endsWith(".local")&&!value.endsWith(".internal");
}
