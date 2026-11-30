import {serveAttendanceConnector,connectorEndpoint} from "../app/lib/hrm-device-connector.server";
import {servePublicGuestPackages} from "../app/lib/public-guest-hotspot.server";
import {ingestHotspotObservation,pruneHotspotObservations} from "./lib/hotspot-observations";
import { readGatewayTenant } from "./lib/gateway-credential-vault";
import { nativeHotspotCommandPaths,runDueHotspotReconcile,type NativeHotspotTransport } from "./lib/hotspot-lifecycle";
import {servePublicBillLookup,type PublicBillEnv} from "../app/lib/public-bill-lookup.server";
import { handlePopBandwidthPool } from "./lib/pop-bandwidth-pool";
import { runDuePopSettlements } from "../app/lib/pop-finance.server";
import { runWholesaleMonthlyBilling } from "../app/lib/wholesale-bandwidth.server";
import { evaluateUpstreamVendorAlerts } from "../app/lib/upstream-vendor-directory.server";
import { readHrmTimeZone } from "../app/lib/hrm-attendance-reconcile.server";
import { hrmWorkDate } from "../app/lib/hrm-punch-state";
import { handleMfsSmsIngest } from "./lib/mfs-sms-ingest";
import { dispatchInvoiceWhatsapp, invoiceWhatsappWebhook } from "../app/lib/invoice-whatsapp.server";
import { invoiceNoticeDetails, monthlyInvoicePortalUrl } from "../app/lib/invoice-delivery";
import {compactIpamReceipts,runIpamRetention} from "../app/lib/retention-cleanup";
import {ipamEnabled,recordIpam} from "../app/lib/ipam.server";
import {collectionKeyPrefix,collectionPreset,routerCollection,inventoryCollectionSql,parseCollection} from "../app/lib/mikrotik-collection.server";
import { createRequestHandler } from "react-router";
import { connect } from "cloudflare:sockets";
import { rollupNmsMetrics } from "./lib/nms-rollup";
import { detectNmsDeviceOutages } from "./lib/nms-alerts";
import { runStorageGovernanceReadOnly, readStorageGovernance } from "../app/lib/storage-governance.server";
import { runScheduledSystemHealth } from "../app/lib/system-health.server.mjs";
import { runHrmSecurityArchive } from "../app/lib/hrm-security-archive.server";
import { runAutoSuspend } from "../app/lib/auto-suspend";
import { runScheduledAutoOff } from "../app/lib/scheduled-auto-off.server";
import { runCustomerSchedules } from "../app/lib/customer-scheduler.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "../app/lib/auth.server";
import { handleHrmDeviceIngest } from "../app/lib/hrm-device-ingest.server";
import { getClientSession } from "../app/lib/client-auth.server";
import { runScheduledMonthlyBilling } from "../app/lib/monthly-billing.server";
import { readDailyBillingPreflight } from "../app/lib/daily-billing-preflight";
import { runMonthEndCustomerInactivity } from "../app/lib/customer-month-end-inactivity.server.mjs";
import { isSmsModuleEnabled, sendSms } from "../app/lib/sms";
import { sendMonthlyBillingEmail } from "../app/lib/email";
import { runMonthlyBtrcDisSchedule } from "./lib/btrc-dis-monthly";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../app/lib/customer-branch-scope.server";
import { linkedCustomerRouter, customerConnectionRead, requestConnection, pullConnectionCommands, acknowledgeConnectionCommand, validPositive, validState } from "../app/lib/customer-connection.server";
import { listTelemetryRegistrations, registerScopedHttpsRouter, withRouterTelemetryMetadata, detectRouterLocation } from "../app/lib/mikrotik-telemetry-registrations.server";
import { withOracleRouterTestStatuses } from "../app/lib/nms-snmp-secret.server";
import { handlePppoeAgentSetup, handlePppoeAgentWebhook } from "../app/lib/pppoe-agent.server";
import { authenticateMikrotikAgentRequest, handleMikrotikAgentAccounting, handleMikrotikAgentAck, handleMikrotikAgentPoll, handleMikrotikAgentPing, handleMikrotikAgentDiscovery, handleMikrotikAgentAdmin, enqueueMikrotikAgentCommand } from "./lib/mikrotik-agent";
import { inspectPppoeMac, normalizePppoeMac, setPppoeMacFromLive } from "../app/lib/pppoe-mac-lock";
import {listForStaff,readListLayout} from "../app/lib/list-layout.server";
import {mergeTable,tableSettings} from "../app/lib/ui-table.server";
import { normalizePingTargetAddress } from "../app/lib/network-ping-target-address";


import {encryptRouterPassword,decryptRouterPassword,routerHostIsPublic} from "../app/lib/mikrotik-credentials.server";
import {modesFor,routerFor,dispatchPppoe,queueCascade,withCustomerDispatch} from "../app/lib/mikrotik-cascade.server";
function validateRouterHost(host:string):string {
  const value=host.trim().toLowerCase();
  if(!routerHostIsPublic(value))throw new Error("Enter a public router IP address or DNS name. Private/LAN addresses are not reachable from ERP.");
  return value;
}
const routerTextEncoder=new TextEncoder();
const routerTextDecoder=new TextDecoder();
function routerEncodeLength(length:number):Uint8Array {
  if(length<0x80)return Uint8Array.of(length);
  if(length<0x4000)return Uint8Array.of((length>>8)|0x80,length&255);
  if(length<0x200000)return Uint8Array.of((length>>16)|0xc0,(length>>8)&255,length&255);
  if(length<0x10000000)return Uint8Array.of((length>>24)|0xe0,(length>>16)&255,(length>>8)&255,length&255);
  return Uint8Array.of(0xf0,(length>>>24)&255,(length>>>16)&255,(length>>>8)&255,length&255);
}
function routerEncodeSentence(words:string[]):Uint8Array {
  const parts:Uint8Array[]=[];let size=1;
  for(const word of words){const body=routerTextEncoder.encode(word);const length=routerEncodeLength(body.length);parts.push(length,body);size+=length.length+body.length;}
  parts.push(Uint8Array.of(0));const result=new Uint8Array(size);let offset=0;
  for(const part of parts){result.set(part,offset);offset+=part.length;}return result;
}
class RouterSentenceReader {
  private buffer=new Uint8Array(0);private offset=0;
  constructor(private reader:ReadableStreamDefaultReader<Uint8Array>){}
  private async byte():Promise<number>{while(this.offset>=this.buffer.length){const next=await this.reader.read();if(next.done)throw new Error("Router closed the API connection.");this.buffer=next.value;this.offset=0;}return this.buffer[this.offset++];}
  private async exact(size:number):Promise<Uint8Array>{const out=new Uint8Array(size);let written=0;while(written<size){if(this.offset>=this.buffer.length){const next=await this.reader.read();if(next.done)throw new Error("Router closed the API connection.");this.buffer=next.value;this.offset=0;}const count=Math.min(size-written,this.buffer.length-this.offset);out.set(this.buffer.subarray(this.offset,this.offset+count),written);this.offset+=count;written+=count;}return out;}
  async sentence():Promise<string[]>{const words:string[]=[];while(true){const first=await this.byte();let length=first;if(first===0)return words;if(first<0x80){}else if((first&0xc0)===0x80)length=((first&0x3f)<<8)|await this.byte();else if((first&0xe0)===0xc0)length=((first&0x1f)<<16)|((await this.byte())<<8)|await this.byte();else if((first&0xf0)===0xe0)length=((first&0x0f)<<24)|((await this.byte())<<16)|((await this.byte())<<8)|await this.byte();else if(first===0xf0)length=(await this.byte())*0x1000000+(await this.byte())*0x10000+(await this.byte())*0x100+await this.byte();else throw new Error("Unsupported RouterOS API frame.");if(length===0)return words;words.push(routerTextDecoder.decode(await this.exact(length)));}}
}
function routerAttributes(words:string[]):Record<string,string>{const out:Record<string,string>={};for(const word of words){if(!word.startsWith("="))continue;const i=word.indexOf("=",1);if(i>1)out[word.slice(1,i)]=word.slice(i+1);}return out;}
async function routerCommand(writer:WritableStreamDefaultWriter<Uint8Array>,reader:RouterSentenceReader,words:string[]):Promise<Record<string,string>[]>{
  await writer.write(routerEncodeSentence(words));const rows:Record<string,string>[]=[];
  while(true){const reply=await reader.sentence();if(reply[0]==="!re")rows.push(routerAttributes(reply.slice(1)));else if(reply[0]==="!trap"||reply[0]==="!fatal")throw new Error(routerAttributes(reply.slice(1)).message||"Router API rejected the request.");else if(reply[0]==="!done")return rows;}
}
async function testRouterApi(hostInput:string,port:number,username:string,password:string,timeoutSeconds:number,readSerial=false,readIdentity=false):Promise<{version:string;boardName:string;serial?:string;identity?:string}>{
  const host=validateRouterHost(hostInput);if(!Number.isInteger(port)||port<1||port>65535)throw new Error("API-SSL port must be between 1 and 65535.");
  if(!username.trim()||username.length>128||!password||password.length>256)throw new Error("Router API username and password are required.");
  const timeout=Math.max(5,Math.min(30,Math.floor(timeoutSeconds||10)));
  const socket=connect({hostname:host,port},{secureTransport:"on",allowHalfOpen:false});
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const work=async()=>{const reader=new RouterSentenceReader(socket.readable.getReader());const writer=socket.writable.getWriter();await routerCommand(writer,reader,["/login","=name="+username.trim(),"=password="+password]);const rows=await routerCommand(writer,reader,["/system/resource/print"]);const resource=rows[0]||{};if(!resource.version)throw new Error("RouterOS version was not returned.");let serial:string|undefined;if(readSerial){const boards=await routerCommand(writer,reader,["/system/routerboard/print","=.proplist=serial-number"]);const value=String(boards[0]?.["serial-number"]||"").trim();if(boards.length!==1||!/^[a-zA-Z0-9_-]{4,64}$/.test(value))throw new Error("Hardware serial unavailable");serial=value;}let identity:string|undefined;if(readIdentity){const rows=await routerCommand(writer,reader,["/system/identity/print","=.proplist=name"]);const value=String(rows[0]?.name||"").trim();if(rows.length===1&&value&&value.length<=80&&!/[\u0000-\u001f\u007f]/.test(value))identity=value;}return{version:resource.version,boardName:resource["board-name"]||"MikroTik",serial,identity};};
    return await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Connection timed out.")),timeout*1000);})]);
  }catch(error){const message=error instanceof Error?error.message:"";if(/certificate|tls|handshake/i.test(message))throw new Error("TLS certificate check failed. Configure API-SSL with a trusted certificate.");if(/password|login|not permitted|permission/i.test(message))throw new Error("Router API login failed. Check the account and its permissions.");if(/timed out|abort/i.test(message))throw new Error("Connection timed out. Check the public API-SSL port and firewall.");if(/disallowed address|cannot connect|proxy request/i.test(message))throw new Error("Router address is unreachable from ERP. Use a public API-SSL address.");throw new Error("Router API connection failed. Check public IP/DNS, API-SSL port, TLS certificate, and API permissions.");}
  finally{if(timer)clearTimeout(timer);try{socket.close();}catch{}}
}

async function verifyActivePppoeSession(env:Env,username:string):Promise<{verified:boolean;routerId:number|null;routerName:string|null}>{
  const secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY;
  const configured=await env.DB.prepare("SELECT id,name,host,port,username,password_ciphertext,timeout_seconds FROM erp_mikrotik_routers WHERE is_active=1 ORDER BY id").all<any>();
  if(!configured.results?.length)return {verified:false,routerId:null,routerName:null};
  const matches:{id:number;name:string}[]=[];
  for(const router of configured.results){
    try{
      const password=await decryptRouterPassword(router.password_ciphertext,secret);
      const socket=connect({hostname:router.host,port:Number(router.port)},{secureTransport:"on",allowHalfOpen:false});
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{
        const work=async()=>{
          const reader=new RouterSentenceReader(socket.readable.getReader());const writer=socket.writable.getWriter();
          await routerCommand(writer,reader,["/login","=name="+router.username,"=password="+password]);
          const rows=await routerCommand(writer,reader,["/ppp/active/print","?name="+username]);
          return rows.some(row=>String(row.name||"").trim().toLowerCase()===username.toLowerCase());
        };
        const active=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Router session check timed out.")),Math.max(5,Math.min(15,Number(router.timeout_seconds)||10))*1000);})]);
        if(active)matches.push({id:Number(router.id),name:String(router.name)});
      }finally{if(timer)clearTimeout(timer);try{socket.close();}catch{}}
    }catch{/* An unreachable router cannot establish customer identity. */}
  }
  return matches.length===1?{verified:true,routerId:matches[0].id,routerName:matches[0].name}:{verified:false,routerId:null,routerName:null};
}
async function handleClientLocationUpdate(request:Request,env:Env):Promise<Response>{
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  const client=await getClientSession(env as AuthEnv,request);
  if(!client)return Response.json({success:false,error:"Client authentication required."},{status:401});
  let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request body."},{status:400});}
  const latitude=Number(body?.latitude),longitude=Number(body?.longitude),accuracy=Number(body?.accuracy);
  if(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)
    return Response.json({success:false,error:"Valid location coordinates are required."},{status:400});
  if(!Number.isFinite(accuracy)||accuracy<0||accuracy>100)return Response.json({success:false,error:"Location accuracy must be 100 metres or better."},{status:400});
  const customer=await env.DB.prepare("SELECT id,username FROM customers WHERE id=? AND status='active'").bind(client.customerId).first<{id:number;username:string|null}>();
  const pppoe=String(customer?.username||"").trim();
  if(!customer||!pppoe)return Response.json({success:false,error:"Your PPPoE Username is not configured. Contact support."},{status:409});
  const verification=await verifyActivePppoeSession(env,pppoe);
  if(!verification.verified)return Response.json({success:false,error:"Your own PPPoE connection could not be verified from a live MikroTik Active Session. Location was not saved."},{status:403});
  await env.DB.prepare("INSERT INTO customer_locations (customer_id,latitude,longitude,accuracy_m,verified,updated_at) VALUES (?,?,?,?,1,datetime('now')) ON CONFLICT(customer_id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude,accuracy_m=excluded.accuracy_m,verified=1,updated_at=datetime('now')").bind(client.customerId,latitude,longitude,accuracy).run();
  await env.DB.prepare("INSERT INTO system_logs (level,category,message,entity_type,entity_id) VALUES ('info','security','Customer location updated after verified active PPPoE session','customer',?)").bind(client.customerId).run();
  return Response.json({success:true,message:"Location updated after PPPoE verification.",verified_pppoe:true},{headers:{"Cache-Control":"no-store"}});
}

async function routerPing(host:string,port:number,username:string,password:string,timeoutSeconds:number,target:string):Promise<{online:boolean;latency_ms:number|null;packet_loss:number|null;sent:number;received:number;raw:string}>{
  const socket=connect({hostname:host,port},{secureTransport:"on",allowHalfOpen:false});let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const work=async()=>{
      const reader=new RouterSentenceReader(socket.readable.getReader());const writer=socket.writable.getWriter();
      await routerCommand(writer,reader,["/login","=name="+username,"=password="+password]);
      const rows=await routerCommand(writer,reader,["/ping","=address="+target,"=count=4"]);
      if(!rows.length)throw new Error("Router returned no ping measurement.");
      const last=rows[rows.length-1]||{};const first=rows[0]||{};
      const sent=Number(last.sent||last["sent-count"]||4);const received=Number(last.received||last["received-count"]||rows.filter(x=>x.time||x["avg-rtt"]).length);
      const raw=JSON.stringify(rows);const rtt=String(last["avg-rtt"]||last.time||first.time||"");
      const parsed=rtt.match(/([0-9]+(?:\.[0-9]+)?)\s*ms/i);
      const latency=parsed?Number(parsed[1]):null;
      const loss=Number.isFinite(Number(last["packet-loss"]))?Number(last["packet-loss"]):Math.max(0,Math.min(100,((sent-received)/Math.max(1,sent))*100));
      return {online:received>0,latency_ms:latency,packet_loss:loss,sent,received,raw};
    };
    return await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Router ping timed out.")),Math.max(5,Math.min(30,timeoutSeconds))*1000);})]);
  }finally{if(timer)clearTimeout(timer);try{socket.close();}catch{}}
}
async function routerDefaultGateways(host:string,port:number,username:string,password:string,timeoutSeconds:number):Promise<string[]>{
  const socket=connect({hostname:host,port},{secureTransport:"on",allowHalfOpen:false});let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const work=async()=>{
      const reader=new RouterSentenceReader(socket.readable.getReader());const writer=socket.writable.getWriter();
      await routerCommand(writer,reader,["/login","=name="+username,"=password="+password]);
      const routes=await routerCommand(writer,reader,["/ip/route/print","?dst-address=0.0.0.0/0"]);
      // RouterOS API print rows do not consistently expose CLI-style flags.
      // A resolved immediate-gw is the strongest indication that a default route is active.
      // Fall back to gateway only when the API explicitly marks the route active.
      const gateways=routes
        .filter(row=>{
          const flags=String(row[".flags"]||"");
          const active=String(row.active||"").toLowerCase();
          return Boolean(String(row["immediate-gw"]||"").trim()) ||
            flags.includes("A") || active==="true" || active==="yes";
        })
        .map(row=>String(row["immediate-gw"]||row.gateway||"").split("%")[0].trim())
        .filter((value,index,all)=>/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)&&all.indexOf(value)===index);
      return gateways;
    };
    return await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Gateway lookup timed out.")),Math.max(5,Math.min(20,timeoutSeconds))*1000);})]);
  }finally{if(timer)clearTimeout(timer);try{socket.close();}catch{}}
}

async function handleNetworkMonitoring(request:Request,env:Env,session:StaffSession):Promise<Response>{
  if(request.method!=="GET")return Response.json({success:false,error:"Method not allowed."},{status:405});
  if(!networkIsAdmin(session)&&!["network.mikrotik.view","network.olt.view","network.switch.view"].some(key=>hasPermission(session,key)))return Response.json({success:false,error:"Network category view permission required."},{status:403});
  const db=env.DB;const secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY;
  try{
    const allRouters=await db.prepare("SELECT r.id,r.name,r.host,r.port,r.username,r.password_ciphertext,r.timeout_seconds,r.routeros_version,r.branch_id,r.pop_id,"+inventoryCollectionSql+" AS collection FROM erp_mikrotik_routers r WHERE r.is_active=1 ORDER BY r.name").all<any>();
    const routers:any[]=[];
    for(const router of allRouters.results||[]){
      if(await networkBranchPopAllowed(db,session,router.branch_id==null?null:Number(router.branch_id),router.pop_id==null?null:Number(router.pop_id)))routers.push(router);
    }
    if(!routers.length)return Response.json({success:true,mode:"unconfigured",message:"No MikroTik routers are assigned to your permitted Branch/POP scope.",checked_at:new Date().toISOString(),routers:[],targets:[]},{headers:{"Cache-Control":"no-store"}});
    const results:any[]=[];
    const enabled=routers.filter(router=>parseCollection(router.collection).ping);
    for(const router of enabled){
      if(router.port<=0||!router.password_ciphertext)continue;
      const targets:any[]=[];
      const password=await decryptRouterPassword(router.password_ciphertext,secret);
      try{
        const gateways=await routerDefaultGateways(router.host,router.port,router.username,password,router.timeout_seconds);
        gateways.forEach((gateway,index)=>targets.push({name:gateways.length===1?"Gateway":`Gateway ${index+1}`,address:gateway,kind:"gateway"}));
      }catch{}
      const deviceRows=await db.prepare("SELECT id,name,ip_address,type,device_type,branch_id,pop_id FROM network_devices WHERE ip_address IS NOT NULL AND trim(ip_address)<>'' AND lower(COALESCE(device_type,type,'')) IN ('olt','switch','router','mikrotik','link','uplink','upstream') ORDER BY name").all<any>();
      for(const d of deviceRows.results||[]){
        const kind=String(d.device_type||d.type||"").toLowerCase();
        const categoryAllowed=kind==="olt"?(networkIsAdmin(session)||hasPermission(session,"network.olt.view")):kind==="switch"?(networkIsAdmin(session)||hasPermission(session,"network.switch.view")):(networkIsAdmin(session)||hasPermission(session,"network.mikrotik.view"));
        if(!categoryAllowed)continue;
        if(!await networkBranchPopAllowed(db,session,d.branch_id==null?null:Number(d.branch_id),d.pop_id==null?null:Number(d.pop_id)))continue;
        if(d.branch_id!==router.branch_id || d.pop_id!==router.pop_id)continue;
        targets.push({name:d.name,address:d.ip_address,kind:kind||"device",device_id:d.id});
      }
      const probes=await Promise.all(targets.map(async target=>{
        try{const p=await routerPing(router.host,router.port,router.username,password,router.timeout_seconds,target.address);return {...target,...p,source_router:router.name,source_router_id:router.id,checked_at:new Date().toISOString()};}
        catch{return {...target,online:null,status:"unknown",latency_ms:null,packet_loss:null,sent:null,received:null,error:"Router probe unavailable",source_router:router.name,source_router_id:router.id,checked_at:new Date().toISOString()};}
      }));
      results.push({id:router.id,name:router.name,host:router.host,version:router.routeros_version,targets:probes});
    }
    const measuredTargets=results.flatMap(r=>r.targets);
    const mode=!enabled.length?"paused":measuredTargets.some(p=>typeof p.online==="boolean")?"live":"unavailable";
    return Response.json({success:true,mode,checked_at:new Date().toISOString(),routers:results,targets:measuredTargets},{headers:{"Cache-Control":"no-store"}});
  }catch(error){return Response.json({success:false,error:"Router-originated monitoring failed. Verify router API-SSL reachability and credentials."},{status:503,headers:{"Cache-Control":"no-store"}});}
}

function ingestHex(bytes: Uint8Array): string { return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join(""); }
async function ingestTokenHash(token: string): Promise<string> {
  return ingestHex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))));
}
function ingestSafeEqual(a: string,b: string): boolean {
  if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;
}
async function handleNetworkIngestCredentials(request:Request,env:Env,session:StaffSession):Promise<Response>{
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
  let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON."},{status:400});}

  const routerId=Number(body?.router_id);
  if(!Number.isSafeInteger(routerId)||routerId<=0)return Response.json({success:false,error:"Valid router_id is required."},{status:400});
  const router=await env.DB.prepare("SELECT r.id,r.name,r.mikrotik_router_id,m.branch_id,m.pop_id FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE r.id=? AND r.is_active=1").bind(routerId).first<{id:number;name:string;mikrotik_router_id:number|null;branch_id:number|null;pop_id:number|null}>();
  if(!router)return Response.json({success:false,error:"Active telemetry router not found."},{status:404});
  if(!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"MikroTik management permission required."},{status:403});
  // Older CGNAT telemetry registrations may predate the ERP inventory link.
  // Only administrators may issue credentials for those legacy rows.
  if(router.mikrotik_router_id==null){
    if(!networkIsAdmin(session))return Response.json({success:false,error:"This telemetry router is not linked to an ERP MikroTik inventory record. Ask an administrator to link it before issuing a token."},{status:409});
  }else if(!await networkBranchPopAllowed(env.DB,session,router.branch_id,router.pop_id)){
    return Response.json({success:false,error:"MikroTik router is outside your assigned management scope."},{status:403});
  }
  let deviceIds:number[]|null=null;
  if(body?.device_ids!==undefined){
    if(!Array.isArray(body.device_ids)||body.device_ids.length>500)return Response.json({success:false,error:"device_ids must be an array of at most 500 device IDs."},{status:400});
    deviceIds=[...new Set(body.device_ids.map(Number))];
    if(deviceIds.some(id=>!Number.isSafeInteger(id)||id<=0))return Response.json({success:false,error:"Invalid device_ids."},{status:400});
    for(const id of deviceIds){const found=await env.DB.prepare("SELECT id,device_type,branch_id,pop_id FROM network_devices WHERE id=?").bind(id).first<any>();if(!found)return Response.json({success:false,error:"One or more network devices were not found."},{status:404});const manageKey=found.device_type==="olt"?"network.olt.manage":"network.switch.manage";if(!hasPermission(session,manageKey)||!await networkBranchPopAllowed(env.DB,session,found.branch_id==null?null:Number(found.branch_id),found.pop_id==null?null:Number(found.pop_id)))return Response.json({success:false,error:"A mapped device is outside your category permission or Branch/POP scope."},{status:403});if(Number(found.branch_id||0)!==Number(router.branch_id||0)||(found.pop_id!=null&&router.pop_id!=null&&Number(found.pop_id)!==Number(router.pop_id)))return Response.json({success:false,error:"Mapped device must belong to the same Branch and compatible POP as the MikroTik router."},{status:400});}
  }
  const token=ingestHex(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash=await ingestTokenHash(token);
  await env.DB.prepare("INSERT INTO network_ingest_credentials (router_id,token_hash,created_by,created_at,updated_at) VALUES (?,?,?,datetime('now'),datetime('now')) ON CONFLICT(router_id) DO UPDATE SET token_hash=excluded.token_hash,created_by=excluded.created_by,updated_at=datetime('now')").bind(routerId,tokenHash,session.staffId).run();
  if(deviceIds!==null){
    const statements=[env.DB.prepare("DELETE FROM network_ingest_device_map WHERE router_id=?").bind(routerId),...deviceIds.map(id=>env.DB.prepare("INSERT INTO network_ingest_device_map (router_id,device_id,created_by) VALUES (?,?,?)").bind(routerId,id,session.staffId))];
    await env.DB.batch(statements);
  }
  await env.DB.prepare("INSERT INTO system_logs (level,category,message,entity_type,entity_id,staff_id) VALUES ('warning','security','Network ingest token rotated','mikrotik_router',?,?)").bind(routerId,session.staffId).run();
  return Response.json({success:true,router_id:routerId,router_name:router.name,token,warning:"Copy this token now. It will not be shown again."},{headers:{"Cache-Control":"no-store"}});
}


async function handleNetworkIngestRouters(request:Request,env:Env,session:StaffSession):Promise<Response>{
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
  let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON."},{status:400});}
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  if(body?.operation==="register_scoped"){
    let {branch_id:branchId,pop_id:popId=null,registration_id:registrationId=null}=body;
    const requestedName=typeof body.name==="string"?body.name.trim():"";
    const requestId=body.request_id;
    const name=requestedName|| (body.new_only===true&&typeof requestId==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)?"Pending router "+requestId:"");
    const validId=(value:unknown)=>typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
    const newOnly=body.new_only===true;
    if(!name||name.length>80||(!validId(branchId)&&!(newOnly&&branchId===null&&popId===null))||(popId!==null&&!validId(popId))||(registrationId!==null&&!validId(registrationId)))
      return Response.json({success:false,error:"Enter a router name and a valid Branch/POP."},{status:400});
    if(newOnly&&branchId===null&&popId===null){
      const detected=await detectRouterLocation(env.DB,session,{host:body.location_host,port:body.location_port,username:body.location_username});
      if(detected){branchId=detected.branch_id;popId=detected.pop_id;}
    }
    return registerScopedHttpsRouter(env.DB,session,name,branchId,popId,registrationId,body.collection_on===true,newOnly);
  }
  // Reversible removal only. Never deactivate a connected, mapped or credentialed HTTPS router.
  if(body?.operation==="archive"||body?.operation==="restore"){
    if(!networkIsAdmin(session)||!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"Administrator permission required to archive or restore HTTPS routers."},{status:403});
    if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
    const id=Number(body?.router_id),restore=body.operation==="restore";
    if(!Number.isSafeInteger(id)||id<1)return Response.json({success:false,error:"Valid HTTPS router ID required."},{status:400});
    const row=await env.DB.prepare("SELECT id,name,is_active,mikrotik_router_id,last_seen_at FROM network_ingest_routers WHERE id=?").bind(id).first<{id:number;name:string;is_active:number;mikrotik_router_id:number|null;last_seen_at:string|null}>();
    if(!row)return Response.json({success:false,error:"HTTPS router not found."},{status:404});
    if(Boolean(row.is_active)===restore)return Response.json({success:true,unchanged:true,message:restore?"Router is already active.":"Router is already archived."},{headers:{"Cache-Control":"no-store"}});
    if(!restore){
      const token=await env.DB.prepare("SELECT 1 FROM network_ingest_credentials WHERE router_id=? LIMIT 1").bind(id).first();
      const agent=await env.DB.prepare("SELECT 1 FROM mikrotik_pppoe_agents WHERE router_id=? LIMIT 1").bind(id).first();
      if(row.mikrotik_router_id!=null||row.last_seen_at||token||agent)return Response.json({success:false,error:"Protected connected router: HTTPS registration has a device link, telemetry history/credential, or PPPoE agent. Remove is blocked to preserve JOS-R5 and customer connectivity."},{status:409,headers:{"Cache-Control":"no-store"}});
    }else{
      const duplicate=await env.DB.prepare("SELECT id FROM network_ingest_routers WHERE id<>? AND is_active=1 AND lower(trim(name))=lower(?) LIMIT 1").bind(id,row.name).first();
      if(duplicate)return Response.json({success:false,error:"Another active HTTPS router has the same name. Rename/reconcile the duplicate before restoring."},{status:409});
    }
    const changed=await env.DB.prepare("UPDATE network_ingest_routers SET is_active=?,updated_at=datetime('now') WHERE id=? AND is_active=?").bind(restore?1:0,id,restore?0:1).run();
    if(Number(changed.meta?.changes)!==1)return Response.json({success:false,error:"Router state changed; refresh and retry."},{status:409});
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'network','network_ingest_router',?,?)")
      .bind(session.staffId,restore?"mikrotik.https_router.restored":"mikrotik.https_router.archived",String(id),JSON.stringify({name:row.name,is_active:restore?1:0,permanent_delete:false})).run();
    return Response.json({success:true,message:restore?"HTTPS router restored.":"Unused HTTPS router archived; no records or tokens deleted.",router_id:id,is_active:restore?1:0},{headers:{"Cache-Control":"no-store"}});
  }


  // Metadata-only rename; no token/key rotation, RouterOS scheduler edit or mapping change.
  if(body?.operation==="rename"){
    if(!networkIsAdmin(session)||!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"Only administrators may edit HTTPS router names."},{status:403});
    if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
    const id=Number(body?.router_id),name=typeof body?.name==="string"?body.name.trim():"";
    if(!Number.isSafeInteger(id)||id<1||name.length<1||name.length>80)return Response.json({success:false,error:"Valid router ID and name (1-80 characters) required."},{status:400});
    const before=await env.DB.prepare("SELECT id,name,is_active FROM network_ingest_routers WHERE id=?").bind(id).first<{id:number;name:string;is_active:number}>();
    if(!before)return Response.json({success:false,error:"HTTPS router not found."},{status:404});
    if(before.name===name)return Response.json({success:true,message:"Router name unchanged.",router_id:id},{headers:{"Cache-Control":"no-store"}});
    const duplicate=await env.DB.prepare("SELECT id FROM network_ingest_routers WHERE id<>? AND is_active=1 AND lower(trim(name))=lower(?) LIMIT 1").bind(id,name).first();
    if(duplicate)return Response.json({success:false,error:"Another active HTTPS router already uses that name."},{status:409});
    await env.DB.prepare("UPDATE network_ingest_routers SET name=?,updated_at=datetime('now') WHERE id=?").bind(name,id).run();
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'mikrotik.https_router.renamed','network','network_ingest_router',?,?,?)")
      .bind(session.staffId,String(id),JSON.stringify({name:before.name}),JSON.stringify({name})).run();
    return Response.json({success:true,message:"HTTPS Router display name updated. Existing telemetry, agent and mapping unchanged.",router_id:id},{headers:{"Cache-Control":"no-store"}});
  }

  // Link an existing HTTPS telemetry registration without rotating its token or touching RouterOS.
  if(body?.existing_ingest_router_id!==undefined){
    if(!networkIsAdmin(session)||!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"Administrator MikroTik management permission required."},{status:403});
    if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked"},{status:403});
    const ingestId=Number(body.existing_ingest_router_id),inventoryId=Number(body.mikrotik_router_id);
    if(!Number.isSafeInteger(ingestId)||ingestId<1||!Number.isSafeInteger(inventoryId)||inventoryId<1)return Response.json({success:false,error:"Valid telemetry and inventory router IDs required."},{status:400});
    const inventory=await env.DB.prepare("SELECT id,name,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(inventoryId).first<any>();
    if(!inventory)return Response.json({success:false,error:"Active MikroTik inventory router not found."},{status:404});
    if(!await networkBranchPopAllowed(env.DB,session,inventory.branch_id,inventory.pop_id))return Response.json({success:false,error:"Router outside assigned scope."},{status:403});
    const existing=await env.DB.prepare("SELECT id,mikrotik_router_id FROM network_ingest_routers WHERE id=? AND is_active=1").bind(ingestId).first<any>();
    if(!existing)return Response.json({success:false,error:"Active telemetry router not found."},{status:404});
    if(existing.mikrotik_router_id!=null&&Number(existing.mikrotik_router_id)!==inventoryId)return Response.json({success:false,error:"Telemetry router is already linked to another inventory router."},{status:409});
    const conflict=await env.DB.prepare("SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND id<>?").bind(inventoryId,ingestId).first<any>();
    if(conflict)return Response.json({success:false,error:"Inventory router is already linked to another telemetry registration."},{status:409});
    if(existing.mikrotik_router_id==null)await env.DB.prepare("UPDATE network_ingest_routers SET mikrotik_router_id=? WHERE id=? AND mikrotik_router_id IS NULL").bind(inventoryId,ingestId).run();
    return Response.json({success:true,linked:true,router_id:ingestId,mikrotik_router_id:inventoryId},{headers:{"Cache-Control":"no-store"}});
  }
  const mikrotikRouterId=Number(body?.mikrotik_router_id||0)||null;
  if(mikrotikRouterId===null&&!networkIsAdmin(session))return Response.json({success:false,error:"Only administrators may register an unlinked telemetry router. Link it to an ERP MikroTik inventory record first."},{status:403});
  let name=typeof body?.name==="string"?body.name.trim().slice(0,80):"";
  if(mikrotikRouterId!==null){
    if(!Number.isSafeInteger(mikrotikRouterId)||mikrotikRouterId<1)return Response.json({success:false,error:"Invalid MikroTik inventory router."},{status:400});
    const inventory=await env.DB.prepare("SELECT id,name,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(mikrotikRouterId).first<{id:number;name:string;branch_id:number|null;pop_id:number|null}>();
    if(!inventory)return Response.json({success:false,error:"Active MikroTik inventory router not found."},{status:404});
    if(!hasPermission(session,"network.mikrotik.manage")||!await networkBranchPopAllowed(env.DB,session,inventory.branch_id,inventory.pop_id))return Response.json({success:false,error:"MikroTik router is outside your assigned management scope."},{status:403});
    name=inventory.name;
    const existing=await env.DB.prepare("SELECT id,name,is_active,last_seen_at FROM network_ingest_routers WHERE mikrotik_router_id=?").bind(mikrotikRouterId).first<any>();
    if(existing)return Response.json({success:true,already_registered:true,router:existing},{headers:{"Cache-Control":"no-store"}});
  }
  if(!name)return Response.json({success:false,error:"Router name or an existing MikroTik inventory router is required."},{status:400});
  const createRegistration=env.DB.prepare(`INSERT INTO network_ingest_routers (name,mikrotik_router_id,created_by)
    SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM network_ingest_routers WHERE is_active=1
      AND lower(trim(name))=lower(?) AND (? IS NULL OR mikrotik_router_id IS NULL OR mikrotik_router_id=?))
    ON CONFLICT DO NOTHING`).bind(name,mikrotikRouterId,session.staffId,name,mikrotikRouterId,mikrotikRouterId);
  const [result]=await env.DB.batch([createRegistration,env.DB.prepare(`INSERT OR IGNORE INTO settings(key,value)
    SELECT ?||last_insert_rowid(),? WHERE changes()=1 AND ? IS NULL`)
    .bind(collectionKeyPrefix+"telemetry.",JSON.stringify(collectionPreset(body.collection_on===true)),mikrotikRouterId)]);
  if(Number(result.meta.changes)!==1){
    const existing=mikrotikRouterId===null?await env.DB.prepare("SELECT min(id) AS id,name,is_active,last_seen_at FROM network_ingest_routers WHERE is_active=1 AND mikrotik_router_id IS NULL AND lower(trim(name))=lower(?) HAVING count(*)=1").bind(name).first():await env.DB.prepare("SELECT id,name,is_active,last_seen_at FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1").bind(mikrotikRouterId).first();
    if(existing)return Response.json({success:true,already_registered:true,router:existing},{headers:{"Cache-Control":"no-store"}});
    return Response.json({success:false,error:"An active HTTPS router with this name already exists or requires review. Select its saved registration."},{status:409});
  }
  return Response.json({success:true,router:{id:result.meta.last_row_id,name,is_active:1,last_seen_at:null,mikrotik_router_id:mikrotikRouterId}},{headers:{"Cache-Control":"no-store"}});

}

// Enumerate each scoped router's existing target keys with index seeks, then
// retrieve the exact newest row (including the existing id tie-breaker).
// This avoids ranking its entire ping history. Unknown legacy target keys
// remain visible, stale rows retain their timestamps, and no data is changed.
function networkLatestPingSql(routerMarks:string):string {
 return `WITH RECURSIVE target_keys(router_id,target_key) AS (
 SELECT r.id,(SELECT p.target_key FROM network_router_ping_samples p WHERE p.router_id=r.id ORDER BY p.target_key LIMIT 1)
 FROM network_ingest_routers r WHERE r.id IN (${routerMarks})
 UNION ALL
 SELECT k.router_id,(SELECT p.target_key FROM network_router_ping_samples p WHERE p.router_id=k.router_id AND p.target_key>k.target_key ORDER BY p.target_key LIMIT 1)
 FROM target_keys k WHERE k.target_key IS NOT NULL
) SELECT p.*,1 AS sample_rank,r.name AS router_name FROM target_keys k
 JOIN network_router_ping_samples p ON p.id=(SELECT s.id FROM network_router_ping_samples s WHERE s.router_id=k.router_id AND s.target_key=k.target_key ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1)
 JOIN network_ingest_routers r ON r.id=p.router_id WHERE k.target_key IS NOT NULL ORDER BY p.router_id,p.target_key`;
}

// When the additive received-at index is available, merge at most 100
// candidates per permitted router. The global top 100 cannot contain a row
// ranked below 100 within its own router. Legacy schema keeps the exact
// original query; no migration or history deletion runs at request time.
function networkPingHistorySql(routerCount:number,indexed:boolean):string {
 if(!Number.isSafeInteger(routerCount)||routerCount<1)throw Error("Invalid ping history scope");
 if(!indexed||routerCount>80){
  const routerMarks=Array.from({length:routerCount},()=>"?").join(",");
  return "SELECT p.*,r.name AS router_name FROM network_router_ping_samples p JOIN network_ingest_routers r ON r.id=p.router_id WHERE p.router_id IN ("+routerMarks+") ORDER BY p.received_at DESC,p.id DESC LIMIT 100";
 }
 const candidates=Array.from({length:routerCount},()=>"SELECT id FROM (SELECT id FROM network_router_ping_samples INDEXED BY idx_network_router_ping_received_scope WHERE router_id=? ORDER BY received_at DESC,id DESC LIMIT 100)").join(" UNION ALL ");
 return "WITH candidates AS ("+candidates+") SELECT p.*,r.name AS router_name FROM candidates c JOIN network_router_ping_samples p ON p.id=c.id JOIN network_ingest_routers r ON r.id=p.router_id ORDER BY p.received_at DESC,p.id DESC LIMIT 100";
}
async function loadNetworkPingHistory(db:D1Database,visibleRouterIds:number[]){
 const ids=[...new Set(visibleRouterIds)];
 if(!ids.length)return {results:[] as any[]};
 const index=ids.length<=80?await db.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='network_router_ping_samples' AND name='idx_network_router_ping_received_scope'").first<{name:string}>():null;
 return db.prepare(networkPingHistorySql(ids.length,index?.name==="idx_network_router_ping_received_scope")).bind(...ids).all<any>();
}

async function handleNetworkIngestStatus(request:Request,env:Env,session:StaffSession):Promise<Response>{
  if(request.method!=="GET")return Response.json({success:false,error:"Method not allowed."},{status:405});
  const admin=networkIsAdmin(session);
  const canMikrotik=admin||hasPermission(session,"network.mikrotik.view");
  const canOlt=admin||hasPermission(session,"network.olt.view");
  const canSwitch=admin||hasPermission(session,"network.switch.view");
  const erpRows=canMikrotik?await env.DB.prepare("SELECT id,name,host,port,routeros_version,board_name,last_test_status,branch_id,pop_id FROM erp_mikrotik_routers WHERE is_active=1 ORDER BY name").all<any>():{results:[] as any[]};
  const visibleErp:any[]=[];
  for(const row of erpRows.results||[]){
    if(await networkBranchPopAllowed(env.DB,session,row.branch_id==null?null:Number(row.branch_id),row.pop_id==null?null:Number(row.pop_id)))visibleErp.push(row);
  }
  const visibleErpIds=new Set(visibleErp.map(r=>Number(r.id)));
  const ingestRows=canMikrotik?await env.DB.prepare("SELECT r.id,r.name,r.is_active,r.mikrotik_router_id,COALESCE(c.last_seen_at,r.last_seen_at) AS last_seen_at FROM network_ingest_routers r LEFT JOIN network_ingest_credentials c ON c.router_id=r.id ORDER BY r.name").all<any>():{results:[] as any[]};
  const visibleRouters=(ingestRows.results||[]).filter((r:any)=>admin||(r.mikrotik_router_id!=null&&visibleErpIds.has(Number(r.mikrotik_router_id))));
  const visibleRouterIds=visibleRouters.map((r:any)=>Number(r.id));
  const deviceRows=await env.DB.prepare("SELECT id,name,type,device_type,ip_address,status,branch_id,pop_id FROM network_devices ORDER BY type,name").all<any>();
  const visibleDevices:any[]=[];
  for(const d of deviceRows.results||[]){
    const kind=String(d.device_type||d.type||"").toLowerCase();
    const categoryAllowed=admin||(kind==="olt"?canOlt:kind==="switch"?canSwitch:false);
    if(categoryAllowed&&await networkBranchPopAllowed(env.DB,session,d.branch_id==null?null:Number(d.branch_id),d.pop_id==null?null:Number(d.pop_id)))visibleDevices.push(d);
  }
  const visibleDeviceIds=new Set(visibleDevices.map(d=>Number(d.id)));
  const hasRouters=visibleRouterIds.length>0,routerMarks=visibleRouterIds.map(()=>"?").join(",");
  const [mappings,traffic,telemetry,pings,pingHistory,links,linkEvents]=hasRouters?await Promise.all([
    env.DB.prepare("SELECT router_id,device_id FROM network_ingest_device_map WHERE router_id IN ("+routerMarks+") ORDER BY router_id,device_id").bind(...visibleRouterIds).all<any>(),
    env.DB.prepare("WITH recent AS (SELECT t.* FROM network_traffic_samples t WHERE t.router_id IN ("+routerMarks+") AND julianday(t.source_timestamp)>=julianday('now','-24 hours') UNION ALL SELECT p.* FROM network_traffic_samples p WHERE p.router_id IN ("+routerMarks+") AND p.id IN (SELECT (SELECT p2.id FROM network_traffic_samples p2 WHERE p2.router_id=t.router_id AND p2.interface_name=t.interface_name AND julianday(p2.source_timestamp)<julianday('now','-24 hours') ORDER BY p2.source_timestamp DESC,p2.id DESC LIMIT 1) FROM network_traffic_samples t WHERE t.router_id IN ("+routerMarks+") AND julianday(t.source_timestamp)>=julianday('now','-24 hours') GROUP BY t.router_id,t.interface_name)),traffic_with_previous AS (SELECT recent.*,LAG(source_timestamp) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_source_timestamp,LAG(rx_bps) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_rx_bps,LAG(tx_bps) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_tx_bps,ROW_NUMBER() OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp DESC,id DESC) AS sample_rank FROM recent) SELECT t.id,t.router_id,r.name AS router_name,t.interface_name,t.rx_bps,t.tx_bps,t.source_timestamp,t.received_at,t.previous_source_timestamp,t.previous_rx_bps,t.previous_tx_bps,CASE WHEN t.previous_source_timestamp IS NOT NULL AND julianday(t.source_timestamp)>julianday(t.previous_source_timestamp) THEN ROUND((julianday(t.source_timestamp)-julianday(t.previous_source_timestamp))*86400,3) ELSE NULL END AS elapsed_seconds FROM traffic_with_previous t JOIN network_ingest_routers r ON r.id=t.router_id WHERE t.router_id IN ("+routerMarks+") AND julianday(t.source_timestamp)>=julianday('now','-24 hours') AND t.sample_rank<=2881 ORDER BY t.source_timestamp DESC,t.id DESC").bind(...visibleRouterIds,...visibleRouterIds,...visibleRouterIds,...visibleRouterIds).all<any>(),
    env.DB.prepare("SELECT t.*,r.name AS router_name FROM network_router_telemetry t JOIN network_ingest_routers r ON r.id=t.router_id WHERE t.router_id IN ("+routerMarks+") ORDER BY t.received_at DESC").bind(...visibleRouterIds).all<any>(),
    env.DB.prepare(networkLatestPingSql(routerMarks)).bind(...visibleRouterIds).all<any>(),
    loadNetworkPingHistory(env.DB,visibleRouterIds),
    env.DB.prepare("SELECT s.*,r.name AS router_name FROM network_router_link_state s JOIN network_ingest_routers r ON r.id=s.router_id WHERE s.router_id IN ("+routerMarks+") ORDER BY r.name,s.interface_name").bind(...visibleRouterIds).all<any>(),
    env.DB.prepare("SELECT e.*,r.name AS router_name FROM network_router_link_events e JOIN network_ingest_routers r ON r.id=e.router_id WHERE e.router_id IN ("+routerMarks+") ORDER BY e.source_timestamp DESC LIMIT 100").bind(...visibleRouterIds).all<any>()
  ]):[{results:[]},{results:[]},{results:[]},{results:[]},{results:[]},{results:[]},{results:[]}];
  const filteredMappings=(mappings.results||[]).filter((m:any)=>visibleDeviceIds.has(Number(m.device_id)));
  return Response.json({success:true,routers:visibleRouters,devices:visibleDevices,mappings:filteredMappings,trafficSamples:traffic.results||[],telemetry:telemetry.results||[],pingSamples:pings.results||[],pingHistory:pingHistory.results||[],linkStates:links.results||[],linkEvents:linkEvents.results||[],erpRouters:visibleErp},{headers:{"Cache-Control":"no-store"}});
}
// A target is globally synced only when *each active telemetry router* has
// actually reported the current destination after the target's last edit.
// Never treat one router's successful custom ping as an ACK from other routers.
// The raw event fields confirm the address observed by RouterOS; a DB fallback
// target_address alone is not evidence of configuration acceptance.
const allRouterPingConfigAcked = `
  EXISTS(SELECT 1 FROM network_ingest_routers active WHERE active.is_active=1)
  AND NOT EXISTS (
    SELECT 1 FROM network_ingest_routers router
    WHERE router.is_active=1 AND NOT EXISTS (
      SELECT 1 FROM network_custom_ping_samples sample
      WHERE sample.router_id=router.id
        AND sample.target_key=t.target_key
        AND datetime(sample.received_at)>=datetime(t.updated_at)
        AND lower(trim(coalesce(
          nullif(json_extract(sample.raw_payload,'$.configured_address'),''),
          json_extract(sample.raw_payload,'$.target_address'),''
        )))=lower(t.address)
    )
  )`;
async function handleNetworkPingTargets(request:Request,env:Env,session:StaffSession):Promise<Response>{
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.view"))return Response.json({success:false,error:"Network view permission required"},{status:403});
 if(request.method==="GET"||request.method==="HEAD"){
  const rows=await env.DB.prepare(`SELECT t.id,t.name,t.address,t.target_key,t.is_enabled,
   CASE WHEN t.is_enabled=1 AND ${allRouterPingConfigAcked} THEN 'synced'
     WHEN t.sync_status='failed' THEN 'failed' ELSE 'pending' END AS sync_status,
   t.created_at,t.updated_at
   FROM network_ping_targets t ORDER BY t.id DESC`).all<any>();
  return Response.json({success:true,targets:rows.results||[]},{headers:{"Cache-Control":"no-store"}});
 }
 if(request.method!=="POST"&&request.method!=="PATCH")return Response.json({success:false,error:"Method not allowed"},{status:405});
 // These targets are pulled by every active router. A Branch/POP-scoped
 // manager must not alter monitoring configuration outside their scope.
 if(!networkIsAdmin(session))return Response.json({success:false,error:"Administrator permission required to change global ping targets"},{status:403});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked"},{status:403});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON required"},{status:415});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 const address=normalizePingTargetAddress(body?.address);
 const name=String(body?.name||address).trim();
 if(!address||!name||name.length>80)return Response.json({success:false,error:"Valid domain, IPv4, or IPv6 address and name (max 80) required"},{status:400});
 if(request.method==="PATCH"){
  const id=Number(body?.id);
  if(!Number.isSafeInteger(id)||id<=0)return Response.json({success:false,error:"Valid site ID required"},{status:400});
  const before=await env.DB.prepare("SELECT id,name,address,target_key,is_enabled,sync_status FROM network_ping_targets WHERE id=?").bind(id).first<any>();
  if(!before)return Response.json({success:false,error:"Saved site not found"},{status:404});
  if(before.name!==name||before.address!==address){
   const duplicate=await env.DB.prepare("SELECT id FROM network_ping_targets WHERE address=? AND id<>?").bind(address,id).first<any>();
   if(duplicate)return Response.json({success:false,error:"Another site already uses that address"},{status:409});
   // Keep target_key stable so earlier custom ping samples and their event IDs remain untouched.
   // An edit requires a fresh router pull/ack; never claim the router already synced it.
   await env.DB.batch([
    env.DB.prepare("UPDATE network_ping_targets SET name=?,address=?,sync_status='pending',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(name,address,id),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,?,?,?,?,?)")
     .bind(session.staffId,"network_ping_target_updated","network","ping_target",String(id),JSON.stringify(before),JSON.stringify({name,address,sync_status:"pending"}))
   ]);
  }
  const target=await env.DB.prepare("SELECT id,name,address,target_key,is_enabled,sync_status,created_at,updated_at FROM network_ping_targets WHERE id=?").bind(id).first<any>();
  return Response.json({success:true,target},{headers:{"Cache-Control":"no-store"}});
 }
 const existing=await env.DB.prepare("SELECT id FROM network_ping_targets WHERE address=?").bind(address).first<any>();
 if(existing)return Response.json({success:false,error:"Site already exists"},{status:409});
 const targetKey="custom_"+Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(address)))).slice(0,12).map(v=>v.toString(16).padStart(2,"0")).join("");
 await env.DB.batch([
  env.DB.prepare("INSERT INTO network_ping_targets(name,address,target_key,created_by) VALUES(?,?,?,?)").bind(name,address,targetKey,session.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
   .bind(session.staffId,"network_ping_target_created","network","ping_target",targetKey,JSON.stringify({name,address,target_key:targetKey,sync_status:"pending"}))
 ]);
 const target=await env.DB.prepare("SELECT id,name,address,target_key,is_enabled,sync_status,created_at,updated_at FROM network_ping_targets WHERE target_key=?").bind(targetKey).first<any>();
 return Response.json({success:true,target},{status:201,headers:{"Cache-Control":"no-store"}});
}

async function handlePacketLossHistory(request:Request,env:Env,session:StaffSession):Promise<Response>{
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.view"))return Response.json({success:false,error:"MikroTik view permission required"},{status:403});
 const url=new URL(request.url),limit=Math.min(200,Math.max(1,Number(url.searchParams.get("limit"))||100)),offset=Math.min(100000,Math.max(0,Number(url.searchParams.get("offset"))||0));
 const routerFilter=Number(url.searchParams.get("router")||0),target=String(url.searchParams.get("target")||"");
 const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
 const allowedTargets=["google","facebook","youtube","whatsapp","imo","cloudflare","gateway"];
 if(target&&!allowedTargets.includes(target)&&!/^custom_[0-9a-f]{24}$/.test(target))return Response.json({success:false,error:"Invalid target"},{status:400});
 if((from&&!/^\d{4}-\d{2}-\d{2}$/.test(from))||(to&&!/^\d{4}-\d{2}-\d{2}$/.test(to)))return Response.json({success:false,error:"Invalid date"},{status:400});
 const routers=await env.DB.prepare("SELECT r.id,r.name,m.branch_id,m.pop_id FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id").all<any>();
 const ids:number[]=[];for(const r of routers.results||[]){if(await networkBranchPopAllowed(env.DB,session,r.branch_id==null?null:Number(r.branch_id),r.pop_id==null?null:Number(r.pop_id)))ids.push(Number(r.id));}
 const emptyMeta={records:0,source_ips:0,gateway_ips:0,destination_ips:0,wan_interfaces:0};
 if(!ids.length)return Response.json({success:true,rows:[],summary:[],total:0,limit,offset,hourly:[],hourlyPeriod:from||to?"selected_dates":"last_7_days",metadata:emptyMeta},{headers:{"Cache-Control":"no-store"}});
 const where=["p.router_id IN ("+ids.map(()=>"?").join(",")+")","p.packet_loss>=1"],params:any[]=[...ids];
 if(routerFilter){if(!ids.includes(routerFilter))return Response.json({success:false,error:"Router not accessible"},{status:403});where.push("p.router_id=?");params.push(routerFilter);}
 if(target){where.push("p.target_key=?");params.push(target);}
 // Date controls use Bangladesh calendar dates; SQLite julianday normalizes stored ISO offsets.
 const bdtStart=(day:string)=>Date.parse(day+"T00:00:00+06:00");
 const fromMs=from?bdtStart(from):null,toMs=to?bdtStart(to):null;
 if((fromMs!==null&&!Number.isFinite(fromMs))||(toMs!==null&&!Number.isFinite(toMs)))return Response.json({success:false,error:"Invalid date"},{status:400});
 if(fromMs!==null&&toMs!==null&&fromMs>toMs)return Response.json({success:false,error:"From date cannot be after To date"},{status:400});
 if(fromMs!==null){where.push("julianday(p.source_timestamp)>=julianday(?)");params.push(new Date(fromMs).toISOString());}
 if(toMs!==null){where.push("julianday(p.source_timestamp)<julianday(?)");params.push(new Date(toMs+86400000).toISOString());}
 const clause=where.join(" AND ");
 // The legacy CHECK constraint permits only seven built-ins; custom ping rows remain isolated.
 const pingRows="(SELECT id,router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip FROM network_router_ping_samples UNION ALL SELECT id,router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip FROM network_custom_ping_samples)";
 const hourlyWhere=where.filter(x=>x!=="p.packet_loss>=1");
 hourlyWhere.push("p.packet_loss IS NOT NULL");
 // All dates: limit the default 24-hour-of-day analysis to recent seven days for bounded D1 queries.
 // Explicit From/To filters use the exact chosen Bangladesh calendar days.
 if(!from&&!to)hourlyWhere.push("julianday(p.source_timestamp)>=julianday('now','-7 days')");
 const hourlyClause=hourlyWhere.join(" AND ");
 const [records,stats,coverage,hourly]=await Promise.all([
  env.DB.prepare("SELECT p.id,p.router_id,r.name AS router_name,p.target_key,p.target_label,p.target_address,p.source_ip,p.destination_ip,p.wan_interface,p.gateway_ip,p.packet_loss,p.latency_ms,p.source_timestamp,p.received_at,p.event_id FROM "+pingRows+" p JOIN network_ingest_routers r ON r.id=p.router_id WHERE "+clause+" ORDER BY julianday(p.source_timestamp) DESC,p.id DESC LIMIT ? OFFSET ?").bind(...params,limit,offset).all<any>(),
  env.DB.prepare("SELECT p.target_key,p.target_label,COUNT(*) AS incidents,ROUND(AVG(p.packet_loss),2) AS average_loss,MAX(p.packet_loss) AS maximum_loss,MAX(p.source_timestamp) AS last_occurrence FROM "+pingRows+" p WHERE "+clause+" GROUP BY p.target_key,p.target_label ORDER BY incidents DESC").bind(...params).all<any>(),
  env.DB.prepare("SELECT COUNT(*) AS records,SUM(CASE WHEN NULLIF(TRIM(p.source_ip),'') IS NOT NULL THEN 1 ELSE 0 END) AS source_ips,SUM(CASE WHEN NULLIF(TRIM(p.gateway_ip),'') IS NOT NULL THEN 1 ELSE 0 END) AS gateway_ips,SUM(CASE WHEN NULLIF(TRIM(p.destination_ip),'') IS NOT NULL OR (p.target_address GLOB '[0-9]*.[0-9]*.[0-9]*.[0-9]*' AND p.target_address NOT GLOB '*[^0-9.]*') THEN 1 ELSE 0 END) AS destination_ips,SUM(CASE WHEN NULLIF(TRIM(p.wan_interface),'') IS NOT NULL THEN 1 ELSE 0 END) AS wan_interfaces FROM "+pingRows+" p WHERE "+clause).bind(...params).first<any>(),
  env.DB.prepare("SELECT CAST(strftime('%H',p.source_timestamp,'+6 hours') AS INTEGER) AS hour,COUNT(*) AS samples,SUM(CASE WHEN p.packet_loss>=1 THEN 1 ELSE 0 END) AS loss_events,ROUND(AVG(p.packet_loss),2) AS average_loss,ROUND(MAX(p.packet_loss),2) AS peak_loss FROM "+pingRows+" p WHERE "+hourlyClause+" GROUP BY hour ORDER BY hour").bind(...params).all<any>()
 ]);
 return Response.json({success:true,rows:records.results||[],summary:stats.results||[],total:Number(coverage?.records||0),limit,offset,hourly:hourly.results||[],hourlyPeriod:from||to?"selected_dates":"last_7_days",metadata:{records:Number(coverage?.records||0),source_ips:Number(coverage?.source_ips||0),gateway_ips:Number(coverage?.gateway_ips||0),destination_ips:Number(coverage?.destination_ips||0),wan_interfaces:Number(coverage?.wan_interfaces||0)}},{headers:{"Cache-Control":"no-store"}});
}


/** Staff API: desired state is independent of lifecycle status and invoices. */
type MacBinding={id:number;caller_id:string;last_seen_at:string};
function macBindingReply(data:unknown,status=200){
 return Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
}
async function latestBoundMac(db:D1Database,routerId:number,customerId:number,username:string){
 const {results}=await db.prepare(`SELECT s.id,s.caller_id,s.last_seen_at
   FROM network_pppoe_sessions s JOIN network_ingest_routers ir ON ir.id=s.router_id
   WHERE ir.mikrotik_router_id=? AND ir.is_active=1 AND s.customer_id=? AND s.pppoe_username=?
    AND s.service_name='pppoe' AND julianday(s.last_seen_at)<=julianday('now')
   ORDER BY julianday(s.last_seen_at) DESC,s.id DESC LIMIT 2`).bind(routerId,customerId,username).all<MacBinding>();
 const first=results[0],mac=normalizePppoeMac(first?.caller_id);
 if(!first||!mac||!first.last_seen_at||results.slice(1).some(row=>row.last_seen_at===first.last_seen_at&&normalizePppoeMac(row.caller_id)!==mac))return null;
 return {id:first.id,mac,seenAt:first.last_seen_at};
}
async function macApprovalKey(env:Env){
 const raw=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY;
 if(typeof raw!=="string"||!/^[0-9a-f]{64}$/i.test(raw))return null;
 const seed=await crypto.subtle.digest("SHA-256",routerTextEncoder.encode("jupiterbd:pppoe-mac-fallback:v1:"+raw));
 return crypto.subtle.importKey("raw",seed,{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
}
function macApprovalBytes(staffId:number,customerId:number,routerId:number,username:string,secretId:string,record:{id:number;mac:string;seenAt:string},expires:number){
 return routerTextEncoder.encode(JSON.stringify([staffId,customerId,routerId,username,secretId,record.id,record.mac,record.seenAt,expires]));
}
async function handleBillingMac(env:Env,session:StaffSession,input:any,customerId:number,mapping:NonNullable<Awaited<ReturnType<typeof linkedCustomerRouter>>>|null):Promise<Response>{
 const fail=(code:string,status=409)=>macBindingReply({success:false,code},status);
 if(!hasPermission(session,"billing.view")||!hasPermission(session,"customers.view")||!hasPermission(session,"network.nms.view"))return fail("NO_PERMISSION",403);
 if(!mapping)return fail("NO_ROUTER");
 const action=input.action,expected=input.expected_state;
 if(!["mac-read","mac-lock","mac-unlock","mac-confirm-last-seen"].includes(action))return fail("INVALID_MAC_ACTION",400);
 if(action!=="mac-read"&&expected!=="locked"&&expected!=="unlocked")return fail("INVALID_MAC_ACTION",400);
 if((action==="mac-lock"||action==="mac-confirm-last-seen")&&expected!=="unlocked"||action==="mac-unlock"&&expected!=="locked")return fail("LOCK_STATE_CHANGED");
 const db=env.DB,admin=session.role==="admin"||session.role==="super_admin";
 const view=await listForStaff(db,session,"billing",[],await mergeTable(db,"billing",await readListLayout(db,"billing"),await tableSettings(db,"billing")));
 if(!["c17","c18"].every(id=>view.items.some(item=>item.id===id&&item.place==="column")))return fail("NO_PERMISSION",403);
 const readCustomer=()=>db.prepare("SELECT trim(COALESCE(c.username,'')) username,lower(trim(COALESCE(c.protocol_type,''))) protocol FROM customers c WHERE c.id=? AND c.archived_at IS NULL"+(admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL))
  .bind(customerId,...(admin?[]:[session.staffId])).first<{username:string;protocol:string}>();
 const work=async()=>{
  let socket:ReturnType<typeof connect>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const customer=await readCustomer(),scope=await linkedCustomerRouter(db,customerId);
   if(!customer||customer.protocol!=="pppoe"||!customer.username||scope?.router_id!==mapping.router_id||!await networkBranchPopAllowed(db,session,scope.branch_id,scope.pop_id))return fail("CUSTOMER_UNVERIFIED");
   const name=customer.username,routerId=mapping.router_id;
   const unique=await db.prepare("SELECT COUNT(*) n FROM customers WHERE archived_at IS NULL AND lower(trim(username))=lower(?)").bind(name).first<{n:number}>();
   if(Number(unique?.n)!==1)return fail("CUSTOMER_UNVERIFIED");
   const router=await db.prepare("SELECT host,port,username,password_ciphertext,timeout_seconds,connection_mode FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<{host:string;port:number;username:string;password_ciphertext:string;timeout_seconds:number;connection_mode:string|null}>();
   if(router?.connection_mode==="router_agent")return fail("MAC_AGENT_NOT_READY");
   if(!router||router.connection_mode!=="api_ssl"||!routerHostIsPublic(router.host)||!Number.isInteger(router.port)||router.port<1||router.port>65535)return fail("NO_API_SSL");
   const password=await decryptRouterPassword(router.password_ciphertext,(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY);
   const channel=socket=connect({hostname:router.host,port:router.port},{secureTransport:"on",allowHalfOpen:false});
   let didWrite=false;
   const perform=async()=>{
    const reader=new RouterSentenceReader(channel.readable.getReader()),writer=channel.writable.getWriter();
    await routerCommand(writer,reader,["/login","=name="+router.username,"=password="+password]);
    const readSecrets=()=>routerCommand(writer,reader,["/ppp/secret/print","=.proplist=.id,name,service,caller-id","?name="+name]);
    const readActive=()=>routerCommand(writer,reader,["/ppp/active/print","=.proplist=name,service,session-id,caller-id","?name="+name,"?service=pppoe"]);
    const check=()=>inspectPppoeMac({readSecrets,readActive},name);
    const start=await check();
    if(!start.ok)return fail(start.code);
    if(action==="mac-read")return macBindingReply({success:true,state:start.state,live_mac:start.live.mac});
    if(start.state!==expected)return fail("LOCK_STATE_CHANGED");
    let fallback:string|undefined,approvalFingerprint:string|undefined;
    if(action==="mac-confirm-last-seen"&&start.live.mac)return fail("ROUTER_STATE_CHANGED");
    if((action==="mac-lock"&&!start.live.mac)||action==="mac-confirm-last-seen"){
     const [record,key]=await Promise.all([latestBoundMac(db,routerId,customerId,name),macApprovalKey(env)]);
     if(!record||!key)return fail("NO_ACTIVE_MAC");
     if(action==="mac-lock"){
      const expires=Date.now()+90_000;
      const sig=new Uint8Array(await crypto.subtle.sign("HMAC",key,macApprovalBytes(session.staffId,customerId,routerId,name,start.secret.id,record,expires)));
      return macBindingReply({success:false,code:"CONFIRM_LAST_SEEN",mac:record.mac,seen_at:record.seenAt,expires,confirmation:Array.from(sig,b=>b.toString(16).padStart(2,"0")).join("")},409);
     }
     if(!Number.isSafeInteger(input.expires)||input.expires<Date.now()||input.expires>Date.now()+90_000||typeof input.confirmation!=="string"||!/^[0-9a-f]{64}$/.test(input.confirmation))return fail("CONFIRMATION_EXPIRED");
     const signature=Uint8Array.from(input.confirmation.match(/../g) as string[],word=>parseInt(word,16));
     if(!await crypto.subtle.verify("HMAC",key,signature,macApprovalBytes(session.staffId,customerId,routerId,name,start.secret.id,record,input.expires)))return fail("CONFIRMATION_EXPIRED");
     fallback=record.mac;
     approvalFingerprint=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",signature)),b=>b.toString(16).padStart(2,"0")).join("");
    }
    const desired=action==="mac-unlock"?"unlock":"lock";
    const out=await setPppoeMacFromLive({readSecrets,readActive,setCallerId:async(id,next)=>{
     if(id!==start.secret.id||desired==="lock"&&next!==(start.live.mac??fallback))throw new Error("Target changed");
     const [current,m]=await Promise.all([readCustomer(),linkedCustomerRouter(db,customerId)]);
     if(current?.username!==name||current.protocol!=="pppoe"||m?.router_id!==routerId||!await networkBranchPopAllowed(db,session,m.branch_id,m.pop_id))throw new Error("Scope changed");
     const intent="mikrotik.mac."+desired+".requested";
     const audit=JSON.stringify({router_id:routerId,source:fallback?"confirmed_last_seen":"live_or_clear",...(approvalFingerprint?{approval_fingerprint:approvalFingerprint}:{})});
     const before=await db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
        SELECT ?,?,'network','customer',?,?
        WHERE ? IS NULL OR NOT EXISTS(SELECT 1 FROM erp_audit_logs
          WHERE action=? AND entity_type='customer' AND entity_id=? AND created_at>=datetime('now','-3 minutes')
          AND CASE WHEN json_valid(after_json) THEN json_extract(after_json,'$.approval_fingerprint')=? ELSE 0 END)`)
      .bind(session.staffId,intent,customerId,audit,approvalFingerprint||null,intent,customerId,approvalFingerprint||null).run();
     if(before.meta.changes!==1)throw new Error("Previous confirmation was already used");
     didWrite=true;
     await routerCommand(writer,reader,["/ppp/secret/set","=.id="+id,"=caller-id="+next]);
    }},name,desired,expected,fallback);
    if(!out.ok)return fail(out.code,out.code==="WRITE_UNCONFIRMED"?502:409);
    await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
     .bind(session.staffId,"mikrotik.mac."+desired+".verified","network","customer",customerId,JSON.stringify({router_id:routerId,state:out.state})).run().catch(()=>console.error("Verified MAC outcome audit unavailable",{customerId,routerId}));
    return macBindingReply({success:true,state:out.state,live_mac:out.liveMac});
   };
   return await Promise.race([perform(),new Promise<Response>(resolve=>{timer=setTimeout(()=>{void channel.close().catch(()=>{});resolve(fail(didWrite?"WRITE_UNCONFIRMED":"ROUTER_UNAVAILABLE",502))},Math.max(5,Math.min(15,Number(router.timeout_seconds)||10))*1000)})]);
  }catch{return fail("ROUTER_UNAVAILABLE",502);}
  finally{if(timer)clearTimeout(timer);try{if(socket)await socket.close();}catch{}}
 };
 return action==="mac-read"?work():withCustomerDispatch(db,customerId,work);
}

async function handleStaffConnectionControl(request:Request,env:Env,session:StaffSession):Promise<Response>{
 const response=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
 const read=request.method==="GET";
 if(!read&&request.method!=="POST")return response({success:false,error:"Method not allowed"},405);
 const need=["customers.update","network.mikrotik.manage"]; // GET/POST match the only roles shown this control.
 if(!need.every(p=>hasPermission(session,p)))return response({success:false,error:"Customer and MikroTik permissions required"},403);
 let input:any;
 if(!read){
  if(!isSameOrigin(request))return response({success:false,error:"Cross-origin request blocked"},403);
  if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return response({success:false,error:"JSON required"},415);
  try{input=await request.json();}catch{return response({success:false,error:"Malformed JSON"},400);}
 }
 const customerId=read?Number(new URL(request.url).searchParams.get("customer_id")):input?.customer_id;
 if(!validPositive(customerId))return response({success:false,error:"Valid numeric customer_id required"},400);
 const customer=await env.DB.prepare("SELECT id FROM customers WHERE id=?").bind(customerId).first();
 if(!customer)return response({success:false,error:"Customer not found"},404);
 const mapping=await linkedCustomerRouter(env.DB,customerId);
 const admin=session.role==="admin"||session.role==="super_admin";
 if(!mapping&&!admin)return response({success:false,error:"Customer router mapping required for scoped access"},403);
 if(mapping&&!await networkBranchPopAllowed(env.DB,session,mapping.branch_id,mapping.pop_id))
  return response({success:false,error:"Router outside assigned Branch / POP"},403);
 if(read)return response({success:true,...await customerConnectionRead(env.DB,customerId)});
 if(typeof input?.action==="string"&&input.action.startsWith("mac-"))return handleBillingMac(env,session,input,customerId,mapping);
 if(!validState(input?.desired_state)||typeof input?.expected_version!=="number"||!Number.isSafeInteger(input.expected_version)||input.expected_version<0)
  return response({success:false,error:"Valid desired_state and expected_version required"},400);
 // Never accept an ON/OFF request that cannot reach a router. Previously an
 // admin could create a permanently Pending command with no valid mapping.
 if(!mapping)return response({success:false,error:"PPPoE router mapping missing or ambiguous. Assign this client to its actual MikroTik before using ON/OFF."},409);
 const pppoe=await env.DB.prepare("SELECT trim(COALESCE(username,'')) AS username,lower(trim(COALESCE(protocol_type,''))) AS protocol_type,COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AS agent_router_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL")
   .bind(customerId).first<{username:string;protocol_type:string;agent_router_id:number|null}>();
 if(!pppoe||pppoe.protocol_type!=="pppoe"||!pppoe.username)
  return response({success:false,error:"Client must have a PPPoE username and protocol before Internet ON/OFF can work."},409);
 const duplicate=await env.DB.prepare("SELECT COUNT(*) AS total FROM customers WHERE archived_at IS NULL AND lower(trim(username))=lower(?)")
   .bind(pppoe.username).first<{total:number}>();
 if(Number(duplicate?.total)!==1)
  return response({success:false,error:"PPPoE username is not unique. Resolve the duplicate client mapping before ON/OFF."},409);
 const agentRouter=await env.DB.prepare("SELECT connection_mode FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
   .bind(mapping.router_id).first<{connection_mode:string}>();
 if(agentRouter?.connection_mode==="router_agent"&&Number(pppoe.agent_router_id)!==Number(mapping.router_id))
  return response({success:false,error:"Client Router Agent mapping does not match its MikroTik assignment. Save the correct router on this client or package."},409);
 const configured=await modesFor(env.DB,mapping.router_id);
 if(configured.length){
   if(!configured.some(m=>m.enabled))return response({success:false,error:"All command routes are disabled"},409);
   const router=await routerFor(env.DB,mapping.router_id);
   if(!router)return response({success:false,error:"Router is inactive"},409);
   return withCustomerDispatch(env.DB,customerId,async()=>{
     const accepted=await requestConnection(env.DB,customerId,input.desired_state,session.staffId,input.expected_version);
     if(!accepted.ok)return accepted;
     const state=await accepted.clone().json() as {version:number;sync_state:string};
     if(state.sync_state==="synced")return accepted;
     const outcome=await dispatchPppoe(env,router,configured,{customerId,username:pppoe.username,enabled:input.desired_state==="on",create:false},
       ()=>queueCascade(env.DB,router.id,customerId));
     const next=outcome==="queued"?"pending":outcome==="applied"?"synced":"failed";
     const detail=outcome==="failed"?"No enabled route confirmed this command":null;
     await env.DB.prepare(`UPDATE customer_connection_control SET sync_state=?,last_error=?,last_attempt_at=datetime('now'),
       last_synced_at=CASE WHEN ?='synced' THEN datetime('now') ELSE last_synced_at END,
       last_synced_state=CASE WHEN ?='synced' THEN desired_state ELSE last_synced_state END
       WHERE customer_id=? AND version=? AND requested_pppoe_username=? AND desired_state=?
       AND (sync_state<>'synced' OR ?='synced')`)
       .bind(next,detail,next,next,customerId,state.version,pppoe.username,input.desired_state,next).run();
     return response({success:outcome!=="failed",version:state.version,sync_state:next,error:detail},outcome==="failed"?502:200);
   });
 }
 const result=await requestConnection(env.DB,customerId,input.desired_state,session.staffId,input.expected_version);
 if(result.ok && agentRouter?.connection_mode==="router_agent"){
   try{await enqueueMikrotikAgentCommand(env.DB,mapping.router_id,customerId);}
   catch{return response({success:false,error:"Request saved but agent queue unavailable",sync_state:"pending"},503);}
 }
 return result;
}
/** The router authenticates with its existing hashed telemetry bearer credential. */
async function handleRouterConnectionControl(request:Request,env:Env,routerId:number):Promise<Response>{
 const response=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
 if(!validPositive(routerId))return response({success:false,error:"Invalid router"},400);
 if(request.method!=="GET"&&request.method!=="POST")return response({success:false,error:"Method not allowed"},405);
 const match=(request.headers.get("Authorization")||"").match(/^Bearer ([0-9a-f]{64})$/i);
 if(!match)return response({success:false,error:"Unauthorized"},401);
 const credential=await env.DB.prepare(
  "SELECT c.token_hash FROM network_ingest_credentials c JOIN network_ingest_routers r ON r.id=c.router_id WHERE c.router_id=? AND r.is_active=1 AND r.mikrotik_router_id IS NOT NULL"
 ).bind(routerId).first<{token_hash:string}>();
 if(!credential||!ingestSafeEqual(await ingestTokenHash(match[1]),credential.token_hash))
  return response({success:false,error:"Unauthorized"},401);
 if(request.method==="GET")return pullConnectionCommands(env.DB,routerId);
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))
  return response({success:false,error:"JSON required"},415);
 let body:any;try{body=await request.json();}catch{return response({success:false,error:"Malformed JSON"},400);}
 return acknowledgeConnectionCommand(env.DB,routerId,body);
}

async function handleRouterPingTargetPull(request:Request,env:Env,routerId:number):Promise<Response>{
 if(request.method!=="GET")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const unauthorized=()=>Response.json({success:false,error:"Unauthorized"},{status:401,headers:{"Cache-Control":"no-store","WWW-Authenticate":"Bearer realm=\"Jupiter ERP Network Telemetry\""}});
 const agent=await authenticateMikrotikAgentRequest(request,env);
 if(agent){
  const linked=await env.DB.prepare("SELECT 1 AS ok FROM network_ingest_routers WHERE id=? AND mikrotik_router_id=? AND is_active=1").bind(routerId,agent.routerId).first<{ok:number}>();
  if(!linked)return unauthorized();
 }else{
  const match=(request.headers.get("Authorization")||"").match(/^Bearer ([0-9a-f]{64})$/i);
  if(!match)return unauthorized();
  const credential=await env.DB.prepare("SELECT c.token_hash FROM network_ingest_credentials c JOIN network_ingest_routers r ON r.id=c.router_id WHERE c.router_id=? AND r.is_active=1").bind(routerId).first<{token_hash:string}>();
  if(!credential||!ingestSafeEqual(await ingestTokenHash(match[1]),credential.token_hash))return unauthorized();
 }
 const collection=await routerCollection(env.DB,"telemetry",routerId);
 const rows=collection.ping?await env.DB.prepare("SELECT target_key,name,address FROM network_ping_targets WHERE is_enabled=1 ORDER BY id ASC LIMIT 100").all<any>():{results:[]};
 return Response.json({success:true,collection,ipam:collection.discovery && await ipamEnabled(env.DB,routerId),targets:rows.results||[]},{headers:{"Cache-Control":"no-store"}});
}

async function handleNetworkIngest(request:Request,env:Env,routerId:number,ipamOnly=false):Promise<Response>{
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405,headers:{"Cache-Control":"no-store"}});
  const unauthorized=()=>Response.json({success:false,error:"Unauthorized."},{status:401,headers:{"Cache-Control":"no-store","WWW-Authenticate":"Bearer realm=\"Jupiter ERP Network Telemetry\""}});
  const agent=await authenticateMikrotikAgentRequest(request,env);
  if(agent){
    const linked=await env.DB.prepare("SELECT 1 AS ok FROM network_ingest_routers WHERE id=? AND mikrotik_router_id=? AND is_active=1").bind(routerId,agent.routerId).first<{ok:number}>();
    if(!linked)return unauthorized();
  }else{
    const authorization=request.headers.get("Authorization")||"";
    const match=authorization.match(/^Bearer ([0-9a-f]{64})$/i);
    if(!match)return unauthorized();
    const credential=await env.DB.prepare("SELECT c.token_hash FROM network_ingest_credentials c JOIN network_ingest_routers r ON r.id=c.router_id WHERE c.router_id=? AND r.is_active=1").bind(routerId).first<{token_hash:string}>();
    if(!credential||!ingestSafeEqual(await ingestTokenHash(match[1]),credential.token_hash))return unauthorized();
  }
  // Per-router abuse protection: supports the normal heartbeat cadence plus bounded device events.
  const rate=await env.DB.prepare("INSERT INTO network_ingest_rate_limits (router_id,window_started_at,request_count) VALUES (?,unixepoch(),1) ON CONFLICT(router_id) DO UPDATE SET request_count=CASE WHEN window_started_at<=unixepoch()-60 THEN 1 ELSE request_count+1 END,window_started_at=CASE WHEN window_started_at<=unixepoch()-60 THEN unixepoch() ELSE window_started_at END RETURNING request_count").bind(routerId).first<{request_count:number}>();
  if(Number(rate?.request_count||0)>180)return Response.json({success:false,error:"Router telemetry rate limit exceeded. Retry shortly."},{status:429,headers:{"Cache-Control":"no-store","Retry-After":"60"}});
  const contentType=request.headers.get("Content-Type")||"";
  if(contentType.split(";")[0].trim().toLowerCase()!=="application/json")return Response.json({success:false,error:"Content-Type must be application/json."},{status:415});
  const maxBytes=ipamOnly?49152:8192;
  const declaredLength=Number(request.headers.get("Content-Length")||0);
  if(declaredLength>maxBytes)return Response.json({success:false,error:"Payload too large."},{status:413});
  if(!request.body)return Response.json({success:false,error:"Request body is required."},{status:400});
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];let totalBytes=0;
  try{
    while(true){
      const part=await reader.read();if(part.done)break;
      totalBytes+=part.value.byteLength;
      if(totalBytes>maxBytes){await reader.cancel();return Response.json({success:false,error:"Payload too large."},{status:413});}
      chunks.push(part.value);
    }
  }catch{return Response.json({success:false,error:"Unable to read request body."},{status:400});}
  const bytes=new Uint8Array(totalBytes);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let raw:string;try{raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{return Response.json({success:false,error:"Request body must be valid UTF-8."},{status:400});}
  let body:any;try{body=JSON.parse(raw);}catch{return Response.json({success:false,error:"Invalid JSON."},{status:400});}
  const eventId=typeof body?.event_id==="string"?body.event_id.trim():"";
  const eventType=String(body?.event_type||"");
  const sourceTimestamp=typeof body?.timestamp==="string"?body.timestamp:"";
  const parsedTimestamp=Date.parse(sourceTimestamp);
  if(!/^[A-Za-z0-9._:-]{8,100}$/.test(eventId)||!(ipamOnly?["ipam"]:["heartbeat","device_status","traffic_sample","router_snapshot","ping_sample","link_status"]).includes(eventType)||!Number.isFinite(parsedTimestamp)||Math.abs(Date.now()-parsedTimestamp)>5*60*1000)
    return Response.json({success:false,error:"Invalid event_id, event_type, or timestamp."},{status:400});
  if(ipamOnly){
    const result=await recordIpam(env.DB,routerId,body,parsedTimestamp,eventId,new Date(parsedTimestamp).toISOString());
    return result?Response.json({success:true,accepted:result.meta.changes>0,changed:result.changed}):Response.json({error:"IPAM is disabled or the sample is invalid."},{status:422});
  }
  if(eventType!=="heartbeat"){
    const policy=await routerCollection(env.DB,"telemetry",routerId);
    const allowed=eventType==="traffic_sample"?policy.graph:eventType==="ping_sample"?policy.ping:
      eventType==="link_status"&&body.link_type==="gateway"?policy.ping&&policy.monitoring:policy.monitoring;
    if(!allowed)return Response.json({success:true,accepted:false,paused:true},{headers:{"Cache-Control":"no-store"}});
  }
  let deviceId:number|null=null;let status:string|null=null;let latency:number|null=null;let loss:number|null=null;
  if(eventType==="device_status"){
    deviceId=Number(body?.device_id);status=String(body?.status||"").toLowerCase();
    if(!Number.isSafeInteger(deviceId)||deviceId<=0||!["online","offline"].includes(status))return Response.json({success:false,error:"device_status requires a valid device_id and online/offline status."},{status:400});
    if(body?.latency_ms!=null){latency=Number(body.latency_ms);if(!Number.isFinite(latency)||latency<0||latency>60000)return Response.json({success:false,error:"Invalid latency_ms."},{status:400});}
    if(body?.packet_loss!=null){loss=Number(body.packet_loss);if(!Number.isFinite(loss)||loss<0||loss>100)return Response.json({success:false,error:"Invalid packet_loss."},{status:400});}
    const device=await env.DB.prepare("SELECT device_id FROM network_ingest_device_map WHERE router_id=? AND device_id=?").bind(routerId,deviceId).first();
    if(!device)return Response.json({success:false,error:"This device is not assigned to the reporting router."},{status:403});
  }
  const isoTimestamp=new Date(parsedTimestamp).toISOString();
  let inserted:any;
  if(eventType==="traffic_sample"){
    const interfaceName=typeof body?.interface_name==="string"?body.interface_name.trim().slice(0,64):"";
    const rxBps=Number(body?.rx_bps),txBps=Number(body?.tx_bps);
    if(!/^[^\u0000-\u001F\u007F]{1,64}$/.test(interfaceName)||!Number.isFinite(rxBps)||rxBps<0||rxBps>1000000000000||!Number.isFinite(txBps)||txBps<0||txBps>1000000000000)return Response.json({success:false,error:"traffic_sample requires interface_name and valid rx_bps/tx_bps."},{status:400});
    inserted=await env.DB.prepare("INSERT OR IGNORE INTO network_traffic_samples (router_id,event_id,interface_name,rx_bps,tx_bps,source_timestamp) VALUES (?,?,?,?,?,?)").bind(routerId,eventId,interfaceName,rxBps,txBps,isoTimestamp).run();
  }else if(eventType==="router_snapshot"){
    const identity=typeof body?.identity==="string"?body.identity.trim().slice(0,64):"";
    const board=typeof body?.board_name==="string"?body.board_name.trim().slice(0,80):"";
    const version=typeof body?.routeros_version==="string"?body.routeros_version.trim().slice(0,40):"";
    const uptime=typeof body?.uptime==="string"?body.uptime.trim().slice(0,80):"";
    const cpu=Number(body?.cpu_load),free=Number(body?.free_memory),total=Number(body?.total_memory);
    if((identity&&!/^[A-Za-z0-9 _.,:@()+_\/-]{1,64}$/.test(identity))||(board&&!/^[A-Za-z0-9 _.,:@()+_\/-]{1,80}$/.test(board))||(version&&!/^[A-Za-z0-9._+() -]{1,40}$/.test(version))||(uptime&&!/^[A-Za-z0-9 dhmsw:,.+-]{1,80}$/.test(uptime))||!Number.isFinite(cpu)||cpu<0||cpu>100||!Number.isSafeInteger(free)||free<0||!Number.isSafeInteger(total)||total<0||free>total)
      return Response.json({success:false,error:"router_snapshot contains invalid metadata."},{status:400});
    inserted=await env.DB.prepare("INSERT INTO network_router_telemetry (router_id,event_id,identity,board_name,routeros_version,uptime,cpu_load,free_memory,total_memory,source_timestamp,received_at) VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(router_id) DO UPDATE SET event_id=excluded.event_id,identity=excluded.identity,board_name=excluded.board_name,routeros_version=excluded.routeros_version,uptime=excluded.uptime,cpu_load=excluded.cpu_load,free_memory=excluded.free_memory,total_memory=excluded.total_memory,source_timestamp=excluded.source_timestamp,received_at=datetime('now')").bind(routerId,eventId,identity||null,board||null,version||null,uptime||null,cpu,free,total,isoTimestamp).run();
  }else if(eventType==="ping_sample"){
    const target=String(body?.target_key||"").toLowerCase();
    const labels:Record<string,string>={google:"Google",facebook:"Facebook",youtube:"YouTube",whatsapp:"WhatsApp",imo:"IMO",cloudflare:"Cloudflare",gateway:"Gateway"};
    const address=typeof body?.target_address==="string"?body.target_address.trim().slice(0,100):"";
    const configuredAddress=typeof body?.configured_address==="string"?body.configured_address.trim().toLowerCase().slice(0,253):"";
    const pingStatus=String(body?.status||"").toLowerCase();
    const pingLatency=body?.latency_ms==null?null:Number(body.latency_ms);
    const pingLoss=body?.packet_loss==null?null:Number(body.packet_loss);
    const pingErrors:string[]=[];
    const customTarget=/^custom_[0-9a-f]{24}$/.test(target)?await env.DB.prepare("SELECT name,address FROM network_ping_targets WHERE target_key=? AND is_enabled=1").bind(target).first<{name:string;address:string}>():null;
    if(!labels[target]&&!customTarget)pingErrors.push("target_key");
    // Optional metadata must never invalidate an otherwise valid ICMP sample.
    // If RouterOS cannot discover its WAN source or gateway, keep the ping and
    // store unknown metadata as NULL instead of rejecting empty strings (400).
    const pingMeta=(value:unknown)=>typeof value==="string"?(value.trim()||null):null;
    const sourceIp=pingMeta(body?.source_ip);
    const destinationIp=pingMeta(body?.destination_ip);
    const wanInterface=pingMeta(body?.wan_interface);
    const gatewayIp=pingMeta(body?.gateway_ip);
    for(const [field,value] of [["source_ip",sourceIp],["destination_ip",destinationIp],["wan_interface",wanInterface],["gateway_ip",gatewayIp]] as const){
      if(value!==null&&(value.length>100||!(/^[A-Za-z0-9_.:%/+-]+$/.test(value))))pingErrors.push(field);
    }
    if(!["online","offline"].includes(pingStatus))pingErrors.push("status");
    if(address&&!/^[A-Za-z0-9_.%:/+-]{1,100}$/.test(address))pingErrors.push("target_address");
    if(pingLatency!==null&&(!Number.isFinite(pingLatency)||pingLatency<0||pingLatency>60000))pingErrors.push("latency_ms");
    if(pingLoss!==null&&(!Number.isFinite(pingLoss)||pingLoss<0||pingLoss>100))pingErrors.push("packet_loss");
    if(pingErrors.length)return Response.json({success:false,error:"Invalid ping_sample fields: "+pingErrors.join(", "),invalid_fields:pingErrors},{status:400,headers:{"Cache-Control":"no-store"}});
    inserted=await env.DB.prepare("INSERT OR IGNORE INTO "+(customTarget?"network_custom_ping_samples":"network_router_ping_samples")+" (router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,raw_payload,source_ip,destination_ip,wan_interface,gateway_ip) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,eventId,target,labels[target]||customTarget?.name,address||customTarget?.address||null,pingStatus,pingLatency,pingLoss,isoTimestamp,raw,sourceIp,destinationIp,wanInterface,gatewayIp).run();
    // After site edits, stale router scripts can keep reporting the old destination.
    // The current configuration is synced only after an authenticated sample echoes the saved address.
    const matchesCurrentConfig=!!customTarget&&(configuredAddress===customTarget.address.toLowerCase()||(!configuredAddress&&address.toLowerCase()===customTarget.address.toLowerCase()));
    if(matchesCurrentConfig&&Number(inserted?.meta?.changes||0)>0)await env.DB.prepare(`
      UPDATE network_ping_targets AS t SET sync_status='synced'
      WHERE t.target_key=? AND t.is_enabled=1 AND t.sync_status!='synced'
        AND ${allRouterPingConfigAcked}
    `).bind(target).run();
  }else if(eventType==="link_status"){
    const interfaceName=typeof body?.interface_name==="string"?body.interface_name.trim().slice(0,64):"";
    const linkType=String(body?.link_type||"interface").toLowerCase();
    const linkStatus=String(body?.status||"").toLowerCase();
    if(!/^[^\u0000-\u001F\u007F]{1,64}$/.test(interfaceName)||!["interface","wan","gateway","upstream"].includes(linkType)||!["up","down"].includes(linkStatus))
      return Response.json({success:false,error:"link_status requires interface_name, valid link_type and up/down status."},{status:400});
    const previous=await env.DB.prepare("SELECT status FROM network_router_link_state WHERE router_id=? AND interface_name=?").bind(routerId,interfaceName).first<{status:string}>();
    if(previous?.status===linkStatus){
      await env.DB.prepare("UPDATE network_router_link_state SET last_seen_at=datetime('now') WHERE router_id=? AND interface_name=?").bind(routerId,interfaceName).run();
      inserted={meta:{changes:0}};
    }else{
      inserted=await env.DB.prepare("INSERT OR IGNORE INTO network_router_link_events (router_id,event_id,interface_name,link_type,status,source_timestamp) VALUES (?,?,?,?,?,?)").bind(routerId,eventId,interfaceName,linkType,linkStatus,isoTimestamp).run();
      if(Number(inserted.meta?.changes||0)===1)await env.DB.prepare("INSERT INTO network_router_link_state (router_id,interface_name,link_type,status,last_changed_at,last_seen_at) VALUES (?,?,?,?,datetime('now'),datetime('now')) ON CONFLICT(router_id,interface_name) DO UPDATE SET link_type=excluded.link_type,last_changed_at=CASE WHEN network_router_link_state.status<>excluded.status THEN datetime('now') ELSE network_router_link_state.last_changed_at END,status=excluded.status,last_seen_at=datetime('now')").bind(routerId,interfaceName,linkType,linkStatus).run();
    }
  }else{
    if(eventType==="heartbeat"&&body.ipam&&typeof body.ipam==="object"){
      const sampled=Date.parse(body.ipam.timestamp);
      if(Number.isFinite(sampled)&&sampled<=parsedTimestamp&&Date.now()-sampled<=300000){
        try{inserted=await recordIpam(env.DB,routerId,body.ipam,sampled,eventId,isoTimestamp);}
        catch(error){console.error("IPAM heartbeat extension unavailable",error);}
      }
    }
    if(!inserted)inserted=await env.DB.prepare("INSERT OR IGNORE INTO network_ingest_events (router_id,event_id,event_type,device_id,status,latency_ms,packet_loss,source_timestamp) VALUES (?,?,?,?,?,?,?,?)").bind(routerId,eventId,eventType,deviceId,status,latency,loss,isoTimestamp).run();
  }
  if(eventType!=="router_snapshot"&&Number(inserted.meta?.changes||0)===0)return Response.json({success:true,duplicate:true},{headers:{"Cache-Control":"no-store"}});
  await env.DB.prepare("UPDATE network_ingest_credentials SET last_seen_at=datetime('now'),updated_at=datetime('now') WHERE router_id=?").bind(routerId).run();
  await env.DB.prepare("UPDATE network_ingest_routers SET last_seen_at=datetime('now') WHERE id=?").bind(routerId).run();
  if(eventType==="device_status"&&deviceId&&status){
    await env.DB.prepare("UPDATE network_devices SET status=?,last_seen=datetime('now'),updated_at=datetime('now') WHERE id=?").bind(status,deviceId).run();
    await env.DB.prepare("INSERT INTO network_monitoring (device_id,status,latency_ms,checked_at) VALUES (?,?,?,datetime('now'))").bind(deviceId,status,latency).run();
  }
  return Response.json({success:true,accepted:true},{headers:{"Cache-Control":"no-store"}});
}



function acctText(v:unknown,n=128):string{return typeof v==="string"?v.trim().slice(0,n):"";}
function acctIp(v:unknown):string|null{const s=acctText(v,45);return s&&/^[0-9a-fA-F:.]{2,45}$/.test(s)?s:null;}
function acctPort(v:unknown):number|null{if(v==null||v==="")return null;const n=Number(v);return Number.isSafeInteger(n)&&n>=0&&n<=65535?n:null;}
function acctInt(v:unknown):number|null{const n=Number(v);return Number.isSafeInteger(n)&&n>=0?n:null;}
function acctTime(v:unknown,fallback:string):string|null{const s=typeof v==="string"&&v.trim()?v.trim():fallback;const n=Date.parse(s);return Number.isFinite(n)?new Date(n).toISOString():null;}
async function acctCustomer(env:Env,username:string):Promise<{id:number;client_code:string|null}|null>{
 return env.DB.prepare("SELECT id,client_code FROM customers WHERE username=? LIMIT 1").bind(username).first<{id:number;client_code:string|null}>();
}
async function acctSessionByRemoteIp(env:Env,routerId:number,remoteIp:string,at:string):Promise<{customer_id:number|null;pppoe_username:string;customer_code:string|null;session_id:string}|null>{
 const matches=await env.DB.prepare("SELECT customer_id,pppoe_username,customer_code,session_id FROM network_pppoe_sessions WHERE router_id=? AND remote_ip=? AND started_at<=? AND (ended_at IS NULL OR ended_at>=?) ORDER BY started_at DESC LIMIT 2").bind(routerId,remoteIp,at,at).all<any>();
 return matches.results?.length===1?matches.results[0]:null;
}
async function handleNetworkAccountingIngest(request:Request,env:Env,routerId:number):Promise<Response>{
 const headers={"Cache-Control":"no-store"};
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405,headers});
 const match=(request.headers.get("Authorization")||"").match(/^Bearer ([0-9a-f]{64})$/i);
 if(!match)return Response.json({success:false,error:"Unauthorized."},{status:401,headers});
 const credential=await env.DB.prepare("SELECT c.token_hash FROM network_ingest_credentials c JOIN network_ingest_routers r ON r.id=c.router_id WHERE c.router_id=? AND r.is_active=1").bind(routerId).first<{token_hash:string}>();
 if(!credential||!ingestSafeEqual(await ingestTokenHash(match[1]),credential.token_hash))return Response.json({success:false,error:"Unauthorized."},{status:401,headers});
 const rate=await env.DB.prepare("INSERT INTO network_accounting_ingest_rate_limits(router_id,window_started_at,request_count) VALUES(?,unixepoch(),1) ON CONFLICT(router_id) DO UPDATE SET request_count=CASE WHEN window_started_at<=unixepoch()-60 THEN 1 ELSE request_count+1 END,window_started_at=CASE WHEN window_started_at<=unixepoch()-60 THEN unixepoch() ELSE window_started_at END RETURNING request_count").bind(routerId).first<{request_count:number}>();
 if(Number(rate?.request_count||0)>1200)return Response.json({success:false,error:"Accounting rate limit exceeded."},{status:429,headers:{...headers,"Retry-After":"60"}});
 if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return Response.json({success:false,error:"Content-Type must be application/json."},{status:415,headers});
 const reader=request.body?.getReader();if(!reader)return Response.json({success:false,error:"Request body required."},{status:400,headers});
 const chunks:Uint8Array[]=[];let size=0;
 try{while(true){const p=await reader.read();if(p.done)break;size+=p.value.byteLength;if(size>8192){await reader.cancel();return Response.json({success:false,error:"Payload too large."},{status:413,headers});}chunks.push(p.value);}}
 catch{return Response.json({success:false,error:"Unable to read request body."},{status:400,headers});}
 const bytes=new Uint8Array(size);let offset=0;for(const p of chunks){bytes.set(p,offset);offset+=p.byteLength;}
 let body:any;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{return Response.json({success:false,error:"Invalid UTF-8 JSON."},{status:400,headers});}
 const eventId=acctText(body?.event_id,100),type=acctText(body?.event_type,40),now=new Date().toISOString(),timestamp=acctTime(body?.timestamp,now);
 const setting=await env.DB.prepare("SELECT accounting_enabled,session_enabled,usage_enabled,flow_enabled,nat_enabled,dns_enabled FROM btrc_accounting_router_settings WHERE router_id=?").bind(routerId).first<{accounting_enabled:number;session_enabled:number;usage_enabled:number;flow_enabled:number;nat_enabled:number;dns_enabled:number}>();
 if(Number(setting?.accounting_enabled||0)!==1)return Response.json({success:false,error:"BTRC accounting is disabled for this router."},{status:403,headers});
 const typeEnabled=type==="pppoe_session"?setting?.session_enabled:type==="pppoe_usage_sample"?setting?.usage_enabled:type==="flow_batch"?setting?.flow_enabled:type==="nat_mapping_batch"?setting?.nat_enabled:type==="dns_activity_batch"?setting?.dns_enabled:0;
 if(Number(typeEnabled||0)!==1)return Response.json({success:false,error:"This accounting event type is disabled for this router."},{status:403,headers});
 const timeMs=timestamp?Date.parse(timestamp):NaN;
 if(!/^[A-Za-z0-9._:-]{8,100}$/.test(eventId)||!["pppoe_session","pppoe_usage_sample","flow_batch","nat_mapping_batch","dns_activity_batch"].includes(type)||!Number.isFinite(timeMs)||timeMs>Date.now()+300000||timeMs<Date.now()-30*86400000)return Response.json({success:false,error:"Invalid event ID, type or timestamp."},{status:400,headers});
 // Opt-in receipt protocol for the existing DNSB forwarder only. Legacy
 // router scripts keep their original response and schema compatibility.
 const receiptVersion=request.headers.get("X-Jupiter-Accounting-Receipt");
 const exact=receiptVersion==="sha256-v1";
 if(receiptVersion!==null&&!exact)return Response.json({success:false,error:"Unsupported receipt protocol."},{status:400,headers});
 if(exact&&(!["flow_batch","nat_mapping_batch"].includes(type)||body?.event_id!==eventId||!/^cloudlog:[a-f0-9]{64}$/.test(eventId)))
  return Response.json({success:false,error:"Invalid exact log receipt request."},{status:400,headers});
 const digest=exact?ingestHex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))):null;
 type ExactEvent={event_type:string;processing_status:string;record_count:number;payload_sha256:string|null};
 const readExact=()=>env.DB.prepare("SELECT event_type,processing_status,record_count,payload_sha256 FROM network_accounting_events WHERE router_id=? AND event_id=?").bind(routerId,eventId).first<ExactEvent>();
 const exactReply=(prior:ExactEvent)=>prior.event_type===type&&prior.processing_status==="processed"&&prior.payload_sha256===digest&&digest!==null
  ?Response.json({success:true,duplicate:true,accepted:0,router_id:routerId,event_id:eventId,event_type:type,record_count:prior.record_count,payload_sha256:digest},{headers})
  :Response.json({success:false,error:"Exact receipt unavailable or event ID conflict."},{status:409,headers});
 if(exact){
  try{const prior=await readExact();if(prior)return exactReply(prior);}
  catch{return Response.json({success:false,error:"Exact receipt schema unavailable."},{status:503,headers});}
 }
 const priorEvent=exact?null:await env.DB.prepare("SELECT event_type,processing_status,lease_until FROM network_accounting_events WHERE router_id=? AND event_id=?").bind(routerId,eventId).first<{event_type:string;processing_status:string;lease_until:number|null}>();
 if(priorEvent){if(priorEvent.event_type!==type)return Response.json({success:false,error:"Event ID conflicts with an existing event."},{status:409,headers});if(priorEvent.processing_status==="processed")return Response.json({success:true,duplicate:true,accepted:0},{headers});if(priorEvent.processing_status==="processing"&&Number(priorEvent.lease_until||0)>=Math.floor(Date.now()/1000))return Response.json({success:false,error:"Event is being processed; retry later."},{status:409,headers});}
 const records=type==="pppoe_session"?(Array.isArray(body?.records)?body.records:[body]):body?.records;
 const maxRecords=type==="pppoe_session"?40:type==="pppoe_usage_sample"?40:50;
 if(!Array.isArray(records)||records.length<1||records.length>maxRecords)return Response.json({success:false,error:"Provide a bounded batch (1 session, up to 40 usage samples, or up to 50 flow/NAT records). "},{status:400,headers});
 const statements:D1PreparedStatement[]=[];
 const usageSessionsInBatch=new Set<string>();
 const exactFields=type==="flow_batch"
  ?new Set(["source_ip","source_port","destination_ip","destination_port","protocol","bytes","packets","first_seen_at","last_seen_at","translated_source_ip","translated_source_port","flow_direction"])
  :new Set(["private_ip","private_port","public_ip","public_port","destination_ip","destination_port","protocol","mapping_started_at","mapping_ended_at"]);
 for(const r of records){
  // Exact DNSB requests never accept a caller-supplied customer/session
  // identity; resolve only by the existing router-scoped historical lookup.
  if(exact&&(!r||typeof r!=="object"||Array.isArray(r)||Object.keys(r).some(k=>!exactFields.has(k))))
   return Response.json({success:false,error:"Unexpected exact log record fields."},{status:400,headers});
  const username=acctText(r?.pppoe_username),sessionId=acctText(r?.session_id);
  if(type==="pppoe_usage_sample"){const key=routerId+":"+sessionId;if(usageSessionsInBatch.has(key))return Response.json({success:false,error:"Only one usage sample per PPPoE session is allowed in each batch."},{status:400,headers});usageSessionsInBatch.add(key);}
  if((type==="pppoe_session"||type==="pppoe_usage_sample")&&(!username||!sessionId))return Response.json({success:false,error:"PPPoE Username and session ID are required for session accounting."},{status:400,headers});
  const customer=username?await acctCustomer(env,username):null;
  if(type==="pppoe_session"){
   const status=acctText(r?.status,16).toLowerCase(),started=acctTime(r?.started_at,timestamp!),ended=r?.ended_at==null?null:acctTime(r.ended_at,timestamp!);
   const upload=acctInt(r?.upload_bytes),download=acctInt(r?.download_bytes),duration=acctInt(r?.duration_seconds);
   const local=acctIp(r?.local_ip),remote=acctIp(r?.remote_ip),nas=acctIp(r?.nas_ip);
   if(!["active","closed","unknown"].includes(status)||!started||!ended&&r?.ended_at!=null||upload===null||download===null||duration===null||(r?.local_ip&&!local)||(r?.remote_ip&&!remote)||(r?.nas_ip&&!nas))return Response.json({success:false,error:"Invalid PPPoE session fields."},{status:400,headers});
   statements.push(env.DB.prepare("INSERT INTO network_pppoe_sessions(router_id,customer_id,pppoe_username,customer_code,session_id,caller_id,service_name,local_ip,remote_ip,nas_ip,started_at,ended_at,last_seen_at,duration_seconds,upload_bytes,download_bytes,terminate_cause,status,source_event_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(router_id,session_id) DO UPDATE SET customer_id=COALESCE(excluded.customer_id,network_pppoe_sessions.customer_id),customer_code=COALESCE(excluded.customer_code,network_pppoe_sessions.customer_code),caller_id=COALESCE(excluded.caller_id,network_pppoe_sessions.caller_id),service_name=COALESCE(excluded.service_name,network_pppoe_sessions.service_name),local_ip=COALESCE(excluded.local_ip,network_pppoe_sessions.local_ip),remote_ip=COALESCE(excluded.remote_ip,network_pppoe_sessions.remote_ip),nas_ip=COALESCE(excluded.nas_ip,network_pppoe_sessions.nas_ip),ended_at=COALESCE(excluded.ended_at,network_pppoe_sessions.ended_at),last_seen_at=excluded.last_seen_at,duration_seconds=MAX(network_pppoe_sessions.duration_seconds,excluded.duration_seconds),upload_bytes=MAX(network_pppoe_sessions.upload_bytes,excluded.upload_bytes),download_bytes=MAX(network_pppoe_sessions.download_bytes,excluded.download_bytes),terminate_cause=COALESCE(excluded.terminate_cause,network_pppoe_sessions.terminate_cause),status=excluded.status,source_event_id=excluded.source_event_id,updated_at=datetime('now')")
    .bind(routerId,customer?.id??null,username,customer?.client_code??null,sessionId,acctText(r?.caller_id,64)||null,acctText(r?.service_name,64)||null,local,remote,nas,started,ended,timestamp,duration,upload,download,acctText(r?.terminate_cause)||null,status,eventId));
  }else if(type==="pppoe_usage_sample"){
   const upload=acctInt(r?.upload_bytes_total),download=acctInt(r?.download_bytes_total),sampled=acctTime(r?.sampled_at,timestamp!),remote=acctIp(r?.remote_ip);
   if(upload===null||download===null||!sampled||(r?.remote_ip&&!remote))return Response.json({success:false,error:"Invalid PPPoE usage sample."},{status:400,headers});
   const prev=await env.DB.prepare("SELECT upload_bytes_total,download_bytes_total,sampled_at FROM network_pppoe_usage_samples WHERE router_id=? AND session_id=? ORDER BY sampled_at DESC,id DESC LIMIT 1").bind(routerId,sessionId).first<{upload_bytes_total:number;download_bytes_total:number;sampled_at:string}>();
   if(prev&&Date.parse(sampled)<=Date.parse(prev.sampled_at))return Response.json({success:false,error:"Out-of-order usage sample rejected to protect cumulative usage totals."},{status:409,headers});
   const upDelta=prev&&upload>=Number(prev.upload_bytes_total)?upload-Number(prev.upload_bytes_total):upload;
   const downDelta=prev&&download>=Number(prev.download_bytes_total)?download-Number(prev.download_bytes_total):download;
   statements.push(env.DB.prepare("INSERT OR IGNORE INTO network_pppoe_usage_samples(router_id,customer_id,pppoe_username,customer_code,session_id,remote_ip,upload_bytes_total,download_bytes_total,upload_bytes_delta,download_bytes_delta,sampled_at,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,customer?.id??null,username,customer?.client_code??null,sessionId,remote,upload,download,upDelta,downDelta,sampled,eventId));
   statements.push(env.DB.prepare("UPDATE network_pppoe_sessions SET upload_bytes=MAX(upload_bytes,?),download_bytes=MAX(download_bytes,?),remote_ip=COALESCE(?,remote_ip),last_seen_at=?,updated_at=datetime('now') WHERE router_id=? AND session_id=?").bind(upload,download,remote,sampled,routerId,sessionId));
  }else if(type==="flow_batch"){
   const src=acctIp(r?.source_ip),dst=acctIp(r?.destination_ip),sp=acctPort(r?.source_port),dp=acctPort(r?.destination_port),proto=acctText(r?.protocol,16).toLowerCase(),octets=acctInt(r?.bytes),packets=acctInt(r?.packets),first=acctTime(r?.first_seen_at,timestamp!),last=acctTime(r?.last_seen_at,timestamp!),translated=acctIp(r?.translated_source_ip),translatedPort=acctPort(r?.translated_source_port);
   if(!src||!dst||!["tcp","udp","icmp","icmpv6","gre","esp","other"].includes(proto)||octets===null||packets===null||!first||!last||(r?.source_port!=null&&sp===null)||(r?.destination_port!=null&&dp===null)||(r?.translated_source_ip&&!translated)||(r?.translated_source_port!=null&&translatedPort===null))return Response.json({success:false,error:"Invalid flow record."},{status:400,headers});
   const ipMatch=customer?null:await acctSessionByRemoteIp(env,routerId,src,first),linkedCustomer=customer|| (ipMatch?.customer_id?{id:ipMatch.customer_id,client_code:ipMatch.customer_code}:null);
   statements.push(env.DB.prepare("INSERT INTO network_flow_records(router_id,customer_id,pppoe_username,customer_code,session_id,source_ip,source_port,destination_ip,destination_port,protocol,bytes,packets,first_seen_at,last_seen_at,translated_source_ip,translated_source_port,flow_direction,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,linkedCustomer?.id??null,username||ipMatch?.pppoe_username||null,linkedCustomer?.client_code??null,sessionId||ipMatch?.session_id||null,src,sp,dst,dp,proto,octets,packets,first,last,translated,translatedPort,["inbound","outbound","unknown"].includes(acctText(r?.flow_direction,16))?acctText(r.flow_direction,16):"unknown",eventId));
  }else if(type==="dns_activity_batch"){
   const clientIp=acctIp(r?.client_ip),resolverIp=acctIp(r?.resolver_ip),domain=acctText(r?.queried_domain,253).toLowerCase(),queryType=acctText(r?.query_type,16).toUpperCase()||"A",responseCode=acctText(r?.response_code,16).toUpperCase()||null,transport=acctText(r?.transport,8).toLowerCase()||"udp",queried=acctTime(r?.queried_at,timestamp!);
   const responseIps=Array.isArray(r?.response_ips)?r.response_ips.map((v:unknown)=>acctIp(v)).filter(Boolean).slice(0,16):[];
   if(!clientIp||!domain||! /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(domain)||!queried||!["A","AAAA","CNAME","HTTPS","SVCB","PTR","MX","TXT","NS","OTHER"].includes(queryType)||!["udp","tcp","https","tls","other"].includes(transport)||(r?.resolver_ip&&!resolverIp)||(r?.response_ips!=null&&!Array.isArray(r.response_ips))||(Array.isArray(r?.response_ips)&&r.response_ips.some((v:unknown)=>!acctIp(v))))return Response.json({success:false,error:"Invalid DNS activity metadata."},{status:400,headers});
   const ipMatch=username?null:await acctSessionByRemoteIp(env,routerId,clientIp,queried),linkedCustomer=customer||(ipMatch?.customer_id?{id:ipMatch.customer_id,client_code:ipMatch.customer_code}:null);
   statements.push(env.DB.prepare("INSERT INTO network_dns_activity_records(router_id,customer_id,pppoe_username,customer_code,session_id,client_ip,resolver_ip,queried_domain,query_type,response_code,response_ips,transport,queried_at,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,linkedCustomer?.id??null,username||ipMatch?.pppoe_username||null,linkedCustomer?.client_code??null,sessionId||ipMatch?.session_id||null,clientIp,resolverIp,domain,queryType,responseCode,responseIps.length?JSON.stringify(responseIps):null,transport,queried,eventId));
  }else{
   const priv=acctIp(r?.private_ip),pub=acctIp(r?.public_ip),privPort=acctPort(r?.private_port),pubPort=acctPort(r?.public_port),proto=acctText(r?.protocol,16).toLowerCase(),dst=acctIp(r?.destination_ip),dstPort=acctPort(r?.destination_port),started=acctTime(r?.mapping_started_at,timestamp!),ended=r?.mapping_ended_at==null?null:acctTime(r.mapping_ended_at,timestamp!);
   if(!priv||!pub||privPort===null||pubPort===null||!["tcp","udp","icmp","icmpv6","other"].includes(proto)||(r?.destination_ip&&!dst)||(r?.destination_port!=null&&dstPort===null)||!started||(r?.mapping_ended_at!=null&&!ended))return Response.json({success:false,error:"Invalid NAT mapping record."},{status:400,headers});
   const ipMatch=customer?null:await acctSessionByRemoteIp(env,routerId,priv,started),linkedCustomer=customer|| (ipMatch?.customer_id?{id:ipMatch.customer_id,client_code:ipMatch.customer_code}:null);
   statements.push(env.DB.prepare("INSERT INTO network_nat_mappings(router_id,customer_id,pppoe_username,customer_code,session_id,private_ip,private_port,public_ip,public_port,destination_ip,destination_port,protocol,mapping_started_at,mapping_ended_at,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,linkedCustomer?.id??null,username||ipMatch?.pppoe_username||null,linkedCustomer?.client_code??null,sessionId||ipMatch?.session_id||null,priv,privPort,pub,pubPort,dst,dstPort,proto,started,ended,eventId));
  }
 }
 if(exact){
  // Atomically store the receipt and all records. A unique-event conflict,
  // revoked credential or disabled type aborts the whole transaction. Do
  // not use the legacy reclaimable lease for this opt-in log protocol.
  const claimExact=env.DB.prepare("INSERT INTO network_accounting_events(router_id,event_id,event_type,source_timestamp,record_count,processing_status,lease_until,payload_sha256) VALUES((SELECT r.id FROM network_ingest_routers r JOIN network_ingest_credentials c ON c.router_id=r.id JOIN btrc_accounting_router_settings s ON s.router_id=r.id WHERE r.id=? AND r.is_active=1 AND c.token_hash=? AND s.accounting_enabled=1 AND CASE WHEN ?='flow_batch' THEN s.flow_enabled ELSE s.nat_enabled END=1),?,?,?,?,'processed',NULL,?)").bind(routerId,credential.token_hash,type,eventId,type,timestamp,records.length,digest);
  try{
   await env.DB.batch([claimExact,...statements,
    env.DB.prepare("UPDATE network_ingest_credentials SET last_seen_at=datetime('now'),updated_at=datetime('now') WHERE router_id=?").bind(routerId),
    env.DB.prepare("UPDATE network_ingest_routers SET last_seen_at=datetime('now') WHERE id=?").bind(routerId)]);
  }catch{
   // A lost response after commit or concurrent identical delivery may
   // have committed. Only a persisted matching digest can prove that.
   try{const prior=await readExact();if(prior)return exactReply(prior);}catch{/* fail closed */}
   return Response.json({success:false,error:"Exact receipt not committed; retry later."},{status:503,headers});
  }
  return Response.json({success:true,duplicate:false,accepted:records.length,router_id:routerId,event_id:eventId,event_type:type,record_count:records.length,payload_sha256:digest},{headers});
 }
 await env.DB.prepare("INSERT OR IGNORE INTO network_accounting_events(router_id,event_id,event_type,source_timestamp,record_count) VALUES(?,?,?,?,?)").bind(routerId,eventId,type,timestamp,records.length).run();
 const claim=await env.DB.prepare("UPDATE network_accounting_events SET processing_status='processing',lease_until=unixepoch()+120 WHERE router_id=? AND event_id=? AND event_type=? AND (processing_status='pending' OR (processing_status='processing' AND lease_until<unixepoch())) RETURNING id").bind(routerId,eventId,type).first<{id:number}>();
 if(!claim){
  const existing=await env.DB.prepare("SELECT event_type,processing_status FROM network_accounting_events WHERE router_id=? AND event_id=?").bind(routerId,eventId).first<{event_type:string;processing_status:string}>();
  if(!existing||existing.event_type!==type)return Response.json({success:false,error:"Event ID conflicts with an existing event."},{status:409,headers});
  if(existing.processing_status==="processed")return Response.json({success:true,duplicate:true,accepted:0},{headers});
  return Response.json({success:false,error:"Event is being processed; retry later."},{status:409,headers});
 }
 statements.push(env.DB.prepare("UPDATE network_accounting_events SET processing_status='processed',lease_until=NULL WHERE id=? AND processing_status='processing'").bind(claim.id));
 await env.DB.batch(statements);
 await env.DB.prepare("UPDATE network_ingest_credentials SET last_seen_at=datetime('now'),updated_at=datetime('now') WHERE router_id=?").bind(routerId).run();
 await env.DB.prepare("UPDATE network_ingest_routers SET last_seen_at=datetime('now') WHERE id=?").bind(routerId).run();
 return Response.json({success:true,accepted:records.length,event_type:type},{headers});
}

// Local Hotspot uses the same certificate-validated RouterOS API-SSL framing
// as existing ERP features. There is no fallback to public plain TCP.
function nativeHotspotTransport(env:Env):NativeHotspotTransport{
 return async (routerId,work)=>{
  const router=await env.DB.prepare("SELECT host,port,username,password_ciphertext,timeout_seconds FROM erp_mikrotik_routers WHERE id=? AND is_active=1 AND connection_mode='api_ssl'")
    .bind(routerId).first<{host:string;port:number;username:string;password_ciphertext:string;timeout_seconds:number}>();
  if(!router||!routerHostIsPublic(router.host)||!Number.isInteger(router.port)||router.port<1||router.port>65535)
    throw new Error("Hotspot API-SSL transport unavailable");
  const password=await decryptRouterPassword(router.password_ciphertext,(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY);
  const socket=connect({hostname:router.host,port:router.port},{secureTransport:"on",allowHalfOpen:false});
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const task=async()=>{
    const reader=new RouterSentenceReader(socket.readable.getReader()),writer=socket.writable.getWriter();
    await routerCommand(writer,reader,["/login","=name="+router.username,"=password="+password]);
    return work(words=>{
      if(!nativeHotspotCommandPaths.includes(words[0]))return Promise.reject(new Error("Unsupported Hotspot router command"));
      return routerCommand(writer,reader,words);
    });
   };
   return await Promise.race([task(),new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(new Error("Hotspot API-SSL operation unconfirmed")),Math.max(5,Math.min(30,Number(router.timeout_seconds)||10))*1000);
   })]);
  }finally{if(timer)clearTimeout(timer);try{await socket.close();}catch{}}
 };
}

// Reuse the existing RouterOS API-SSL framing; this adapter accepts
// only the fixed operations needed for a verified POP pool.
async function withNativePopPoolRouter<T>(env:Env,session:StaffSession,routerId:number,run:(command:(words:string[])=>Promise<Record<string,string>[]>)=>Promise<T>):Promise<T>{
 const router=await env.DB.prepare("SELECT host,port,username,password_ciphertext,timeout_seconds,connection_mode,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
  .bind(routerId).first<{host:string;port:number;username:string;password_ciphertext:string;timeout_seconds:number;connection_mode:string|null;branch_id:number|null;pop_id:number|null}>();
 if(!router||router.connection_mode!=="api_ssl"||!routerHostIsPublic(router.host)||!Number.isInteger(router.port)||router.port<1||router.port>65535
    ||!await networkBranchPopAllowed(env.DB,session,router.branch_id,router.pop_id))throw new Error("Stored API-SSL router is unavailable for this POP.");
 const password=await decryptRouterPassword(router.password_ciphertext,(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY);
 const socket=connect({hostname:router.host,port:router.port},{secureTransport:"on",allowHalfOpen:false});
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const task=async()=>{
   const reader=new RouterSentenceReader(socket.readable.getReader()),writer=socket.writable.getWriter();
   await routerCommand(writer,reader,["/login","=name="+router.username,"=password="+password]);
   const paths=new Set(["/queue/simple/print","/queue/simple/add","/queue/simple/set","/queue/type/print","/ip/firewall/filter/print"]);
   return run(words=>{
    if(!paths.has(words[0]))return Promise.reject(new Error("Unsupported operation in the POP queue adapter."));
    return routerCommand(writer,reader,words);
   });
  };
  return await Promise.race([task(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("POP queue operation timed out; verify read-back before retrying.")),Math.max(5,Math.min(30,Number(router.timeout_seconds)||10))*1000);})]);
 }finally{if(timer)clearTimeout(timer);try{await socket.close();}catch{}}
}
async function fetchRouterPppProfiles(env:Env,routerId:number):Promise<Record<string,string>[]>{
 const secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY;
 const router=await env.DB.prepare("SELECT host,port,username,password_ciphertext,timeout_seconds FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<any>();
 if(!router)throw new Error("MikroTik router is unavailable or inactive.");
 const password=await decryptRouterPassword(String(router.password_ciphertext),secret);
 const socket=connect({hostname:String(router.host),port:Number(router.port)},{secureTransport:"on",allowHalfOpen:false});
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const task=async()=>{
   const reader=new RouterSentenceReader(socket.readable.getReader());
   const writer=socket.writable.getWriter();
   await routerCommand(writer,reader,["/login","=name="+String(router.username),"=password="+password]);
   return await routerCommand(writer,reader,["/ppp/profile/print"]);
  };
  return await Promise.race([task(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("MikroTik profile sync timed out.")),Math.max(5,Math.min(30,Number(router.timeout_seconds)||10))*1000);})]);
 }finally{if(timer)clearTimeout(timer);try{socket.close();}catch{}}
}
async function fetchRouterActivePppSessions(env:Env,routerId:number):Promise<Record<string,string>[]>{
 const secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY;
 const router=await env.DB.prepare("SELECT host,port,username,password_ciphertext,timeout_seconds FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<any>();
 if(!router)throw new Error("MikroTik router is unavailable or inactive.");
 const password=await decryptRouterPassword(String(router.password_ciphertext),secret);
 const socket=connect({hostname:String(router.host),port:Number(router.port)},{secureTransport:"on",allowHalfOpen:false});
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const task=async()=>{
   const reader=new RouterSentenceReader(socket.readable.getReader()),writer=socket.writable.getWriter();
   await routerCommand(writer,reader,["/login","=name="+String(router.username),"=password="+password]);
   return await routerCommand(writer,reader,["/ppp/active/print","=.proplist=name,session-id"]);
  };
  return await Promise.race([task(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("MikroTik live session query timed out.")),Math.max(5,Math.min(15,Number(router.timeout_seconds)||10))*1000);})]);
 }finally{if(timer)clearTimeout(timer);try{socket.close();}catch{}}
}
async function handleMikrotikPppProfiles(request:Request,env:Env,session:StaffSession):Promise<Response>{
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
 const form=await request.formData();
 const routerId=Number(form.get("router_id")||0);
 if(!Number.isSafeInteger(routerId)||routerId<1)return Response.json({success:false,error:"Valid router is required."},{status:400});
 const router=await env.DB.prepare("SELECT branch_id,pop_id,connection_mode FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<any>();
 if(!router)return Response.json({success:false,error:"Active MikroTik router not found."},{status:404});
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.view"))return Response.json({success:false,error:"MikroTik view permission required."},{status:403});
 if(!await networkBranchPopAllowed(env.DB,session,router.branch_id==null?null:Number(router.branch_id),router.pop_id==null?null:Number(router.pop_id)))return Response.json({success:false,error:"Router is outside your assigned Branch/POP scope."},{status:403});
 try{
  if(String(router.connection_mode||"")==="router_agent"){
   const agent=await env.DB.prepare("SELECT is_active,last_seen_at,profiles_synced_at FROM mikrotik_router_agent_tokens WHERE router_id=?").bind(routerId).first<any>();
   const parseUtc=(value:unknown)=>{const text=String(value||"").trim();return text?Date.parse(text.replace(" ","T")+"Z"):NaN;};
   const lastSeen=parseUtc(agent?.last_seen_at),profilesSyncedAt=parseUtc(agent?.profiles_synced_at),now=Date.now();
   if(!agent||Number(agent.is_active)!==1||!Number.isFinite(lastSeen)||now-lastSeen>120000){
    return Response.json({success:false,error:"This router uses the outbound Router Agent, but the Agent is offline. Bring the Agent online, then sync again. Router credentials were not changed."},{status:409,headers:{"Cache-Control":"no-store"}});
   }
   if(!Number.isFinite(profilesSyncedAt)||now-profilesSyncedAt>10*60*1000){
    return Response.json({success:false,error:"The Router Agent is online, but its PPPoE profile list has not refreshed recently. Wait for its next poll, then try again. Existing saved profiles were preserved."},{status:409,headers:{"Cache-Control":"no-store"}});
   }
   const saved=await env.DB.prepare("SELECT profile_name,rate_limit,local_address,remote_address,last_synced_at FROM mikrotik_ppp_profiles WHERE router_id=? ORDER BY profile_name LIMIT 500").bind(routerId).all<any>();
   const profiles=(saved.results||[]).filter((row:any)=>String(row.profile_name||"").trim()).map((row:any)=>({name:String(row.profile_name).trim(),rate_limit:String(row.rate_limit||""),local_address:String(row.local_address||""),remote_address:String(row.remote_address||"")}));
   if(!profiles.length)return Response.json({success:false,error:"No PPPoE profiles have arrived from this Router Agent yet. Keep the Agent online and try again after its next poll. No router or package data was changed."},{status:409,headers:{"Cache-Control":"no-store"}});
   return Response.json({success:true,count:profiles.length,profiles:profiles.map((profile:any)=>({name:profile.name,rate_limit:profile.rate_limit})),source:"router_agent",last_synced_at:agent.profiles_synced_at},{headers:{"Cache-Control":"no-store"}});
  }
  const rows=await fetchRouterPppProfiles(env,routerId);
  const profiles=rows.filter(r=>String(r.name||"").trim()).map(r=>({name:String(r.name).trim(),rate_limit:String(r["rate-limit"]||""),local_address:String(r["local-address"]||""),remote_address:String(r["remote-address"]||"")}));
  await env.DB.prepare("DELETE FROM mikrotik_ppp_profiles WHERE router_id=?").bind(routerId).run();
  for(const p of profiles)await env.DB.prepare("INSERT INTO mikrotik_ppp_profiles(router_id,profile_name,rate_limit,local_address,remote_address,last_synced_at) VALUES(?,?,?,?,?,datetime('now'))").bind(routerId,p.name,p.rate_limit||null,p.local_address||null,p.remote_address||null).run();
  return Response.json({success:true,count:profiles.length,profiles:profiles.map(p=>({name:p.name,rate_limit:p.rate_limit})),source:"api_ssl"},{headers:{"Cache-Control":"no-store"}});
 }catch(e){
  return Response.json({success:false,error:e instanceof Error?e.message:"Profile sync failed."},{status:502});
 }
}

async function networkBranchPopAllowed(db:D1Database,session:{staffId:number;role:string},branchId:number|null,popId:number|null):Promise<boolean>{
 if(session.role==="admin"||session.role==="super_admin")return true;
 if(!branchId)return false;
 const row=await db.prepare("SELECT 1 AS ok FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(session.staffId,branchId,popId).first();
 return Boolean(row);
}
function networkIsAdmin(session:{role:string}):boolean{return session.role==="admin"||session.role==="super_admin";}
async function handleMikrotikSelectedClientSync(request:Request,env:Env,session:StaffSession):Promise<Response>{
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required."},{status:415});
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"MikroTik management permission required."},{status:403});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON."},{status:400});}
 try{
 const all=body?.mode==="all";
 if(body?.mode!==undefined&&body.mode!=="selected"&&!all)return Response.json({success:false,error:"Invalid sync mode."},{status:400});
 const scope=networkIsAdmin(session)?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
 const scopeArgs=networkIsAdmin(session)?[]:[session.staffId];
 const mapping="COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0),(SELECT d.router_id FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' LIMIT 1))";
 const selectCustomers="SELECT c.id,c.username,CASE WHEN NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>"+mapping+") THEN "+mapping+" END AS mikrotik_router_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.archived_at IS NULL";
 let ids:number[]=[],customers:any[]=[],upperId=0,afterId=0,more=false;
 if(all){
  afterId=body.after_id??0;
  if(!Number.isSafeInteger(afterId)||afterId<0)return Response.json({success:false,error:"Invalid sync cursor."},{status:400});
  if(body.upper_id===undefined){
   if(afterId!==0)return Response.json({success:false,error:"Missing sync boundary."},{status:400});
   const upper=await env.DB.prepare("SELECT COALESCE(MAX(c.id),0) AS upper_id FROM customers c WHERE c.archived_at IS NULL"+scope).bind(...scopeArgs).first<{upper_id:number}>();
   upperId=Number(upper?.upper_id||0);
  }else upperId=body.upper_id;
  if(!Number.isSafeInteger(upperId)||upperId<afterId)return Response.json({success:false,error:"Invalid sync boundary."},{status:400});
  const page=await env.DB.prepare(selectCustomers+" AND c.id>? AND c.id<=?"+scope+" ORDER BY c.id LIMIT 51").bind(afterId,upperId,...scopeArgs).all<any>();
  const found=page.results||[];
  // Bound each request and its live-router fanout. A cursor walks ALL permitted
  // clients, independent of the visible table page, with no router writes.
  const routerIds=new Set<number>();
  for(const row of found.slice(0,50)){
   const id=Number(row.mikrotik_router_id||0);
   if(id>0&&!routerIds.has(id)&&routerIds.size>=4)break;
   if(id>0)routerIds.add(id);
   customers.push(row);
  }
  ids=customers.map(row=>Number(row.id));more=found.length>customers.length;
  if(!ids.length)return Response.json({success:true,processed:0,synced:0,online:0,offline:0,unmapped:0,failed_customers:0,failed_routers:0,next_after_id:afterId,upper_id:upperId,done:true},{headers:{"Cache-Control":"no-store"}});
 }else{
  if(!Array.isArray(body?.ids)||body.ids.length<1||body.ids.length>100)return Response.json({success:false,error:"Select between 1 and 100 customers."},{status:400});
  ids=body.ids.map(Number);
  if(new Set(ids).size!==ids.length||ids.some(id=>!Number.isSafeInteger(id)||id<=0))return Response.json({success:false,error:"Customer IDs must be unique positive integers."},{status:400});
  // Keep D1 parameter counts below its limit, including the staff scope bind.
  for(let offset=0;offset<ids.length;offset+=50){
   const part=ids.slice(offset,offset+50);
   const rows=await env.DB.prepare(selectCustomers+" AND c.id IN ("+part.map(()=>"?").join(",")+")"+scope).bind(...part,...scopeArgs).all<any>();
   customers.push(...(rows.results||[]));
  }
  if(customers.length!==ids.length)return Response.json({success:false,error:"One or more selected customers are unavailable."},{status:404});
 }
 const groups=new Map<number,any[]>();
 let unmapped=0;
 for(const customer of customers){
  const routerId=Number(customer.mikrotik_router_id||0),username=String(customer.username||"").trim();
  if(!Number.isSafeInteger(routerId)||routerId<=0||!username){unmapped++;continue;}
  const group=groups.get(routerId)||[];group.push({id:Number(customer.id),username});groups.set(routerId,group);
 }
 if(groups.size>8)return Response.json({success:false,error:"Selected customers map to more than 8 routers. Select customers from fewer routers and retry."},{status:400});
 const updates:Array<{id:number;status:"online"|"offline";sessionId:string|null}>=[];
 const agentVerified:Array<{id:number;status:"online"|"offline"}>=[];
 const errors:Array<{router:string;error:string}>=[];
 const routerGroups=[...groups.entries()];
 for(let offset=0;offset<routerGroups.length;offset+=4)await Promise.all(routerGroups.slice(offset,offset+4).map(async([routerId,clients])=>{
  const router=await env.DB.prepare("SELECT id,name,branch_id,pop_id,connection_mode FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<any>();
  const routerName=String(router?.name||("Router "+routerId));
  if(!router){errors.push({router:routerName,error:"Active MikroTik router not found."});return;}
  if(!await networkBranchPopAllowed(env.DB,session,router.branch_id==null?null:Number(router.branch_id),router.pop_id==null?null:Number(router.pop_id))){errors.push({router:routerName,error:"Router is outside your assigned Branch/POP scope."});return;}
  try{
   if(router.connection_mode==="router_agent"){
    // Outbound agents need no inbound API credentials. Re-read their latest
    // verified PPPoE observations, never advance timestamps for cached data
    // or infer offline from a missing/expired agent observation.
    const recentAgent=await env.DB.prepare("SELECT 1 ok FROM mikrotik_router_agent_tokens WHERE router_id=? AND is_active=1 AND julianday(last_seen_at) BETWEEN julianday('now','-5 minutes') AND julianday('now')").bind(routerId).first();
    if(!recentAgent){errors.push({router:routerName,error:"Router Agent has no recent heartbeat. Existing statuses were preserved."});return;}
    const verified=new Map<number,"online"|"offline">();
    for(let start=0;start<clients.length;start+=50){
     const part=clients.slice(start,start+50).map(client=>client.id);
     const states=await env.DB.prepare("SELECT c.id,cs.connection_status FROM customers c LEFT JOIN packages p ON p.id=c.package_id JOIN customer_connection_state cs ON cs.customer_id=c.id WHERE c.id IN ("+part.map(()=>"?").join(",")+") AND c.archived_at IS NULL AND COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=? AND lower(COALESCE(c.protocol_type,''))='pppoe' AND cs.status_source IN ('mikrotik','agent') AND cs.connection_status IN ('online','offline') AND julianday(cs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now') AND NOT EXISTS (SELECT 1 FROM customers other LEFT JOIN packages op ON op.id=other.package_id WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(trim(other.username))=lower(trim(c.username)) AND COALESCE(other.mikrotik_router_id,op.mikrotik_router_id)=?)").bind(...part,routerId,routerId).all<{id:number;connection_status:"online"|"offline"}>();
     for(const state of states.results||[])verified.set(Number(state.id),state.connection_status);
    }
    for(const [id,status] of verified)agentVerified.push({id,status});
    if(verified.size<clients.length)errors.push({router:routerName,error:"Some clients have no fresh verified Agent status. Existing statuses were preserved."});
    return;
   }
   const activeRows=await fetchRouterActivePppSessions(env,routerId);
   const active=new Map<string,string|null>();
   for(const row of activeRows){const name=String(row.name||"");if(name)active.set(name,row["session-id"]?String(row["session-id"]):null);}
   for(const client of clients){const sessionId=active.get(client.username);updates.push({id:client.id,status:active.has(client.username)?"online":"offline",sessionId:active.get(client.username)||null});}
  }catch(error){errors.push({router:routerName,error:(error instanceof Error?error.message:"Router query failed").slice(0,180)});}
 }));
 const verified=[...updates,...agentVerified];
 const online=verified.filter(row=>row.status==="online").length,offline=verified.length-online;
 const statements=updates.map(row=>env.DB.prepare(
  "INSERT INTO customer_connection_state(customer_id,connection_status,status_source,offline_since,last_online_at,last_checked_at,last_session_id,updated_at,online_since) " +
  "VALUES(?,?,'mikrotik',CASE WHEN ?='offline' THEN datetime('now') ELSE NULL END,CASE WHEN ?='online' THEN datetime('now') ELSE NULL END,datetime('now'),?,datetime('now'),CASE WHEN ?='online' THEN datetime('now') ELSE NULL END) " +
  "ON CONFLICT(customer_id) DO UPDATE SET connection_status=excluded.connection_status,status_source='mikrotik'," +
  "offline_since=CASE WHEN excluded.connection_status='online' THEN NULL WHEN customer_connection_state.connection_status='offline' AND customer_connection_state.offline_since IS NOT NULL THEN customer_connection_state.offline_since ELSE datetime('now') END," +
  "last_online_at=CASE WHEN excluded.connection_status='online' THEN datetime('now') ELSE customer_connection_state.last_online_at END," +
  "online_since=CASE WHEN excluded.connection_status='online' THEN CASE WHEN customer_connection_state.connection_status='online' THEN COALESCE(customer_connection_state.online_since,datetime('now')) ELSE datetime('now') END ELSE NULL END," +
  "last_checked_at=datetime('now'),last_session_id=excluded.last_session_id,updated_at=datetime('now')"
 ).bind(row.id,row.status,row.status,row.status,row.sessionId,row.status));
 const syncedIds=verified.map(row=>row.id);
 const failedCustomers=ids.length-verified.length-unmapped;
 // Legacy customer_bulk_audit has a restrictive CHECK on action. Reuse the
 // central, extensible audit table; do not alter or rewrite historical rows.
 statements.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,after_json) VALUES(?,'mikrotik.status.sync','network','customer_batch',?)").bind(session.staffId,JSON.stringify({mode:all?"all":"selected",target_ids:ids,verified_ids:syncedIds,processed:ids.length,synced:verified.length,live_updated:updates.length,agent_verified:agentVerified.length,online,offline,unmapped,failed_customers:failedCustomers,failed_routers:errors.length})));
 // At most 100 selected status writes plus one audit. Keep each chunk under
 // the D1 statement limit, including its own matching audit when necessary.
 // Selected batches are limited to 100; use one transactional D1 batch.
 await env.DB.batch(statements);
 const result={success:true,message:verified.length+" client status(es) verified.",processed:ids.length,synced:verified.length,live_updated:updates.length,agent_verified:agentVerified.length,online,offline,unmapped,failed_customers:failedCustomers,failed_routers:errors.length,errors,...(all?{next_after_id:ids[ids.length-1],upper_id:upperId,done:!more}:{})};
 if(!all&&!verified.length&&errors.length)return Response.json({...result,success:false,error:"No recent PPPoE status could be verified. Check Router Agent or API-SSL connectivity."},{status:502,headers:{"Cache-Control":"no-store"}});
 return Response.json(result,{headers:{"Cache-Control":"no-store"}});
 }catch(error){
  console.error("MikroTik client status sync failed",{message:error instanceof Error?error.message:String(error)});
  return Response.json({success:false,error:"Client status sync could not be saved or read. Existing data was preserved. Retry or check Worker logs.",code:"CLIENT_STATUS_SYNC_ERROR"},{status:500,headers:{"Cache-Control":"no-store"}});
 }
}
async function handleMikrotikInterfaceStatus(request:Request,env:Env,session:{staffId:number;role:string}):Promise<Response>{
 if(request.method!=="GET")return Response.json({success:false,error:"Method not allowed."},{status:405,headers:{"Cache-Control":"no-store"}});
 const url=new URL(request.url),routerId=Number(url.searchParams.get("router_id")||0);
 if(!Number.isSafeInteger(routerId)||routerId<1)return Response.json({success:false,error:"Select a valid MikroTik router."},{status:400});
 const router=await env.DB.prepare("SELECT id,name,host,port,username,password_ciphertext,timeout_seconds,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<any>();
 if(!router)return Response.json({success:false,error:"Active MikroTik router not found."},{status:404});
 if(!await networkBranchPopAllowed(env.DB,session,router.branch_id==null?null:Number(router.branch_id),router.pop_id==null?null:Number(router.pop_id)))return Response.json({success:false,error:"Router is outside your assigned Branch/POP scope."},{status:403});
 const policy=await routerCollection(env.DB,"inventory",routerId);
 if(!policy.monitoring)return Response.json({success:true,paused:true,interfaces:[],polled_at:null},{headers:{"Cache-Control":"no-store"}});
 const secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY;
 let timer:ReturnType<typeof setTimeout>|undefined;
 const socket=connect({hostname:String(router.host),port:Number(router.port)},{secureTransport:"on",allowHalfOpen:false});
 try{
  const work=async()=>{
   const reader=new RouterSentenceReader(socket.readable.getReader()),writer=socket.writable.getWriter();
   const password=await decryptRouterPassword(String(router.password_ciphertext),secret);
   await routerCommand(writer,reader,["/login","=name="+String(router.username),"=password="+password]);
   const rows=await routerCommand(writer,reader,["/interface/print"]);
   const interfaces=rows.slice(0,32);
   const result:any[]=[];
   for(const row of interfaces){
    const name=String(row.name||"").trim();if(!name)continue;
    const flags=String(row[".flags"]||"");
    const disabled=flags.includes("X")||String(row.disabled||"").toLowerCase()==="true";
    const running=!disabled&&(flags.includes("R")||String(row.running||"").toLowerCase()==="true");
    let rx=0,tx=0,rxPackets=0,txPackets=0,trafficAvailable=false,trafficError:string|null=null;
    if(running&&policy.graph){
     try{
      const samples=await routerCommand(writer,reader,["/interface/monitor-traffic","=interface="+name,"=once="]);
      const sample=samples[0]||{};
      rx=Number(sample["rx-bits-per-second"]||0);tx=Number(sample["tx-bits-per-second"]||0);
      rxPackets=Number(sample["rx-packets-per-second"]||0);txPackets=Number(sample["tx-packets-per-second"]||0);
      trafficAvailable=[rx,tx,rxPackets,txPackets].every(Number.isFinite);
     }catch{trafficError="Traffic sample unavailable";}
    }
    result.push({name,type:String(row.type||"unknown"),status:disabled?"disabled":running?"up":"down",disabled,running,mac_address:row["mac-address"]||null,mtu:row.mtu||null,rx_bps:trafficAvailable?rx:null,tx_bps:trafficAvailable?tx:null,rx_pps:trafficAvailable?rxPackets:null,tx_pps:trafficAvailable?txPackets:null,traffic_available:trafficAvailable,traffic_error:trafficError,last_link_up:row["last-link-up-time"]||null,last_link_down:row["last-link-down-time"]||null});
   }
   return result;
  };
  const interfaces=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Interface polling timed out.")),Math.max(10,Math.min(30,Number(router.timeout_seconds)||15))*1000);})]);
  return Response.json({success:true,router:{id:router.id,name:router.name},interfaces,polled_at:new Date().toISOString(),read_only:true},{headers:{"Cache-Control":"no-store"}});
 }catch(error){
  const message=error instanceof Error?error.message:"Interface polling failed.";
  return Response.json({success:false,error:/timed out/i.test(message)?"Router interface polling timed out.":/login|password|permission|not permitted/i.test(message)?"Router API login or read permission failed.":"Unable to read router interfaces through API-SSL."},{status:502,headers:{"Cache-Control":"no-store"}});
 }finally{if(timer)clearTimeout(timer);try{socket.close();}catch{}}
}

async function handleMikrotikRouters(request:Request,env:Env,session:StaffSession):Promise<Response>{
 const db=env.DB;
 if(request.method==="GET"){const isAdmin=networkIsAdmin(session);const rows=await db.prepare(
  "SELECT r.id,r.name,r.host,r.port,r.username,r.protocol_version,r.timeout_seconds,r.routeros_version,r.board_name,r.last_test_at,r.last_test_status,r.last_test_message,CASE WHEN r.port BETWEEN 1 AND 65535 AND length(trim(r.host))>0 AND lower(r.host) NOT LIKE '%.invalid' THEN 1 ELSE 0 END AS api_ssl_configured,r.is_active,r.branch_id,r.pop_id,b.name AS branch_name,p.name AS pop_name,r.connection_mode,rt.last_seen_at AS router_agent_last_seen_at,rt.agent_version AS router_agent_version,CASE WHEN rt.is_active=1 AND rt.last_seen_at>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS router_agent_online,ir.id AS telemetry_router_id,COALESCE(ic.last_seen_at,ir.last_seen_at) AS telemetry_last_seen_at,CASE WHEN COALESCE(ic.last_seen_at,ir.last_seen_at)>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS telemetry_online "+
  "FROM erp_mikrotik_routers r LEFT JOIN branches b ON b.id=r.branch_id LEFT JOIN pops p ON p.id=r.pop_id "+
  "LEFT JOIN mikrotik_router_agent_tokens rt ON rt.router_id=r.id LEFT JOIN network_ingest_routers ir ON ir.mikrotik_router_id=r.id AND ir.is_active=1 LEFT JOIN network_ingest_credentials ic ON ic.router_id=ir.id "+
  "WHERE (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))) ORDER BY r.name"
 ).bind(isAdmin?1:0,session.staffId).all();
  let hiddenIds=new Set<number>();
  try{
    const visibility=await db.prepare("SELECT router_id FROM erp_mikrotik_router_visibility WHERE is_hidden=1").all<{router_id:number}>();
    hiddenIds=new Set((visibility.results||[]).map(v=>Number(v.router_id)));
  }catch{ /* Read-only fallback before additive migration is applied; do not hide any router. */ }
  const data=await withRouterTelemetryMetadata(db,await withOracleRouterTestStatuses(db,(rows.results||[]).map((r:any)=>({...r,ui_hidden:hiddenIds.has(Number(r.id))?1:0})),isAdmin&&hasPermission(session,"network.mikrotik.manage")));
  const standaloneTelemetry=await listTelemetryRegistrations(db,session.role,true).catch(()=>null);
  return Response.json({success:true,data,standaloneTelemetry,telemetry_online_window_seconds:120},{headers:{"Cache-Control":"no-store"}});
 }
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
 const form=await request.formData(),op=String(form.get("op")||"");
 if(op==="delete")return Response.json({success:false,error:"Permanent Router Delete is disabled to preserve customer mappings and network history. Use Remove (Archive) instead."},{status:409});

 if(op==="hide-list"||op==="show-list"){
  if(!networkIsAdmin(session))return Response.json({success:false,error:"Only administrators can change router list visibility."},{status:403});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  const id=Number(form.get("id")),hide=op==="hide-list";
  if(!Number.isSafeInteger(id)||id<1)return Response.json({success:false,error:"Invalid Router ID."},{status:400});
  const router=await db.prepare("SELECT id,name,is_active,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?").bind(id).first<{id:number;name:string;is_active:number;branch_id:number|null;pop_id:number|null}>();
  if(!router)return Response.json({success:false,error:"Router not found."},{status:404});
  if(!await networkBranchPopAllowed(db,session,router.branch_id,router.pop_id))return Response.json({success:false,error:"Router outside your Branch/POP."},{status:403});
  if(router.is_active!==1)return Response.json({success:false,error:"Archived routers are already in the Archived tab; restore first."},{status:409});
  try{
   await db.prepare("INSERT INTO erp_mikrotik_router_visibility(router_id,is_hidden,updated_by_staff_id) VALUES(?,?,?) ON CONFLICT(router_id) DO UPDATE SET is_hidden=excluded.is_hidden,updated_at=datetime('now'),updated_by_staff_id=excluded.updated_by_staff_id").bind(id,hide?1:0,session.staffId).run();
  }catch{
   return Response.json({success:false,error:"Router visibility migration is not ready. No Router status or mapping was changed."},{status:503});
  }
  await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'network','mikrotik_router',?,?)")
   .bind(session.staffId,hide?"mikrotik.router.hidden_from_list":"mikrotik.router.shown_in_list",String(id),JSON.stringify({ui_hidden:hide?1:0,active_unchanged:true})).run();
  return Response.json({success:true,message:hide?"Router hidden from API-SSL list. It is still active for Customer/HTTPS/PPPoE.":"Router restored to visible API-SSL list.",router_id:id,ui_hidden:hide?1:0},{headers:{"Cache-Control":"no-store"}});
 }

 if(op==="edit-metadata"){
  if(!networkIsAdmin(session))return Response.json({success:false,error:"Only administrators may edit MikroTik router metadata."},{status:403});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  const id=Number(form.get("id")),name=String(form.get("name")||"").trim(),timeout=Number(form.get("timeoutSeconds")||10);
  if(!Number.isSafeInteger(id)||id<1||!name||name.length>80||!Number.isInteger(timeout)||timeout<5||timeout>30)
    return Response.json({success:false,error:"Valid Router ID, name (1-80 characters) and timeout (5-30 seconds) are required."},{status:400});
  const row=await db.prepare("SELECT id,name,timeout_seconds,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?").bind(id).first<{id:number;name:string;timeout_seconds:number;branch_id:number|null;pop_id:number|null}>();
  if(!row)return Response.json({success:false,error:"Router not found."},{status:404});
  if(!await networkBranchPopAllowed(db,session,row.branch_id,row.pop_id))return Response.json({success:false,error:"Router outside your Branch/POP."},{status:403});
  if(row.name===name&&row.timeout_seconds===timeout)return Response.json({success:true,unchanged:true,message:"Router information unchanged."},{headers:{"Cache-Control":"no-store"}});
  await db.prepare("UPDATE erp_mikrotik_routers SET name=?,timeout_seconds=?,updated_at=datetime('now') WHERE id=?").bind(name,timeout,id).run();
  await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'mikrotik.router.metadata_edited','network','mikrotik_router',?,?,?)")
   .bind(session.staffId,String(id),JSON.stringify({name:row.name,timeout_seconds:row.timeout_seconds}),JSON.stringify({name,timeout_seconds:timeout})).run();
  return Response.json({success:true,message:"Router name and timeout updated; connection, agent credentials and customer mappings unchanged."},{headers:{"Cache-Control":"no-store"}});
 }

 if(op==="edit-api-ssl"){
  const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
  if(!networkIsAdmin(session))return reply({success:false,error:"Only administrators may edit API-SSL connections."},403);
  if(!isSameOrigin(request))return reply({success:false,error:"Cross-origin request blocked."},403);
  const id=Number(form.get("id")),port=Number(form.get("port")),username=String(form.get("username")||"").trim(),newPassword=String(form.get("password")||"");
  if(!Number.isSafeInteger(id)||id<1||!Number.isInteger(port)||port<1||port>65535||!username||username.length>128||newPassword.length>256)
    return reply({success:false,error:"Valid Router ID, API port and username are required."},400);
  let host:string;try{host=validateRouterHost(String(form.get("host")||""));}catch{return reply({success:false,error:"Enter a valid public API-SSL address; private routers retain outbound mode."},400);}
  const row=await db.prepare("SELECT id,host,port,username,password_ciphertext,timeout_seconds,branch_id,pop_id,is_active FROM erp_mikrotik_routers WHERE id=?").bind(id).first<any>();
  if(!row||row.is_active!==1)return reply({success:false,error:"Active router not found."},404);
  if(!await networkBranchPopAllowed(db,session,row.branch_id,row.pop_id))return reply({success:false,error:"Router outside your Branch/POP."},403);
  const moved=row.host!==host||Number(row.port)!==port;
  if((moved||username!==row.username)&&!newPassword)return reply({success:false,error:"Supply the new endpoint's credentials explicitly; stored credentials are never sent to a changed host or username."},400);
  if(await db.prepare("SELECT id FROM erp_mikrotik_routers WHERE host=? AND port=? AND id<>? LIMIT 1").bind(host,port,id).first())
    return reply({success:false,error:"Endpoint belongs to another saved router."},409);
  const secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY;
  let verified:{version:string;boardName:string;serial?:string},ciphertext:string;
  try{
    // An endpoint change cannot be authorized by board model/version alone.
    // If the old endpoint cannot prove its hardware identity, keep it intact.
    if(moved){
      const oldPassword=await decryptRouterPassword(row.password_ciphertext,secret);
      const original=await testRouterApi(row.host,Number(row.port),row.username,oldPassword,row.timeout_seconds,true);
      verified=await testRouterApi(host,port,username,newPassword,row.timeout_seconds,true);
      if(!original.serial||original.serial!==verified.serial)return reply({success:false,error:"Router hardware identity did not match. Existing connection unchanged."},409);
    }else{
      const password=newPassword||await decryptRouterPassword(row.password_ciphertext,secret);
      verified=await testRouterApi(host,port,username,password,row.timeout_seconds);
    }
    ciphertext=newPassword?await encryptRouterPassword(newPassword,secret):row.password_ciphertext;
  }catch{
    return reply({success:false,error:"Read-only API-SSL verification failed. For a changed endpoint both hardware identities must match. Existing connection unchanged."},400);
  }
  try{
    const now=new Date().toISOString();
    // Compare-and-swap prevents a stale form/probe from replacing newer credentials.
    const writes=await db.batch([
      db.prepare("UPDATE erp_mikrotik_routers SET host=?,port=?,username=?,password_ciphertext=?,routeros_version=?,board_name=?,last_test_at=?,last_test_status='connected',last_test_message=?,updated_at=? WHERE id=? AND is_active=1 AND host=? AND port=? AND username=? AND password_ciphertext IS ? AND timeout_seconds=? AND branch_id IS ? AND pop_id IS ?")
        .bind(host,port,username,ciphertext,verified.version,verified.boardName,now,verified.version,now,id,row.host,row.port,row.username,row.password_ciphertext,row.timeout_seconds,row.branch_id,row.pop_id),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'mikrotik.router.api_ssl_edited','network','mikrotik_router',?,?,? WHERE changes()=1")
        .bind(session.staffId,String(id),JSON.stringify({host:row.host,port:row.port,username:row.username}),JSON.stringify({host,port,username,credential_updated:Boolean(newPassword),hardware_match:moved?true:null,read_only_test:true}))
    ]);
    if(Number(writes[0]?.meta?.changes)!==1)return reply({success:false,error:"Router settings changed during verification; refresh and retry."},409);
    return reply({success:true,message:"API-SSL tested and saved on the same Router ID. Agent tokens, scripts, scheduler, billing and customer mappings unchanged."});
  }catch{return reply({success:false,error:"Connection settings could not be saved; refresh and check for an endpoint conflict."},409);}
 }

 if(op==="archive"||op==="restore"){
  if(!networkIsAdmin(session))return Response.json({success:false,error:"Only administrators may archive or restore routers."},{status:403});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  const id=Number(form.get("id")),restore=op==="restore";
  if(!Number.isSafeInteger(id)||id<1)return Response.json({success:false,error:"Invalid Router ID."},{status:400});
  const target=await db.prepare("SELECT id,name,branch_id,pop_id,is_active FROM erp_mikrotik_routers WHERE id=?").bind(id).first<{id:number;name:string;branch_id:number|null;pop_id:number|null;is_active:number}>();
  if(!target)return Response.json({success:false,error:"Router not found."},{status:404});
  if(!await networkBranchPopAllowed(db,session,target.branch_id,target.pop_id))return Response.json({success:false,error:"Router outside your Branch/POP."},{status:403});
  if(Boolean(target.is_active)===restore)return Response.json({success:true,unchanged:true,message:restore?"Already active.":"Already archived."});
  if(!restore){
   const packageLink=await db.prepare("SELECT 1 FROM packages WHERE mikrotik_router_id=? LIMIT 1").bind(id).first();
   const deviceLink=await db.prepare("SELECT 1 FROM customer_network_devices WHERE router_id=? AND status!='retired' LIMIT 1").bind(id).first();
   const telemetryLink=await db.prepare("SELECT 1 FROM network_ingest_routers WHERE mikrotik_router_id=? LIMIT 1").bind(id).first();
   if(packageLink||deviceLink||telemetryLink)return Response.json({success:false,error:"Connected Router is protected: customer packages, network devices or HTTPS telemetry still reference it. No mappings were changed."},{status:409,headers:{"Cache-Control":"no-store"}});
  }
  const changed=await db.prepare("UPDATE erp_mikrotik_routers SET is_active=?,updated_at=datetime('now') WHERE id=? AND is_active=?").bind(restore?1:0,id,restore?0:1).run();
  if(Number(changed.meta?.changes)!==1)return Response.json({success:false,error:"Router state changed; refresh before retrying."},{status:409});
  await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'network','mikrotik_router',?,?)")
   .bind(session.staffId,restore?"mikrotik.router.restored":"mikrotik.router.archived",String(id),JSON.stringify({name:target.name,is_active:restore?1:0,permanent_delete:false})).run();
  return Response.json({success:true,message:restore?"Router restored.":"Unused API-SSL Router archived. Package mappings and history remain intact.",router_id:id,is_active:restore?1:0},{headers:{"Cache-Control":"no-store"}});
 }
 if(op!=="save-test")return Response.json({success:false,error:"Unsupported operation."},{status:400});
 const name=String(form.get("name")||"").trim().slice(0,80),newOnly=form.get("new_only")==="true",rawHost=String(form.get("host")||""),username=String(form.get("username")||"").trim().slice(0,128),password=String(form.get("password")||""),port=Number(form.get("port")||8729),timeout=Math.max(5,Math.min(30,Number(form.get("timeoutSeconds")||10)));
 let branchId=Number(form.get("branch_id")||0)||null,popId=Number(form.get("pop_id")||0)||null;
 if((!name&&!newOnly)||!username||!password||password.length>256||!Number.isInteger(port)||port<1||port>65535||!Number.isInteger(timeout))return Response.json({success:false,error:"Public address, username, password, valid port and timeout are required."},{status:400});
 if(branchId&&!await db.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branchId).first())return Response.json({success:false,error:"Select an active branch."},{status:400});
 if(popId&&!await db.prepare("SELECT id FROM pops WHERE id=? AND branch_id=?").bind(popId,branchId).first())return Response.json({success:false,error:"Selected POP must belong to the selected branch."},{status:400});
 if(!await networkBranchPopAllowed(db,session,branchId,popId))return Response.json({success:false,error:"Selected Branch/POP is outside your assigned scope."},{status:403});
 let host:string;try{host=validateRouterHost(rawHost);}catch(error){return Response.json({success:false,error:error instanceof Error?error.message:"Invalid router address."},{status:400});}
 const existingRouter=await db.prepare("SELECT branch_id,pop_id FROM erp_mikrotik_routers WHERE host=? AND port=?").bind(host,port).first<any>();if(existingRouter&&!await networkBranchPopAllowed(db,session,existingRouter.branch_id==null?null:Number(existingRouter.branch_id),existingRouter.pop_id==null?null:Number(existingRouter.pop_id)))return Response.json({success:false,error:"An existing router with this endpoint is outside your assigned Branch/POP scope."},{status:403});
 if(newOnly&&existingRouter)return Response.json({success:false,error:"This endpoint is already registered. Edit its existing server instead."},{status:409});
 try{const result=await testRouterApi(host,port,username,password,timeout,false,newOnly&&!name),secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY,ciphertext=await encryptRouterPassword(password,secret),now=new Date().toISOString();
 if(newOnly&&branchId===null&&popId===null){
   const detected=await detectRouterLocation(db,session,{host,port,username});
   if(detected){branchId=detected.branch_id;popId=detected.pop_id;}
 }
 const resolvedName=name||result.identity;
 if(!resolvedName)return Response.json({success:false,error:"Router identity was not returned. Enter a display name or verify identity read permission."},{status:400});
 const saveInventory=db.prepare("INSERT INTO erp_mikrotik_routers (name,host,port,username,password_ciphertext,protocol_version,timeout_seconds,routeros_version,board_name,last_test_at,last_test_status,last_test_message,updated_at,branch_id,pop_id) VALUES (?,?,?,?,?,'v3',?,?,?,?, 'connected', ?, ?,?,?)"+(newOnly?"":" ON CONFLICT(host,port) DO UPDATE SET name=excluded.name,username=excluded.username,password_ciphertext=excluded.password_ciphertext,protocol_version='v3',timeout_seconds=excluded.timeout_seconds,routeros_version=excluded.routeros_version,board_name=excluded.board_name,last_test_at=excluded.last_test_at,last_test_status='connected',last_test_message=excluded.last_test_message,updated_at=excluded.updated_at,branch_id=excluded.branch_id,pop_id=excluded.pop_id")).bind(resolvedName,host,port,username,ciphertext,timeout,result.version,result.boardName,now,result.version,now,branchId,popId);
 if(existingRouter)await saveInventory.run();
 else await db.batch([saveInventory,db.prepare("INSERT OR IGNORE INTO settings(key,value) SELECT ?||id,? FROM erp_mikrotik_routers WHERE host=? AND port=?")
   .bind(collectionKeyPrefix+"inventory.",JSON.stringify(collectionPreset(form.get("collection_on")==="on")),host,port)]);

 return Response.json({success:true,message:"Connected and saved. "+resolvedName+" · RouterOS "+result.version+" ("+result.boardName+").",router_identity:result.identity??null});}catch(error){return Response.json({success:false,error:error instanceof Error?error.message:"Router API connection failed."},{status:400});}
}
async function handleNetworkDevices(request:Request,env:Env,session:StaffSession):Promise<Response>{
 const db=env.DB;
 if(request.method==="GET"){const rows=await db.prepare("SELECT d.id,d.device_type,d.name,d.vendor,d.model,d.management_host,d.management_port,d.pon_port_count,d.branch_id,d.pop_id,d.serial_number,d.notes,d.last_seen,CASE WHEN lower(d.status) IN ('online','offline') AND (d.last_seen IS NULL OR d.last_seen<datetime('now','-5 minutes')) THEN 'unknown' ELSE d.status END AS status,d.created_at,b.name AS branch_name,p.name AS pop_name FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id WHERE lower(coalesce(d.status,''))!='archived' ORDER BY d.device_type,d.name").all<any>();const visible:any[]=[];for(const d of rows.results||[]){const key=d.device_type==="olt"?"network.olt.view":"network.switch.view";if((networkIsAdmin(session)||hasPermission(session,key))&&await networkBranchPopAllowed(db,session,d.branch_id==null?null:Number(d.branch_id),d.pop_id==null?null:Number(d.pop_id)))visible.push(d);}return Response.json({success:true,data:visible},{headers:{"Cache-Control":"no-store"}});}
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
 const f=await request.formData(),op=String(f.get("op")||""),id=Number(f.get("id")||0);
 if(op==="delete"){if(!Number.isSafeInteger(id)||id<1)return Response.json({success:false,error:"Invalid device."},{status:400});const target=await db.prepare("SELECT device_type,branch_id,pop_id FROM network_devices WHERE id=?").bind(id).first<any>();if(!target)return Response.json({success:false,error:"Device not found."},{status:404});const key=target.device_type==="olt"?"network.olt.manage":"network.switch.manage";if(!networkIsAdmin(session)&&!hasPermission(session,key))return Response.json({success:false,error:"Device-category manage permission required."},{status:403});if(!await networkBranchPopAllowed(db,session,target.branch_id==null?null:Number(target.branch_id),target.pop_id==null?null:Number(target.pop_id)))return Response.json({success:false,error:"Device is outside your assigned Branch/POP scope."},{status:403});await db.batch([
 db.prepare("UPDATE network_devices SET status='archived',updated_at=datetime('now') WHERE id=?").bind(id),
 db.prepare("INSERT INTO network_device_activity_audit(device_id,actor_staff_id,action) VALUES(?,?,'archived')").bind(id,session.staffId)
]);return Response.json({success:true,message:"Device archived, not physically deleted."});}
 if(op!=="save")return Response.json({success:false,error:"Unsupported operation."},{status:400});
 const type=String(f.get("device_type")||"").toLowerCase(),name=String(f.get("name")||"").trim().slice(0,100),vendor=String(f.get("vendor")||"").trim().slice(0,80),model=String(f.get("model")||"").trim().slice(0,100),host=String(f.get("management_host")||"").trim().slice(0,253),port=Number(f.get("management_port")||0)||null,ponPortCount=Number(f.get("pon_port_count")||0)||0,serial=String(f.get("serial_number")||"").trim().slice(0,100),notes=String(f.get("notes")||"").trim().slice(0,500),branchId=Number(f.get("branch_id")||0)||null,popId=Number(f.get("pop_id")||0)||null;
 if(!["olt","switch"].includes(type)||!name)return Response.json({success:false,error:"Choose OLT or Switch and enter a device name."},{status:400});
 const managePermission=type==="olt"?"network.olt.manage":"network.switch.manage";if(!networkIsAdmin(session)&&!hasPermission(session,managePermission))return Response.json({success:false,error:"Device-category manage permission required."},{status:403});
 if(id){const existingDevice=await db.prepare("SELECT device_type,branch_id,pop_id FROM network_devices WHERE id=?").bind(id).first<any>();if(!existingDevice)return Response.json({success:false,error:"Device not found."},{status:404});const oldManage=existingDevice.device_type==="olt"?"network.olt.manage":"network.switch.manage";if(!networkIsAdmin(session)&&!hasPermission(session,oldManage))return Response.json({success:false,error:"You cannot move or edit a device outside your category permission."},{status:403});if(!await networkBranchPopAllowed(db,session,existingDevice.branch_id==null?null:Number(existingDevice.branch_id),existingDevice.pop_id==null?null:Number(existingDevice.pop_id)))return Response.json({success:false,error:"Existing device is outside your assigned Branch/POP scope."},{status:403});}
 if(!await networkBranchPopAllowed(db,session,branchId,popId))return Response.json({success:false,error:"Selected Branch/POP is outside your assigned scope."},{status:403});
 if(port!==null&&(!Number.isInteger(port)||port<1||port>65535))return Response.json({success:false,error:"Invalid management port."},{status:400});
 if(!Number.isInteger(ponPortCount)||ponPortCount<0||ponPortCount>512||(type==="switch"&&ponPortCount!==0))return Response.json({success:false,error:"PON port count must be 0–512 for an OLT and 0 for a Switch."},{status:400});
 if(branchId&&!await db.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branchId).first())return Response.json({success:false,error:"Select an active branch."},{status:400});
 if(popId&&!await db.prepare("SELECT id FROM pops WHERE id=? AND branch_id=?").bind(popId,branchId).first())return Response.json({success:false,error:"Selected POP must belong to the selected branch."},{status:400});
 if(id)await db.prepare("UPDATE network_devices SET device_type=?,name=?,vendor=?,model=?,management_host=?,management_port=?,pon_port_count=?,branch_id=?,pop_id=?,serial_number=?,notes=?,updated_at=datetime('now') WHERE id=?").bind(type,name,vendor||null,model||null,host||null,port,ponPortCount,branchId,popId,serial||null,notes||null,id).run();
 else await db.prepare("INSERT INTO network_devices(type,device_type,name,brand,vendor,model,ip_address,management_host,management_port,pon_port_count,branch_id,pop_id,serial_number,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(type,type,name,vendor||null,vendor||null,model||null,host||null,host||null,port,ponPortCount,branchId,popId,serial||null,notes||null).run();
 return Response.json({success:true,message:"Device inventory saved. Live polling requires a vendor-specific connector."});
}
const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

function securityHeaders(response: Response, privateReferrer=false): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", privateReferrer?"no-referrer":"strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(self), microphone=(), geolocation=(self)");
  headers.set("Cache-Control", "no-store");
  // Release evidence: immutable GitHub commit on the custom domain; never expose tokens.
  const releaseSha = import.meta.env.VITE_JUPITERBD_RELEASE_SHA || "";
  if (/^[0-9a-f]{40}$/i.test(releaseSha)) headers.set("X-Jupiter-Release-SHA", releaseSha);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// React Router requests page loaders and actions through the same URL with a
// .data suffix. Keep the original request for dispatch and use the document
// URL for authorization. Raw API endpoints retain their own dispatch rules.
function documentPath(path: string): string {
  if (path === "/_root.data") return "/";
  return !path.startsWith("/api/") && path.endsWith(".data") ? path.slice(0, -5) : path;
}

function signInRedirect(request: Request, location: "/login" | "/client/login", singleFetch: boolean): Response {
  if (singleFetch) {
    return securityHeaders(new Response(null, { status: 204, headers: {
      "X-Remix-Redirect": location, "X-Remix-Status": "302", "X-Remix-Reload-Document": "true",
    } }));
  }
  return securityHeaders(Response.redirect(new URL(location, request.url), 302));
}

function requiredPermission(path: string, method: string): string | null {
  if (["/api/olt-pon-power","/api/olt-pons","/api/olt-port-db"].includes(path)) return method==="GET"||method==="HEAD"?"network.olt.view":"network.olt.manage";
  if (path === "/network/nms") return "network.nms.view";
  if (path === "/api/nms" || path === "/api/nms/ingest" || path === "/api/nms/agent-config") return null;
  if (path === "/backup-settings" || path === "/api/backup-settings") return method === "GET" || method === "HEAD" ? "backup.view" : "backup.manage";
  if (path === "/api/backup-preflight") return "backup.view";
  if (path === "/" || path === "/api/dashboard" || path === "/api/dashboard-layout") return "dashboard.view";
  if (path === "/reports/btrc-dis") return "btrc.dis.view";
  if (path === "/reports/btrc-traffic-graph") return "btrc.traffic_graph.view";
  if (path === "/network/accounting" || path === "/api/network-accounting") return "btrc.accounting.view";
  if (path === "/reports/btrc-ip-log" || path === "/reports/btrc-ip-log.data" || path === "/reports/btrc-ip-log.csv" || path === "/reports/btrc-ip-log.xlsx" || path === "/reports/btrc-ip-log.print") return "btrc.accounting.view";
  if (path === "/btrc/settings" || path === "/api/btrc-accounting-settings") return "btrc.accounting.manage";
  const staffPage=path.replace(/\.data$/,"");
  if(staffPage==="/modules/bandwidth-sale")return method==="GET"||method==="HEAD"?"billing.view":"billing.create_invoice";
  if(staffPage==="/modules/bandwidth-buy"||/^\/reports\/btrc-upstream\/vendor-file\/[1-9]\d*\/(logo|contract)$/.test(staffPage))return "btrc.upstream.view";
  if(staffPage==="/api/network/pop-bandwidth-pool")return method==="GET"||method==="HEAD"?"network.mikrotik.view":"network.mikrotik.manage";
  if(staffPage==="/customers/scheduler")return method==="GET"||method==="HEAD"?"customers.view":"customers.update";
  if(staffPage==="/api/sms-send")return method==="GET"||method==="HEAD"?"customers.view":"billing.create_invoice";
  if(staffPage==="/api/billing-notifications")return "billing.create_invoice";
  if(staffPage==="/settings/customizer" || path==="/api/ui-settings" || path==="/api/ui-settings/roles")return "ui.customize";
  if(path==="/api/ui-settings/assets")return "ui.brand.assets";
  if(staffPage==="/settings/invoice-brand") return "settings.invoice_brand.manage";
  if(staffPage==="/settings/billing-grace") return "settings.billing_grace.manage";
  if(/^\/settings\/list-layout\/(clients|billing)$/.test(staffPage))return "settings.list_layout.manage";
  if(/^\/customers\/\d+\/billing-date\/expiry$/.test(staffPage))return "customers.expiry.extend";
  if(/^\/customers\/\d+\/billing-date\/grace$/.test(staffPage))return "customers.grace.manage";
  if(/^\/customers\/\d+\/billing-date\/settings$/.test(staffPage))return "customers.view";
  if(staffPage==="/customers/requests")return null; // The route enforces create, view and assignment independently.
  if (path === "/api/erp-appearance") return "settings.appearance.manage";
  if (path === "/staff-permissions") return "roles.manage";
  if (path === "/api/hrm/devices" || path === "/api/hrm/adapters") return method === "GET" || method === "HEAD" ? "hrm.devices.view" : "hrm.devices.manage";
  if (path === "/modules/hrm-attendance-devices") return "hrm.devices.view";
  if (path === "/api/hrm/payroll") return method === "GET" || method === "HEAD" ? "hrm.payroll.view" : "hrm.payroll.generate";
  if (path === "/api/hrm/payroll-payments") return method==="GET"||method==="HEAD" ? "hrm.payroll.payment.view" : "hrm.payroll.payment.record";
  if (path === "/modules/hrm-payroll-payments") return "hrm.payroll.payment.view";
  if (path === "/modules/hrm-final-settlements" || path === "/api/hrm/final-settlements")
    return method==="GET"||method==="HEAD" ? "hrm.settlement.view" : "hrm.settlement.prepare";
  if (path === "/modules/hrm-my-payslips" || /^\/modules\/hrm-payslip\/\d+$/.test(path)) return "hrm.payroll.payslip.self";
  if (path === "/api/hrm/attendance" || path === "/api/hrm/my-overview" || path === "/modules/hrm-my-attendance" || path === "/modules/attendance") return "hrm.attendance.self";
  if (path === "/modules/events" || path === "/api/hrm/calendar") return method==="GET"||method==="HEAD" ? "hrm.calendar.view" : "hrm.calendar.manage";
  if (path === "/api/hrm/device-enrollment" || path === "/modules/hrm-device-enrollment") return "hrm.devices.enroll";
  if (path === "/api/hrm/events" || path === "/modules/hrm-attendance-history" || /^\/api\/hrm\/selfie\/\d+$/.test(path)) return "hrm.view";
  if (path === "/api/hrm/staff" || path === "/modules/hrm-staff") return "hrm.view";
  if (path === "/api/hrm/legacy-employee-imports") return method === "GET" || method === "HEAD" ? "hrm.staff.import.view" : "hrm.staff.import.manage";
  if (path === "/api/hrm/staff-onboarding" || path === "/api/hrm/staff-documents" || /^\/api\/hrm\/staff-documents?\/\d+$/.test(path) || path === "/api/hrm/staff-permissions" || path === "/api/hrm/staff-account" || path === "/api/hrm/staff-activity") return null; // Per-API RBAC and Branch/POP ownership enforced inside authenticated routes
  if (path === "/api/hrm/staff-lifecycle") return method==="GET"||method==="HEAD" ? "hrm.staff.lifecycle.view" : "hrm.staff.lifecycle.manage"; // HRM API checks Branch/POP and salary permissions
  // Per-staff and Branch/POP controls are enforced inside HRM APIs.
  if (path === "/api/hrm/attendance-report" || path === "/api/hrm/employee-tracking" || path === "/modules/hrm-attendance-report") return "hrm.attendance.report";
  if (path === "/api/hrm/payroll-rules") return method === "GET" || method === "HEAD" ? "hrm.payroll.view" : "hrm.payroll.rules.manage";
  if (path === "/api/hrm/weekly-offs") return null; // endpoint independently enforces HR scope and manage/view RBAC
  if (path === "/modules/hrm-weekly-offs") return "hrm.weekly_off.view";
  if (path === "/api/hrm/locations") return method === "GET" || method === "HEAD" ? "hrm.attendance.self" : "hrm.attendance.locations.manage";
  if (path === "/modules/hrm-locations") return "hrm.attendance.locations.manage";
  // Leave API supports self-service and HR manager review; handler checks ownership and role.
  if (path === "/api/hrm/leave" || path === "/modules/leave") return "hrm.view";
  if (path === "/api/billing-runs" || path === "/api/monthly-billing-settings") return method === "GET" || method === "HEAD" ? "billing.view" : "billing.create_invoice";
  if (path === "/api/hrm/payroll/approve") return "hrm.payroll.approve";
  if (path.startsWith("/modules/staff") || path.startsWith("/modules/hr-payroll")) return "hrm.view";
  if (path === "/api/client-portal/credentials") return "customers.portal.manage";
  if (path === "/api/ip-management" || path === "/api/ip-management/allocations") return method === "GET" || method === "HEAD" ? "network.view" : "network.manage";
  if (path === "/api/network-ingest/status" || path === "/api/network-monitoring") return null;
  // Graph API enforces per-category view permission and branch/POP scope itself.
  if (path === "/network/traffic-graphs" || path === "/api/network-traffic-graphs") return null;
  if (path === "/api/network-ingest/ping-targets") return method === "GET" || method === "HEAD" ? "network.mikrotik.view" : "network.mikrotik.manage";
  if (path === "/api/network-ingest/routers" || path === "/api/network-ingest/credentials") return "network.mikrotik.manage";
  if (path === "/api/mikrotik/collection" || path === "/api/mikrotik/connection-modes") return method === "GET" || method === "HEAD" ? "network.mikrotik.view" : "network.mikrotik.manage";
  if (path === "/api/mikrotik/pppoe-agents") return method === "GET" || method === "HEAD" ? "network.mikrotik.view" : "network.mikrotik.manage";
  if (path === "/api/mikrotik/agent/admin") return "network.mikrotik.manage";
  if (path === "/api/mikrotik/sync-selected-clients") return "network.mikrotik.manage";
  if (path === "/api/mikrotik/ppp-profiles") return "network.mikrotik.view";
  if (path === "/modules/mikrotik" || path === "/api/mikrotik/routers" || path === "/api/mikrotik/interfaces") return method === "GET" || method === "HEAD" ? "network.mikrotik.view" : "network.mikrotik.manage";
  if (path === "/modules/olts") return "network.devices.view";
  if (path === "/api/network/devices") return method === "GET" || method === "HEAD" ? "network.devices.view" : "network.devices.manage";
  if (path === "/api/network-ingest/credentials") return "network.mikrotik.manage";
  if (path === "/api/mikrotik/ppp-profiles" || path === "/api/mikrotik/routers" || path === "/api/mikrotik/interfaces" || path === "/api/network/devices") return method === "GET" || method === "HEAD" ? "network.view" : "network.manage";
  if (path === "/billing/payment-settlements") return method === "GET" || method === "HEAD" ? "payments.settlement.view" : "billing.collect";
  if (path === "/settings/payments") return method === "GET" || method === "HEAD" ? "payments.settlement.view" : "payments.settlement.settings";
  if (path === "/payments/approvals" || path === "/api/payments/approvals") return "payments.approve";
  if (path === "/payments/transfers") return "payments.view";
  if (path === "/finance-controls") return "dashboard.view";
  if (path === "/api/payment-transfers") return method === "GET" || method === "HEAD" ? "payments.view" : "payments.transfer.request";
  if (path === "/api/payment-transfers/approvals") return "payments.transfer.approve";
  if (path === "/api/finance-accounts") return method === "GET" || method === "HEAD" ? "payments.ledger.view" : "payments.accounts.manage";
  if (path === "/api/finance-ledger") return "payments.ledger.view";
  if (path === "/api/record-deletion-requests") return "records.delete.request";
  if (path === "/api/record-deletion-approvals") return "records.delete.approve";
  // Ticket reads enforce customer Branch/POP scope in the route. Other ticket
  // methods retain the default administrator-only Worker boundary.
  if (path === "/api/tickets" && (method === "GET" || method === "HEAD")) return "customers.view";
  if (path.startsWith("/api/customer-documents/")) return "customers.view";
  if (path.startsWith("/customers") || path === "/api/customers") {
    if (method === "DELETE") return "customers.delete";
    if (method !== "GET" && method !== "HEAD") {
      if (path === "/customers/new" || path === "/api/customers") return "customers.create";
      if (/^\/customers\/\d+\/edit$/.test(path)) return "customers.update";
      return null;
    }
    return "customers.view";
  }
  if (path.startsWith("/billing") || path === "/api/invoices") {
    if (method === "DELETE" || /\/(delete|cancel)(\/|$)/i.test(path)) return "billing.delete_invoice";
    if (method !== "GET" && method !== "HEAD") {
      if (path === "/api/invoices") return method === "PATCH" ? "billing.update_invoice" : "billing.create_invoice";
      return "billing.update_invoice";
    }
    return "billing.view";
  }
  if (path === "/api/payments") return method === "GET" || method === "HEAD" ? "payments.view" : "payments.create";
  if (path === "/network" || path.startsWith("/network/") || path.startsWith("/api/network-") ||
      path.startsWith("/api/map-devices") || path.startsWith("/api/map-fiber") ||
      path.startsWith("/api/map-coverage") || path.startsWith("/api/map-customers") ||
      path.startsWith("/api/olt-")) return "network.view";
  if (path.startsWith("/configuration")) return "roles.manage";
  return null;
}

type InvoiceNoticeRow = {
  id:number; invoice_id:number; channel:"sms"|"email"; attempts:number; updated_at:string|null;
  customer_name:string; phone:string|null; email:string|null;
  invoice_number:string; amount:number; due_date:string|null; invoice_status:string;
  invoice_period:string|null; paid_minor:number; discount_minor:number;
};

async function dispatchInvoiceNotificationQueue(env:Env, limit=25):Promise<void> {
  const db=env.DB;
  // A stale claim may already have reached the provider; never replay it.
  await db.prepare("UPDATE invoice_notification_queue SET status='failed',last_error='SMS delivery uncertain; do not retry',next_attempt_at=NULL,updated_at=datetime('now') WHERE channel='sms' AND status='sending' AND updated_at<datetime('now','-30 minutes') AND id IN (SELECT id FROM invoice_notification_queue WHERE channel='sms' AND status='sending' AND updated_at<datetime('now','-30 minutes') ORDER BY id LIMIT ?)").bind(limit).run();
  await db.prepare("UPDATE invoice_notification_queue SET status='failed',last_error='Email delivery uncertain; do not retry',next_attempt_at=NULL,updated_at=datetime('now') WHERE channel='email' AND status='sending' AND updated_at<datetime('now','-30 minutes') AND id IN (SELECT id FROM invoice_notification_queue WHERE channel='email' AND status='sending' AND updated_at<datetime('now','-30 minutes') ORDER BY id LIMIT ?)").bind(limit).run();
  // Previously attempted SMS can be left queued by older releases; their outcome is unknown.
  await db.prepare("UPDATE invoice_notification_queue SET status='failed',last_error='SMS delivery uncertain; do not retry',next_attempt_at=NULL,updated_at=datetime('now') WHERE channel='sms' AND status='queued' AND attempts>0 AND id IN (SELECT id FROM invoice_notification_queue WHERE channel='sms' AND status='queued' AND attempts>0 ORDER BY id LIMIT ?)").bind(limit).run();
  const rateLimitRetry="Email provider rate limit; retry scheduled";
  const ready=`(q.channel<>'sms' OR EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')) AND q.attempts<4 AND (
    (q.status='queued' AND q.attempts=0 AND (q.next_attempt_at IS NULL OR q.next_attempt_at<=datetime('now')))
    OR (q.channel='email' AND q.status='failed' AND q.last_error=? AND q.next_attempt_at<=datetime('now'))
  )`;
  const eligibleInvoice=(invoice:string,customer:string)=>`${invoice}.archived_at IS NULL AND ${customer}.archived_at IS NULL
    AND lower(trim(coalesce(${invoice}.status,''))) NOT IN ('','cancelled','canceled','void','voided','archived','draft')`;
  const eligibleAtClaim=`EXISTS(SELECT 1 FROM invoices i JOIN customers c ON c.id=i.customer_id
    WHERE i.id=q.invoice_id AND ${eligibleInvoice("i","c")})`;
  await db.prepare(`UPDATE invoice_notification_queue AS q SET status='failed',
    last_error=CASE WHEN q.channel='sms' THEN 'Invoice or customer is not eligible for SMS' ELSE 'Invoice or customer is not eligible for email' END,next_attempt_at=NULL,updated_at=datetime('now')
    WHERE ${ready} AND NOT ${eligibleAtClaim} AND q.id IN (
      SELECT q.id FROM invoice_notification_queue q WHERE ${ready} AND NOT ${eligibleAtClaim} ORDER BY q.id LIMIT ?
    )`).bind(rateLimitRetry,rateLimitRetry,limit).run();
  const {results}=await db.prepare(`
    SELECT q.id,q.invoice_id,q.channel,q.attempts,q.updated_at,c.name customer_name,COALESCE(NULLIF(trim(c.phone),''),NULLIF(trim(c.mobile_number),'')) phone,NULLIF(trim(c.email),'') email,
      i.invoice_number,i.amount,i.due_date,i.status invoice_status,COALESCE(i.billing_period,substr(i.issue_date,1,7)) invoice_period,
      COALESCE((SELECT SUM(ROUND(COALESCE(py.amount,0)*100)) FROM payments py
        WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'),0) paid_minor,
      COALESCE((SELECT SUM(ROUND(COALESCE(py.discount_amount,0)*100)) FROM payments py
        WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'),0) discount_minor
    FROM invoice_notification_queue q
    JOIN invoices i ON i.id=q.invoice_id
    JOIN customers c ON c.id=i.customer_id
    WHERE ${ready} AND (${eligibleInvoice("i","c")})
    ORDER BY q.id LIMIT ?
  `).bind(rateLimitRetry,limit).all<InvoiceNoticeRow>();

  for(const row of results||[]) {
    const claim=await db.prepare(`UPDATE invoice_notification_queue AS q SET status='sending',attempts=attempts+1,updated_at=datetime('now')
     WHERE q.id=? AND q.attempts=? AND q.updated_at IS ? AND ${ready} AND ${eligibleAtClaim}`)
      .bind(row.id,row.attempts,row.updated_at,rateLimitRetry).run();
    if(Number(claim.meta?.changes||0)!==1)continue;
    const attempts=Number(row.attempts||0)+1;
    let result:{success:boolean;skipped?:boolean;error?:string;rateLimited?:boolean;acceptedId?:string};
    const portalUrl=monthlyInvoicePortalUrl((env as Env&{PUBLIC_APP_URL?:string}).PUBLIC_APP_URL);
    try {
      const finance={status:row.invoice_status,period:row.invoice_period,amount:Number(row.amount),
        paidMinor:row.paid_minor,discountMinor:row.discount_minor,dueDate:row.due_date};
      if(row.channel==="sms") {
        const message=`JupiterBD: Invoice ${row.invoice_number}\n${invoiceNoticeDetails(finance).lines.join("\n")}\nSign in: ${portalUrl}`;
        result=!await isSmsModuleEnabled(db)?{success:false,skipped:true}:row.phone?await sendSms(db,row.phone,message):{success:false,error:"Customer phone missing"};
      } else {
        result=row.email?await sendMonthlyBillingEmail(env as Env&{RESEND_API_KEY?:string;INVOICE_FROM_EMAIL?:string;INVOICE_FROM_NAME?:string;PUBLIC_APP_URL?:string},{to:row.email,customerName:row.customer_name,invoiceNumber:row.invoice_number,...finance}):{success:false,error:"Customer email missing"};
      }
    } catch {
      result={success:false,error:row.channel==="sms"?"SMS delivery uncertain; do not retry":"Email delivery uncertain; do not retry"};
    }
    // Only a never-sent SMS can report skipped. Preserve its retry budget on an OFF race.
    if(row.channel==="sms"&&result.skipped===true&&result.success===false) {
      await db.prepare("UPDATE invoice_notification_queue SET status='queued',attempts=?,updated_at=? WHERE id=? AND channel='sms' AND status='sending' AND attempts=?")
        .bind(row.attempts,row.updated_at,row.id,attempts).run();
      continue;
    }
    const notConfigured=result.error?.toLowerCase().includes("not configured")===true;
    const status=result.success?"sent":notConfigured?"not_configured":"failed";
    const retryHours=[1,6,24][Math.min(attempts-1,2)];
    const mayRetry=row.channel==="email"&&status==="failed"&&result.rateLimited===true&&attempts<4;
    const reason=mayRetry?rateLimitRetry:result.error||null;
    // Evaluate datetime in SQLite; never store an SQL expression as a value.
    const modifier=mayRetry?`+${retryHours} hours`:null;
    await db.batch([
      db.prepare("UPDATE invoice_notification_queue SET status=?,last_error=?,next_attempt_at=datetime('now',?),updated_at=datetime('now') WHERE id=? AND status='sending' AND attempts=?")
        .bind(status,reason,modifier,row.id,attempts),
      db.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) SELECT ?,?,?,?,? WHERE changes()=1")
        .bind(row.invoice_id,row.channel,row.channel==="sms"?(row.phone||"missing"):(row.email||"missing"),status,result.acceptedId?`Resend accepted: ${result.acceptedId}`:reason)
    ]);
  }
}

// Opt-in isolated staging only. Legacy JupiterBD has neither variable and keeps
// its existing behavior. No request-controlled tenant ID or database selection.
type TenantStageEnv = Env & { TENANT_STAGE_ID?: string; TENANT_STAGE_ORIGIN?: string; TENANT_STAGE_ACCESS_AUD?: string; TENANT_STAGE_ACCESS_EMAILS?: string; TENANT_STAGE_ACCESS_ISSUER?: string; BRAND_ASSETS?: R2Bucket; BACKUPS?: R2Bucket };
function tenantStageConfigured(env:Env):boolean {
  const stage=env as TenantStageEnv;
  return stage.TENANT_STAGE_ID!==undefined || stage.TENANT_STAGE_ORIGIN!==undefined || stage.TENANT_STAGE_ACCESS_AUD!==undefined || stage.TENANT_STAGE_ACCESS_EMAILS!==undefined || stage.TENANT_STAGE_ACCESS_ISSUER!==undefined;
}
// Static Assets Workers may not receive ctx.access from the asset router.
// Verify a signed Access application token against the explicitly configured
// team issuer in that case; never accept an unsigned identity header.
let stageAccessKeys:{issuer:string;expires:number;keys:JsonWebKey[]}|undefined;
function stageJwtBytes(value:string):Uint8Array {
  if(!/^[A-Za-z0-9_-]+$/.test(value)||value.length%4===1)throw Error("Invalid JWT encoding");
  return Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(value.length/4)*4,"=")),c=>c.charCodeAt(0));
}
async function verifiedStageAccessEmail(request:Request,issuer:string,aud:string):Promise<string> {
  try{
    const token=request.headers.get("Cf-Access-Jwt-Assertion");
    if(!token||token.length>16384)return "";
    const parts=token.split(".");
    if(parts.length!==3)return "";
    const parse=(v:string)=>JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(stageJwtBytes(v)));
    const h=parse(parts[0]),p=parse(parts[1]),now=Math.floor(Date.now()/1000);
    if(h?.alg!=="RS256"||h.typ!=="JWT"||typeof h.kid!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(h.kid)||
       p?.iss!==issuer||p.type!=="app"||!Array.isArray(p.aud)||!p.aud.includes(aud)||
       !Number.isSafeInteger(p.exp)||p.exp<=now||!Number.isSafeInteger(p.iat)||p.iat>now||
       !Number.isSafeInteger(p.nbf)||p.nbf>now||typeof p.sub!=="string"||!p.sub||
       p.service_token_status===true||typeof p.email!=="string")return "";
    // The URL is derived only from the reviewed tenant configuration, not JWT claims.
    if(!stageAccessKeys||stageAccessKeys.issuer!==issuer||stageAccessKeys.expires<=Date.now()){
      const response=await fetch(issuer+"/cdn-cgi/access/certs",{redirect:"error",headers:{Accept:"application/json"}});
      if(!response.ok)return "";
      const body=await response.text();
      if(body.length>65536)return "";
      const {keys}=JSON.parse(body);
      if(!Array.isArray(keys)||keys.length<1||keys.length>16)return "";
      stageAccessKeys={issuer,expires:Date.now()+300000,keys};
    }
    const keys=stageAccessKeys.keys.filter(k=>k&&k.kty==="RSA"&&(k as JsonWebKey&{kid?:string}).kid===h.kid&&(!k.alg||k.alg==="RS256")&&(!k.use||k.use==="sig"));
    if(keys.length!==1)return "";
    const key=await crypto.subtle.importKey("jwk",keys[0],{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
    if((key.algorithm as RsaHashedKeyAlgorithm).modulusLength<2048)return "";
    const signature=stageJwtBytes(parts[2]);
    if(!await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,signature,new TextEncoder().encode(parts[0]+"."+parts[1])))return "";
    return p.email.trim().toLowerCase();
  }catch{return ""}
}
// Preview traffic must also have an independently authenticated stage Access
// identity. Never trust client-supplied identity headers or ERP session cookies.
// Device/service-token staging requires a separate reviewed ingress contract.
async function tenantStageGate(request:Request,env:Env,ctx:ExecutionContext):Promise<Response|null> {
  if(!tenantStageConfigured(env))return null;
  const stage=env as TenantStageEnv,id=stage.TENANT_STAGE_ID,origin=stage.TENANT_STAGE_ORIGIN;
  const unavailable=()=>Response.json({success:false,error:"Isolated ISP staging bindings are not verified."},{status:503});
  if(typeof id!=="string"||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id)||typeof origin!=="string")return unavailable();
  try{
    const url=new URL(origin);
    if(url.protocol!=="https:"||url.origin!==origin||url.port||!url.hostname.includes(".")||!/[a-z]/.test(url.hostname.split(".").at(-1)||"")||
       !url.hostname.split(".").every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return unavailable();
    if(new URL(request.url).origin!==origin)return Response.json({success:false,error:"ISP staging origin mismatch."},{status:421});
    const aud=stage.TENANT_STAGE_ACCESS_AUD, emails=stage.TENANT_STAGE_ACCESS_EMAILS,issuer=stage.TENANT_STAGE_ACCESS_ISSUER;
    if(typeof aud!=="string"||!/^[a-f0-9]{64}$/.test(aud)||typeof emails!=="string"||emails.length>4096||
       typeof issuer!=="string"||!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(issuer))return unavailable();
    const allow=emails.split(",").map(email=>email.trim().toLowerCase());
    if(!allow.length||!allow.every(email=>email.length<=200&&/^[^\s@,]+@[^\s@,]+$/.test(email)))return unavailable();
    const access=(ctx as ExecutionContext & {access?:{aud?:string|string[];getIdentity?:()=>Promise<{email?:string}|null>}})?.access;
    let email="";
    if(access){
      // A present, contradictory Access context is denied, not overridden.
      if(!(access.aud===aud||(Array.isArray(access.aud)&&access.aud.includes(aud)))||typeof access.getIdentity!=="function")
        return Response.json({success:false,error:"Stage Access authentication required."},{status:403,headers:{"Cache-Control":"no-store"}});
      try{const identity=await access.getIdentity();email=typeof identity?.email==="string"?identity.email.trim().toLowerCase():"";}catch{}
    }else{
      email=await verifiedStageAccessEmail(request,issuer,aud);
    }
    if(!allow.includes(email))return Response.json({success:false,error:"Stage Access authentication required."},{status:403,headers:{"Cache-Control":"no-store"}});
    const marker=JSON.stringify([id,origin]);
    const [row,kv]=await Promise.all([
      stage.DB.prepare("SELECT tenant_id,origin FROM saas_stage_identity WHERE singleton=1").first<{tenant_id:string;origin:string}>(),
      stage.CACHE.get("saas:stage-identity:v1")
    ]);
    if(row?.tenant_id!==id||row.origin!==origin||kv!==marker)return unavailable();
    // The reserved object is a canonical, bounded ASCII JSON body. This permits
    // provisioning through the account R2 REST API without exposing a setup endpoint.
    // Reject missing, oversized, wrong-tenant or noncanonical bodies before dispatch.
    const buckets=[stage.CUSTOMER_DOCUMENTS,stage.BRAND_ASSETS,stage.BACKUPS,stage.MOBILE_APP_DOWNLOADS];
    const matched=await Promise.all(buckets.map(async bucket=>{
      const object=await bucket?.get(".saas-stage/identity-v1");
      if(!object)return false;
      if(object.size!==marker.length){
        await object.body?.cancel();
        return false;
      }
      return await object.text()===marker;
    }));
    if(!matched.every(Boolean))return unavailable();
  }catch{return unavailable()}
  return null;
}

// A D1 capacity failure is not a credential rejection or successful command
// receipt. Keep the existing authenticated handlers and their idempotency
// contracts; do not repeat any request here, especially a possible write.
async function withNetworkStorageAvailability(route:string,readOnly:boolean,run:()=>Promise<Response>):Promise<Response>{
  try{return await run();}
  catch(error){
    const message=error instanceof Error?error.message:String(error);
    if(!/\bD1_ERROR\b/i.test(message)||!/\bD1 DB is overloaded\b/i.test(message))throw error;
    console.warn("Network storage temporarily overloaded",{route,readOnly});
    return Response.json({success:false,error:"Network storage temporarily unavailable.",code:"NETWORK_STORAGE_OVERLOADED",
      ...(readOnly?{retryable:true}:{outcome:"unconfirmed"})},
      {status:503,headers:{"Cache-Control":"no-store",...(readOnly?{"Retry-After":"30"}:{})}});
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const stageFailure=await tenantStageGate(request,env,ctx);
    if(stageFailure)return securityHeaders(stageFailure);
    if(new URL(request.url).pathname==="/api/whatsapp/invoice-webhook"){
      try{return await invoiceWhatsappWebhook(request,env);}
      catch{return new Response(null,{status:503});}
    }

    const url = new URL(request.url);
    const path = url.pathname;
    if(path===connectorEndpoint||/^\/iclock\/(?:cdata|getrequest)(?:\/|$)/.test(path))
      return securityHeaders(await serveAttendanceConnector(request,env),true);
    if (path === "/api/ipn/mfs-sms-ingest") return securityHeaders(await handleMfsSmsIngest(request,env as Env & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string;MFS_SMS_INGEST_MODE?:string}));
    const hotspotObservation=/^\/api\/v1\/hotspot\/log-session\/(\d+)$/.exec(path);
    if(hotspotObservation)return securityHeaders(await ingestHotspotObservation(request,env,Number(hotspotObservation[1])));
    const page = documentPath(path);
    const billLookup=/^\/api\/v1\/public\/([a-z0-9-]{1,63})\/lookup-bill$/.exec(path);
    if(billLookup)return securityHeaders(await servePublicBillLookup(request,env as PublicBillEnv,billLookup[1]),true);
    const guestPackages=/^\/api\/v1\/public\/([a-z0-9-]{1,63})\/hotspot-packages$/.exec(path);
    if(guestPackages)return securityHeaders(await servePublicGuestPackages(request,env as PublicBillEnv,guestPackages[1]),true);
    const isPublicBillingPage=/^\/(?:pay|hotspot)\/[^/]+\/?$/.test(page)&&["GET","HEAD"].includes(request.method);
    if (path === "/__manifest") {
      // Older open tabs still ask for lazy route patches after a deployment.
      // Tell their router to load the current document and its bundled manifest.
      const response = request.method === "GET" || request.method === "HEAD"
        ? new Response(null, { status: 204, headers: { "X-Remix-Reload-Document": "true" } })
        : new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      return securityHeaders(response);
    }
    if (path === "/mobile-app/android.apk") {
      if (request.method !== "GET" && request.method !== "HEAD") return securityHeaders(new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } }));
      const object = await env.MOBILE_APP_DOWNLOADS.get("android/jupiterbd-erp-mobile-1.0.0.apk");
      if (!object) return securityHeaders(new Response("Android app package is not available", { status: 404, headers: { "Cache-Control": "no-store" } }));
      const headers = new Headers({
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Disposition": 'attachment; filename="JupiterBD-ERP-Android.apk"',
        "Cache-Control": "public, max-age=300",
        "X-Content-Type-Options": "nosniff",
        "Content-Length": String(object.size),
        "ETag": object.httpEtag,
      });
      return securityHeaders(new Response(request.method === "HEAD" ? null : object.body, { headers }));
    }
    if(page==="/client/login"&&(request.method==="GET"||request.method==="HEAD")){
      return signInRedirect(request,"/login",page!==path);
    }
    // Both heartbeat actions authenticate and renew only the caller’s own session.
    const publicPaths = new Set(["/api/session-heartbeat","/api/client/session-heartbeat","/api/portal/login","/login", "/api/login", "/api/mobile/unified-login", "/api/bootstrap-admin", "/client/login", "/client/register", "/forgot-password", "/api/client/login", "/api/password-reset/request", "/api/password-reset/complete", "/api/nms/ingest", "/api/nms/agent-config"]);
    const isPublicInvoice = path.startsWith("/invoice/view/");
    const publicNetworkIngest = path.match(/^\/api\/network-ingest\/(\d+)$/);
    const publicPingTargetPull = path.match(/^\/api\/network-ingest\/(\d+)\/ping-targets$/);
     const publicConnectionControl = path.match(/^\/api\/network-ingest\/(\d+)\/connection-commands$/);
    const publicPppoeAgent = path.match(/^\/api\/mikrotik\/pppoe-agents\/(\d+)\/commands$/);
    if (path === "/api/mikrotik/agent/poll") return securityHeaders(await withNetworkStorageAvailability("agent-poll",false,()=>handleMikrotikAgentPoll(request,env)));
    if (path === "/api/mikrotik/agent/ping") return securityHeaders(await handleMikrotikAgentPing(request,env));
    if (path === "/api/mikrotik/agent/discovery") return securityHeaders(await handleMikrotikAgentDiscovery(request,env));
    if (path === "/api/mikrotik/agent/ack") return securityHeaders(await handleMikrotikAgentAck(request,env));
    if (path === "/api/mikrotik/agent/accounting") return securityHeaders(await withNetworkStorageAvailability("agent-accounting",false,()=>handleMikrotikAgentAccounting(request,env)));
    const publicNetworkAccountingIngest = path.match(/^\/api\/network-accounting-ingest\/(\d+)$/);
    const isClientOnlyPath = page === "/client" || page === "/client/usage" || path === "/api/client/me" || path === "/api/client/logout" || path === "/api/client/nid" || path === "/api/client/location" || path === "/api/mobile/client";

    if (publicPppoeAgent) return securityHeaders(await handlePppoeAgentWebhook(request,env,Number(publicPppoeAgent[1])));
    if (publicPingTargetPull) return securityHeaders(await handleRouterPingTargetPull(request,env,Number(publicPingTargetPull[1])));
     if (publicConnectionControl) return securityHeaders(await handleRouterConnectionControl(request,env,Number(publicConnectionControl[1])));

    if (path === "/api/hrm/device-ingest") return securityHeaders(await handleHrmDeviceIngest(request,env));

    if (path === "/api/ipam/telemetry") {
      const id=Number(new URL(request.url).searchParams.get("router_id"));
      if(!Number.isSafeInteger(id)||id<=0)return securityHeaders(Response.json({error:"Valid telemetry router ID required."},{status:400}));
      return securityHeaders(await handleNetworkIngest(request,env,id,true));
    }
    if (publicNetworkIngest) {
      const id=Number(publicNetworkIngest[1]);
      return securityHeaders(await withNetworkStorageAvailability("network-ingest",false,()=>handleNetworkIngest(request,env,id)));
    }

    if (publicNetworkAccountingIngest) {
      const id=Number(publicNetworkAccountingIngest[1]);
      return securityHeaders(await handleNetworkAccountingIngest(request,env,id));
    }

    if (isClientOnlyPath) {
      let client: Awaited<ReturnType<typeof getClientSession>>;
      try {
        client = await getClientSession(env as AuthEnv, request, { throwOnError: true });
      } catch {
        const message = "Session verification temporarily unavailable; retry shortly";
        const headers = { "Cache-Control": "no-store" };
        const retry = path.startsWith("/api/")
          ? Response.json({ success: false, error: message, retryable: true }, { status: 503, headers })
          : new Response(message, { status: 503, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
        return securityHeaders(retry);
      }
      if (!client) {
        if (path.startsWith("/api/")) return securityHeaders(Response.json({ success: false, error: "Client authentication required" }, { status: 401 }));
        return signInRedirect(request, "/login", page !== path);
      }
      if (!["GET", "HEAD"].includes(request.method) && !isSameOrigin(request)) {
        return securityHeaders(Response.json({ success: false, error: "Cross-origin request blocked" }, { status: 403 }));
      }
    } else if (!publicPaths.has(page) && !isPublicBillingPage && !isPublicInvoice && !(request.method==="GET" && /^\/ui-assets\/a[a-f0-9-]{36}$/.test(path))) {
      const sessionLocationRequest = path === "/api/session-location";
      let session: StaffSession | null;
      try {
        // All protected navigation must distinguish a transient DB/KV outage
        // from a missing/revoked session. Otherwise a menu/card click can
        // silently convert a valid login into a redirect to /login.
        session = await getStaffSession(env as AuthEnv, request, false, { throwOnError: true });
      } catch {
        const message = "Session verification temporarily unavailable; retry shortly";
        // Preserve the existing 401/403 behavior for genuinely invalid sessions
        // and permissions; never expose internal DB/KV errors or clear cookies.
        const retry = path.startsWith("/api/")
          ? Response.json({ success: false, error: message, retryable: true }, { status: 503 })
          : new Response(message, { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        return securityHeaders(retry);
      }
      if (!session) {
        if (path.startsWith("/api/")) return securityHeaders(Response.json({ success: false, error: "Authentication required", ...(sessionLocationRequest ? { should_logout: true } : {}) }, { status: 401 }));
        return signInRedirect(request, "/login", page !== path);
      }
      if (!["GET", "HEAD"].includes(request.method) && !isSameOrigin(request)) {
        return securityHeaders(Response.json({ success: false, error: "Cross-origin request blocked" }, { status: 403 }));
      }
      const permission = requiredPermission(page, request.method);
      if (permission && !hasPermission(session, permission)) {
        return securityHeaders(Response.json({ success: false, error: "You do not have permission to perform this action", required_permission: permission }, { status: 403 }));
      }
      const reportReader = page === "/modules/reports" && ["customers.view","billing.view","payments.view","audit.view","network.view"].some(key => hasPermission(session, key));
      if (page === "/modules/reports" && !reportReader && session.role !== "admin" && session.role !== "super_admin") {
        return securityHeaders(Response.json({ success: false, error: "Report access permission required" }, { status: 403 }));
      }
      // Every authenticated employee can verify their own session location; the
      // route independently checks current account, policy and fresh GPS evidence.
      const selfPhotoRequest = request.method === "GET" && /^\/api\/hrm\/staff-document\/[1-9]\d*$/.test(path) && new URL(request.url).searchParams.get("selfPhoto") === "1";
      const ownProfileRequest=((page==="/my-profile") && ["GET","HEAD"].includes(request.method)) || (path==="/api/my-profile" && ["GET","POST","HEAD"].includes(request.method));
      if (!permission && page !== "/customers/requests" && !ownProfileRequest && !selfPhotoRequest && !sessionLocationRequest && path !== "/api/nms" && path !== "/api/nms/ingest" && path !== "/api/nms/agent-config" && path !== "/api/mobile/session" && path !== "/api/mobile/menu" && path !== "/api/reports" && page !== "/modules/reports" && path !== "/api/network-ingest/status" && path !== "/api/network-ingest/packet-loss" && path !== "/api/network-monitoring" && page !== "/network/traffic-graphs" && path !== "/api/network-traffic-graphs" && path !== "/api/customer-connection-control" && session.role !== "admin" && session.role !== "super_admin") {
        return securityHeaders(Response.json({ success: false, error: "Administrator permission required" }, { status: 403 }));
      }
    }

    if (path === "/api/network-ingest/routers") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(!hasPermission(staffSession,"network.mikrotik.manage"))return securityHeaders(Response.json({success:false,error:"MikroTik management permission required."},{status:403})); return securityHeaders(await handleNetworkIngestRouters(request,env,staffSession)); }
    if (path === "/api/network-ingest/ping-targets") { const session=await getStaffSession(env as AuthEnv,request); if(!session)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handleNetworkPingTargets(request,env,session)); }
    if (path === "/api/network-ingest/packet-loss") { const session=await getStaffSession(env as AuthEnv,request); if(!session)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handlePacketLossHistory(request,env,session)); }
    if (path === "/api/network-ingest/status") {
      let staffSession:Awaited<ReturnType<typeof getStaffSession>>;
      try{staffSession=await getStaffSession(env as AuthEnv,request,false,{throwOnError:true});}
      catch{return securityHeaders(Response.json({success:false,error:"Session verification temporarily unavailable",retryable:true},{status:503,headers:{"Cache-Control":"no-store"}}));}
      if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401}));
      if(!networkIsAdmin(staffSession)&&!["network.mikrotik.view","network.olt.view","network.switch.view"].some(key=>hasPermission(staffSession,key)))return securityHeaders(Response.json({success:false,error:"Network category view permission required."},{status:403}));
      return securityHeaders(await withNetworkStorageAvailability("network-ingest-status",request.method==="GET",()=>handleNetworkIngestStatus(request,env,staffSession)));
    }
    if (path === "/api/network-ingest/credentials") {
      const staffSession=await getStaffSession(env as AuthEnv,request);
      if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401}));
      if(!hasPermission(staffSession,"network.mikrotik.manage"))return securityHeaders(Response.json({success:false,error:"MikroTik management permission required."},{status:403}));
      return securityHeaders(await handleNetworkIngestCredentials(request,env,staffSession));
    }
    if (path === "/api/customer-connection-control") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handleStaffConnectionControl(request,env,staffSession)); }
     if (path === "/api/client/location") return securityHeaders(await handleClientLocationUpdate(request,env));
    if (path === "/api/mikrotik/pppoe-agents") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handlePppoeAgentSetup(request,env,staffSession)); }
    if(path==="/api/network/pop-bandwidth-pool"){
      const actor=await getStaffSession(env as AuthEnv,request);
      if(!actor)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401}));
      return securityHeaders(await handlePopBandwidthPool(request,env,actor,(routerId,run)=>withNativePopPoolRouter(env,actor,routerId,run)));
    }
    if (path === "/api/mikrotik/agent/admin") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(!hasPermission(staffSession,"network.mikrotik.manage"))return securityHeaders(Response.json({success:false,error:"MikroTik management permission required."},{status:403})); return securityHeaders(await handleMikrotikAgentAdmin(request,env,staffSession)); }
    if (path === "/api/mikrotik/sync-selected-clients") { try{const staffSession=await getStaffSession(env as AuthEnv,request,false,{throwOnError:true}); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); return securityHeaders(await handleMikrotikSelectedClientSync(request,env,staffSession));}catch(error){console.error("Client sync request failed",{message:error instanceof Error?error.message:String(error)});return securityHeaders(Response.json({success:false,error:"Client sync service is temporarily unavailable.",retryable:true},{status:503,headers:{"Cache-Control":"no-store"}}));} }
    if (path === "/api/mikrotik/ppp-profiles") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); return securityHeaders(await handleMikrotikPppProfiles(request,env,staffSession)); }
    if (path === "/api/mikrotik/routers" || path === "/api/mikrotik/interfaces" || path === "/api/network/devices") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(path==="/api/mikrotik/routers"&&!hasPermission(staffSession,request.method==="GET"||request.method==="HEAD"?"network.mikrotik.view":"network.mikrotik.manage"))return securityHeaders(Response.json({success:false,error:"MikroTik category permission required."},{status:403})); if(path==="/api/mikrotik/interfaces"&&!hasPermission(staffSession,"network.mikrotik.view"))return securityHeaders(Response.json({success:false,error:"MikroTik view permission required."},{status:403})); if(path==="/api/network/devices"&&request.method==="GET"&&!hasPermission(staffSession,"network.devices.view"))return securityHeaders(Response.json({success:false,error:"Network device inventory view permission required."},{status:403})); if(path==="/api/network/devices"&&request.method!=="GET"&&!hasPermission(staffSession,"network.devices.manage"))return securityHeaders(Response.json({success:false,error:"Network device inventory manage permission required."},{status:403})); if(path==="/api/mikrotik/routers")return securityHeaders(await handleMikrotikRouters(request,env,staffSession)); if(path==="/api/mikrotik/interfaces")return securityHeaders(await handleMikrotikInterfaceStatus(request,env,staffSession)); try{return securityHeaders(await handleNetworkDevices(request,env,staffSession));}catch(error){console.error("Network device inventory API error",{method:request.method,category:"network_devices",message:error instanceof Error?error.message:String(error)});return securityHeaders(Response.json({success:false,error:"Device inventory database operation failed. Check Worker logs and D1 migration status.",code:"NETWORK_DEVICE_STORAGE_ERROR"},{status:500,headers:{"Cache-Control":"no-store"}}));} }
    if (path === "/api/network-monitoring") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(!networkIsAdmin(staffSession)&&!["network.mikrotik.view","network.olt.view","network.switch.view"].some(key=>hasPermission(staffSession,key)))return securityHeaders(Response.json({success:false,error:"Network category view permission required."},{status:403})); return securityHeaders(await handleNetworkMonitoring(request,env,staffSession)); }

    const response = await requestHandler(request, Object.assign({cloudflare:{env,ctx}}, {routePermission:requiredPermission,...(path==="/api/hotspot-settings"?{hotspotNativeTransport:nativeHotspotTransport(env)}:{})}));
    return securityHeaders(response,isPublicBillingPage);
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Staging never executes production jobs, even if a cron was misconfigured.
    if(tenantStageConfigured(env))return;
    // UTC 18:05 = 00:05 Asia/Dhaka the next calendar day. Read-only preflight.
    // Keep the existing 5-minute invoice queue, operator PPPoE controls, and
    // the original HRM / BTRC schedule and all storage retention untouched.
    if (event.cron === "5 18 * * *") {
      try {
        const report = await readDailyBillingPreflight(env.DB, new Date(event.scheduledTime));
        console.info("JupiterBD daily billing preflight (no mutations)", report);
      } catch (error) {
        console.error("JupiterBD daily preflight failed; customer records unchanged",
          error instanceof Error ? error.message : String(error));
      }
      return;
    }
    if (event.cron === "0 2 * * *") {
      try { await runIpamRetention(env.DB); } catch (error) { console.error("IPAM retention unavailable",error); }
      try { await rollupNmsMetrics(env.DB); } catch (error) { console.error("Scheduled NMS metric roll-up failed", error); }
      try {
        const result=await runHrmSecurityArchive(env.DB,(env as Env & {BACKUPS?:R2Bucket}).BACKUPS,new Date(event.scheduledTime));
        if(!result.ok)console.error("HRM private security archive incomplete",result);
      }catch(error){console.error("HRM private security archive failed; existing D1 records remain intact",error);}
      // No automatic deletion of existing D1 records, logs, KYC documents or R2 objects.
      await runStorageGovernanceReadOnly(env.DB);
      // Switch traffic retention is enforced by the isolated FIFO AFTER INSERT
      // trigger; there is no time-based purge and no deletion of business data.

      // After Automatic Activity is first configured, its PPPoE-only queue
      // replaces the legacy customer-status auto suspension.
      const autoOffConfigured=await env.DB.prepare("SELECT value FROM settings WHERE key='auto_off_enabled'").first<{value:string}>();
      if(!autoOffConfigured) await runAutoSuspend(env.DB);
      try {
        await runMonthlyBtrcDisSchedule(env.DB, new Date(event.scheduledTime));
      } catch (error) {
        console.error("Scheduled monthly BTRC DIS snapshot failed", error);
      }
      return;
    }
    if (event.cron === "*/5 * * * *") {
      // Scope is the current ERP tenant's DB. Opt-in/accounting guards live in
      // the existing services; one failure must not block other scheduled work.
      ctx.waitUntil(runDuePopSettlements(env.DB,event.scheduledTime).catch(()=>console.error("Scheduled POP allocation unavailable")));
      const hotspotTenant=(env as Env & {HOTSPOT_RUNTIME_TENANT_ID?:string}).HOTSPOT_RUNTIME_TENANT_ID;
      if(hotspotTenant) ctx.waitUntil((async()=>{
        const tenantId=await readGatewayTenant(env.DB);
        if(!tenantId||tenantId!==hotspotTenant)return;
        if(new Date(event.scheduledTime).getUTCMinutes()===0)ctx.waitUntil(pruneHotspotObservations(env).catch(()=>console.warn("Hotspot retention unavailable")));
        await runDueHotspotReconcile({...env,tenantId},nativeHotspotTransport(env),new Date(event.scheduledTime));
      })().catch(()=>console.error("Scheduled Hotspot reconciliation unavailable")));
      ctx.waitUntil(evaluateUpstreamVendorAlerts(env.DB,event.scheduledTime).catch(()=>console.error("Scheduled upstream observation unavailable")));
      if(new Date(event.scheduledTime).getUTCMinutes()===0){
        ctx.waitUntil(readHrmTimeZone(env.DB).then(zone=>runWholesaleMonthlyBilling(env.DB,hrmWorkDate(event.scheduledTime,zone)))
          .catch(()=>console.error("Scheduled wholesale billing unavailable")));
      }
      // Reuse existing cron, one bounded read-only health sample each UTC hour.
      if(new Date(event.scheduledTime).getUTCMinutes()===0){
        ctx.waitUntil(runScheduledSystemHealth(env,readStorageGovernance,new Date(event.scheduledTime)).then(result=>{
          if(!result.stored||result.databaseStatus==="failed")console.warn("ERP hourly health evidence incomplete",{stored:result.stored,databaseStatus:result.databaseStatus});
        }).catch(()=>console.warn("ERP hourly health probe unavailable")));
      }
      ctx.waitUntil(compactIpamReceipts(env.DB).catch(error=>console.error("IPAM compaction unavailable",error)));
      try { await detectNmsDeviceOutages(env.DB); } catch (error) { console.error("Scheduled NMS outage detection failed", error); }
      try {
        const transition = await runMonthEndCustomerInactivity(env.DB, new Date(event.scheduledTime));
        if (transition.mode === "verified_snapshot" && transition.checked > 0) {
          console.info("JupiterBD month-end inactive customer transitions", transition);
        }
      } catch (error) {
        console.error("JupiterBD month-end status transition failed; invoice and payment records remain unchanged",
          error instanceof Error ? error.message : String(error));
      }
      try {
        await runScheduledMonthlyBilling(env.DB, new Date(event.scheduledTime), env as Env & { ACTIVATION_BILLING_REVIEW?: string; AUTOMATIC_BILLING_LEGACY_START_PERIOD?: string });
      } catch (error) {
        console.error("Scheduled monthly billing failed", error);
      }
      try {
        await dispatchInvoiceNotificationQueue(env, 25);
      } catch (error) {
        console.error("Invoice notification dispatch failed", error);
      }
      ctx.waitUntil(dispatchInvoiceWhatsapp(env,6).catch(()=>console.error("WhatsApp invoice dispatch unavailable")));


      try {
        const result=await runCustomerSchedules(env,new Date(event.scheduledTime));
        if(result.checked)console.info("Customer package and Internet schedules",result);
      }catch(error){
        console.error("Customer schedule runner unavailable",error);
      }
      try {
        const result=await runScheduledAutoOff(env.DB,new Date(event.scheduledTime),enqueueMikrotikAgentCommand);
        if(result.queued||result.errors)console.info("Scheduled PPPoE OFF queue",result);
      }catch(error){
        console.error("Scheduled PPPoE OFF failed without changing billing",error);
      }
    }
  },
} satisfies ExportedHandler<Env>;


