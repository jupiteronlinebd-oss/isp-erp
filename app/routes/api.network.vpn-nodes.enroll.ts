import type {ActionFunctionArgs} from "react-router";
import {readNmsIngestBody} from "../lib/nms-ingest-body.server.mjs";
import {readVpnNodeEnrollmentGrant,completeVpnNodeEnrollment,type VpnNodeEnv} from "../lib/vpn-nodes.server";
import {createVpnNodeRequestKey,issueVpnNodeIdentity} from "../lib/vpn-node-pki.server";
import {vpnReply,vpnFail,vpnFault,vpnErpOrigin,vpnNodeEnrollmentPolicy} from "../lib/vpn-node-operations.server";
import {vpnNodePublicIpv4} from "../lib/vpn-node-ingress";

/** The only public mutation is authenticated by a 256-bit, 15-minute,
 * single-use grant issued by a current installation administrator. */
export async function action({request,context}:ActionFunctionArgs){
  try{
    if(request.method!=="POST")return vpnFail(405,"POST required.");
    const env=context.cloudflare.env as VpnNodeEnv;
    vpnErpOrigin(request,env);
    if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return vpnFail(415,"JSON required.");
    const parsed=await readNmsIngestBody(request,24576);
    if(!parsed.ok||!parsed.body||typeof parsed.body!=="object"||Array.isArray(parsed.body))return vpnFail(400,"Invalid enrollment request.");
    const input=parsed.body as Record<string,unknown>,prepare=input.phase==="prepare";
    const allowed=prepare?["nodeId","revision","token","phase"]:["nodeId","revision","token","csrPem","responseKeyId","responsePublicKey","wireguardPublicKey"];
    if(Object.keys(input).length!==allowed.length||allowed.some(key=>!Object.hasOwn(input,key))||typeof input.nodeId!=="string"||typeof input.token!=="string"||typeof input.revision!=="number")
      return vpnFail(400,"Invalid enrollment fields.");
    const grant=await readVpnNodeEnrollmentGrant(env,input.nodeId,input.token,input.revision);
    await vpnNodeEnrollmentPolicy(env,grant.createdBy);
    // Cloudflare attaches request.cf; a public header alone is not accepted as
    // observation in portable/local adapters. Absence remains unverified.
    const forwarded=request.cf?request.headers.get("CF-Connecting-IP"):null;
    const observedPublicAddress=vpnNodePublicIpv4(forwarded)?forwarded:null;
    // Egress and ingress NAT addresses may differ. This observation is useful
    // diagnostics, never an implicit source-IP binding or ingress proof.
    const common={schemaVersion:1,observedPublicAddress,externalIngressVerified:false};
    if(prepare)return vpnReply({ok:true,...common,node:grant.node});
    if(typeof input.responseKeyId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(input.responseKeyId)||
      typeof input.responsePublicKey!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(input.responsePublicKey)||
      typeof input.wireguardPublicKey!=="string"||!/^[A-Za-z0-9+/]{43}=$/.test(input.wireguardPublicKey))return vpnFail(400,"Valid host response and WireGuard public keys are required.");
    const certificate=await issueVpnNodeIdentity(env,grant.node,input.csrPem),keys=await createVpnNodeRequestKey();
    const enrollment={...certificate,enrolledAt:new Date().toISOString(),requestKeyId:keys.requestKeyId,requestPublicKey:keys.requestPublicKey,
      responseKeyId:input.responseKeyId,responsePublicKey:input.responsePublicKey,wireguardPublicKey:input.wireguardPublicKey};
    // Recheck after certificate/key generation so a newly published OFF policy
    // cannot redeem a grant that was merely valid at the beginning of the call.
    await vpnNodeEnrollmentPolicy(env,grant.createdBy);
    const node=await completeVpnNodeEnrollment(env,input.nodeId,input.token,input.revision,enrollment,{
      requestPrivateKeyPkcs8:keys.requestPrivateKeyPkcs8,requestKeyId:keys.requestKeyId,responseKeyId:input.responseKeyId,
      responsePublicKey:input.responsePublicKey,controlCaCertificatePem:certificate.caPem});
    return vpnReply({ok:true,...common,node,enrollment:node.enrollment});
  }catch(error){return vpnFault(error);}
}
export function loader(){return vpnReply({ok:false,error:"POST with a current enrollment grant is required."},405);}
