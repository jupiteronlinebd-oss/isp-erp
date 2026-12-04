import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {readNmsIngestBody} from "../lib/nms-ingest-body.server.mjs";
import {saveVpnNode,loadVpnNodePublic,issueVpnNodeEnrollmentGrant,activateVpnNode,disableVpnNode} from "../lib/vpn-nodes.server";
import {setVpnNodeDefault} from "../lib/vpn-node-routing.server";
import {vpnNodeEnrollmentCommand,vpnNodeSourceArtifacts} from "../lib/vpn-node-source.server";
import {vpnReply,vpnFail,vpnFault,vpnErpOrigin,vpnNodeAdmin,requireVpnAction,protectVpnNodeDraft,vpnNodeBoard,checkVpnNodeIngress,importVpnNodeDiagnostic,renewVpnNodeIdentityForAdmin,type VpnAdminEnv} from "../lib/vpn-node-operations.server";
import type {VpnNodeDraft} from "../lib/vpn-nodes";

export async function loader({request,context}:LoaderFunctionArgs){
  try{
    const env=context.cloudflare.env as VpnAdminEnv,{actor,disabled}=await vpnNodeAdmin(request,env),url=new URL(request.url);
    // The page can render while its refresh control is OFF. A direct request
    // to the refresh API cannot bypass that published action policy.
    if(url.pathname==="/api/network/vpn-nodes")requireVpnAction(disabled,"refresh");
    return vpnReply(await vpnNodeBoard(env,actor,disabled,{cursor:url.searchParams.get("cursor"),selectedNodeId:url.searchParams.get("id")}));
  }catch(error){return vpnFault(error);}
}
export async function action({request,context}:ActionFunctionArgs){
  try{
    const env=context.cloudflare.env as VpnAdminEnv,{actor,disabled}=await vpnNodeAdmin(request,env,true);
    if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return vpnFail(415,"JSON required.");
    const parsed=await readNmsIngestBody(request,262144);
    if(!parsed.ok||!parsed.body||typeof parsed.body!=="object"||Array.isArray(parsed.body))return vpnFail(400,"Invalid node request.");
    const input=parsed.body as Record<string,unknown>,op=input.operation;
    if(typeof op!=="string"||!["save","enrollment","renew_identity","check_ingress","import_diagnostic","activate","disable","set_default"].includes(op))return vpnFail(400,"Unknown VPN node operation.");
    if(input.tenantId!==undefined||input.tenant_id!==undefined)return vpnFail(400,"Tenant identity is set by the installation.");
    requireVpnAction(disabled,op==="save"?(input.id?"edit":"add"):op);
    const id=typeof input.id==="string"?input.id:"",revision=Number(input.revision);
    let extra:Record<string,unknown>={};
    if(op==="save"){
      if(!input.draft||typeof input.draft!=="object"||Array.isArray(input.draft))return vpnFail(400,"Node details are required.");
      const old=id?await loadVpnNodePublic(env,actor,id):null,draft=protectVpnNodeDraft(disabled,input.draft as VpnNodeDraft,old);
      const node=await saveVpnNode(env,actor,{...draft,...(id?{id,revision}:{})});extra={node,selectedNodeId:node.id};
    }else if(op==="enrollment"){
      const origin=vpnErpOrigin(request,env);
      await vpnNodeSourceArtifacts(); // No grant is issued if shipped bootstrap is absent.
      const grant=await issueVpnNodeEnrollmentGrant(env,actor,id,revision);
      extra={node:grant.node,selectedNodeId:id,enrollmentCommand:{command:await vpnNodeEnrollmentCommand(origin,id,grant.revision),token:grant.token,expiresAt:grant.expiresAt}};
    }else if(op==="renew_identity"){
      if(Object.keys(input).some(key=>!["operation","id","revision"].includes(key)))return vpnFail(400,"Identity renewal uses only the existing node identity and a server-verified controller response.");
      extra={...await renewVpnNodeIdentityForAdmin(env,actor,id,revision,disabled),selectedNodeId:id};
    }else if(op==="check_ingress")extra={...await checkVpnNodeIngress(env,actor,id,revision,disabled),selectedNodeId:id};
    else if(op==="import_diagnostic")extra={...await importVpnNodeDiagnostic(env,actor,id,revision,input.diagnosticKind,input.diagnostic,disabled),selectedNodeId:id};
    else if(op==="activate")extra={node:await activateVpnNode(env,actor,id,revision),selectedNodeId:id};
    else if(op==="disable")extra={node:await disableVpnNode(env,actor,id,revision),selectedNodeId:id};
    else {await setVpnNodeDefault(env,actor,id,revision);extra={node:await loadVpnNodePublic(env,actor,id),selectedNodeId:id};}
    return vpnReply({ok:true,...await vpnNodeBoard(env,actor,disabled,{selectedNodeId:String(extra.selectedNodeId)}),...extra});
  }catch(error){return vpnFault(error);}
}
