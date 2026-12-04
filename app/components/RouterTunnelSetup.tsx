import {useEffect,useRef,useState,type FormEvent} from "react";
import {Link} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {tunnelProtocols,validateTunnelConfig,type OpenvpnCompatibility,type TunnelConfig,type TunnelProtocol,type TunnelReceipt,type TunnelListener} from "../lib/mikrotik-tunnel";
import "./router-tunnel-setup.css";
import type {RouterVpnNodeOption} from "../lib/vpn-node-routing.server";

type TunnelView={
  routerId:number;pool:{cidr:string;gateway:string;revision:number}|null;mayEdit:boolean;mayInstall:boolean;mayManagePool:boolean;identityConfirmed:boolean;routerOsVersion:string|null;ipBindingEnabled:boolean;
  nodeChoices?:{nodes:RouterVpnNodeOption[];nextCursor:string|null};selectedNodeId?:string|null;selectedNode?:RouterVpnNodeOption|null;defaultNodeId?:string|null;nodePoolManaged?:boolean;mayManageNodes?:boolean;
  provider:{available:boolean;protocols:TunnelProtocol[];reason:string|null;installerTrustReady:boolean;installerCaFingerprints:string[];
    listeners:(Omit<TunnelListener,"serverTrust">&{serverCaFingerprints:string[]})[]};
  profile:{revision:number;nodeId?:string|null;config:TunnelConfig;pool?:{cidr:string;gateway:string};address:string;publicKey:string;username:string;secretConfigured:boolean;
    state:"prepared"|"dispatching"|"server_ready"|"connected"|"unconfirmed"|"failed"|"retiring"|"retire_unconfirmed"|"retired";receipt:TunnelReceipt|null;retirement?:{checkedAt:string;code:string}|null;updatedAt:string}|null;
};
const protocolPorts:Record<TunnelProtocol,number>={wireguard:51820,l2tp:1701,sstp:443,openvpn:1194};
const states:Record<NonNullable<TunnelView["profile"]>["state"],string>={
  prepared:"Configuration saved",dispatching:"Server verification pending",server_ready:"Server ready · awaiting router",
  connected:"Connected",unconfirmed:"Connection unconfirmed",failed:"Server setup failed",
  retiring:"Server retirement pending",retire_unconfirmed:"Retirement unconfirmed · address reserved",retired:"Server peer retired · address released",
};
const blank=(routerId:number):TunnelConfig=>({protocol:"wireguard",endpoint:"",port:protocolPorts.wireguard,interfaceName:"erp-tunnel-"+routerId,
  managementCidrs:[],serverPublicKey:"",clientCertificate:"",keepalive:25});
const observedCompatibility=(version?:string|null):OpenvpnCompatibility|undefined=>version?.startsWith("6.")?"routeros6":version?.startsWith("7.")?"routeros7":undefined;

/** Credentials and installer tickets remain in this open dialog only. Closing
 * it or losing permission aborts requests and removes the displayed ticket. */
export function RouterTunnelSetup({routerId,routerName,routerOsVersion}:{routerId:number;routerName?:string;routerOsVersion?:string|null}){
  const {t}=useUiLanguage(),[view,setView]=useState<TunnelView|null>(null),[config,setConfig]=useState<TunnelConfig>(()=>blank(routerId));
  const [pool,setPool]=useState({cidr:"",gateway:""}),[networks,setNetworks]=useState("");
  const [busy,setBusy]=useState<string|null>("loading"),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [confirmRetire,setConfirmRetire]=useState(false);
  const ticket=useRef<{line:string;expires:number}|null>(null),[ticketRevision,setTicketRevision]=useState(0),[copied,setCopied]=useState(false);
  const profileForm=useRef<HTMLFormElement>(null),life=useRef({active:true,epoch:0,busy:false}),requests=useRef(new Set<AbortController>());
  const access=useRef({routerId,mayEdit:false,mayInstall:false});
  const endpoint="/api/mikrotik/tunnel?router_id="+routerId;
  const live=(epoch:number)=>life.current.active&&life.current.epoch===epoch;
  function clearTicket(render=true){
    if(ticket.current)ticket.current.line="";ticket.current=null;
    if(render&&life.current.active){setTicketRevision(v=>v+1);setCopied(false);}
  }
  function clearSecrets(){
    for(const name of ["password","ipsecSecret"]){const input=profileForm.current?.elements.namedItem(name);if(input instanceof HTMLInputElement)input.value="";}
  }
  async function call(operation?:string,input:Record<string,unknown>={},message=""){
    if(operation&&(access.current.routerId!==routerId||!access.current.mayEdit||operation==="installer"&&!access.current.mayInstall)){clearSecrets();clearTicket();setConfirmRetire(false);return;}
    if(life.current.busy)return;life.current.busy=true;setBusy(operation??"loading");setError("");setNotice("");clearTicket();setConfirmRetire(false);
    if(operation==="retire")clearSecrets();
    const epoch=life.current.epoch,controller=new AbortController();requests.current.add(controller);
    let parsed:{installer?:unknown}|null=null;
    try{
      const nodeQuery=!operation&&Object.hasOwn(input,"nodeId")?"&node_id="+encodeURIComponent(String(input.nodeId??"")):"";
      const cursorQuery=!operation&&typeof input.nodesCursor==="string"?"&nodes_cursor="+encodeURIComponent(input.nodesCursor):"";
      const response=await fetch(endpoint+nodeQuery+cursorQuery,{method:operation?"POST":"GET",credentials:"same-origin",cache:"no-store",signal:controller.signal,
        ...(operation?{headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,...input})}:{})});
      if(!live(epoch))return;
      if([401,403,404].includes(response.status)){access.current={routerId,mayEdit:false,mayInstall:false};clearSecrets();setView(null);clearTicket();throw Error("Tunnel access is unavailable. Sign in and reopen the selected router.");}
      const result=await response.json() as TunnelView & {success?:boolean;error?:string;installer?:{line:string;expires:number}};
      parsed=result;
      if(!live(epoch)){delete result.installer;return;}
      const succeeded=response.ok&&result.success===true;
      if(!succeeded&&(!result.provider||result.routerId!==routerId))throw Error(result.error??"Tunnel setup request failed.");
      if(result.routerId!==routerId||!result.provider||!Array.isArray(result.provider.protocols))throw Error("Tunnel response did not match the selected router.");
      if(input.nodesCursor){setView(current=>current&&result.nodeChoices?{...current,nodeChoices:{...result.nodeChoices,nodes:[...(current.nodeChoices?.nodes??[]).filter(old=>!result.nodeChoices!.nodes.some(item=>item.id===old.id)),...result.nodeChoices.nodes]}}:current);return;}
      const p=result.profile,receipt=p?.receipt;
      const next:TunnelView={routerId:result.routerId,pool:result.pool?{cidr:result.pool.cidr,gateway:result.pool.gateway,revision:result.pool.revision}:null,
        nodeChoices:result.nodeChoices,selectedNodeId:result.selectedNodeId??null,selectedNode:result.selectedNode??null,defaultNodeId:result.defaultNodeId??null,nodePoolManaged:result.nodePoolManaged===true,mayManageNodes:result.mayManageNodes===true,
        mayEdit:result.mayEdit===true,mayInstall:result.mayEdit===true&&result.mayInstall===true,mayManagePool:result.mayEdit===true&&result.mayManagePool===true,identityConfirmed:result.identityConfirmed,
        routerOsVersion:result.routerOsVersion,ipBindingEnabled:result.ipBindingEnabled===true,provider:{available:result.provider.available,protocols:[...result.provider.protocols],reason:result.provider.reason,
          installerTrustReady:result.provider.installerTrustReady===true,installerCaFingerprints:result.provider.installerCaFingerprints??[],
          listeners:(result.provider.listeners??[]).map(item=>({protocol:item.protocol,endpoint:item.endpoint,port:item.port,serverPublicKey:item.serverPublicKey,
            openvpnCompatibility:item.openvpnCompatibility,auth:item.auth,allowPasswordTls:item.allowPasswordTls,serverCaFingerprints:item.serverCaFingerprints??[]}))},
        profile:p&&result.pool?{revision:p.revision,nodeId:p.nodeId??null,config:validateTunnelConfig(p.config,p.pool??result.pool),pool:p.pool,address:p.address,publicKey:p.publicKey,username:p.username,secretConfigured:p.secretConfigured,
          state:p.state,updatedAt:p.updatedAt,receipt:receipt?{tenantId:receipt.tenantId,routerId:receipt.routerId,generation:receipt.generation,address:receipt.address,protocol:receipt.protocol,
            state:receipt.state,checkedAt:receipt.checkedAt,code:receipt.code,transports:[...receipt.transports]}:null,
          retirement:p.state==="retired"&&p.retirement?{checkedAt:p.retirement.checkedAt,code:p.retirement.code}:null}:null};
      access.current={routerId,mayEdit:next.mayEdit,mayInstall:next.mayInstall};
      if(!next.mayEdit)clearSecrets();
      setView(next);setPool({cidr:next.pool?.cidr??"",gateway:next.pool?.gateway??""});
      const base=next.profile?.config??blank(routerId),listener=(!next.profile||next.profile.state==="retired"&&next.profile.nodeId!==next.selectedNodeId)&&next.selectedNodeId?next.provider.listeners.find(item=>item.protocol===base.protocol):null;
      const c=listener?{...base,endpoint:listener.endpoint,port:listener.port,serverPublicKey:listener.serverPublicKey??""}:base;
      setConfig(c.protocol==="openvpn"?{...c,openvpnCompatibility:c.openvpnCompatibility??observedCompatibility(next.routerOsVersion)}:c);
      setNetworks(next.profile?.state==="retired"&&next.profile.pool?.cidr!==next.pool?.cidr?next.pool?.cidr??"":c.managementCidrs.join("\n")||next.pool?.cidr||"");
      if(succeeded&&next.mayInstall&&result.installer&&typeof result.installer.line==="string"&&result.installer.line.length<=24576&&result.installer.expires>Date.now()){
        ticket.current={line:result.installer.line,expires:result.installer.expires};setTicketRevision(v=>v+1);
      }
      delete result.installer;
      if(!succeeded)throw Error(result.error??"Tunnel setup request failed.");
      if(operation==="save")clearSecrets();setNotice(message);
    }catch(e){if(live(epoch)&&!controller.signal.aborted)setError(e instanceof Error?e.message:"Tunnel setup unavailable.");}
    finally{if(parsed)delete parsed.installer;requests.current.delete(controller);if(live(epoch)){life.current.busy=false;setBusy(null);}}
  }
  useEffect(()=>{
    life.current.active=true;life.current.epoch++;life.current.busy=false;access.current={routerId,mayEdit:false,mayInstall:false};setView(null);setConfig(blank(routerId));setConfirmRetire(false);clearTicket();void call();
    return ()=>{life.current.active=false;life.current.epoch++;life.current.busy=false;access.current={routerId,mayEdit:false,mayInstall:false};for(const r of requests.current)r.abort();requests.current.clear();clearSecrets();clearTicket(false);};
  },[routerId]);
  useEffect(()=>{if(!ticket.current)return;const timer=setTimeout(()=>{clearTicket();setNotice(t("The installer ticket expired. Generate a new one after verifying the server."));},Math.max(0,ticket.current.expires-Date.now()));return ()=>clearTimeout(timer);},[ticketRevision]);
  const receiptAt=view?.profile?.receipt?.checkedAt;
  useEffect(()=>{
    if(!receiptAt)return;
    const deadline=Date.parse(receiptAt)+90000;if(!Number.isFinite(deadline))return;
    const timer=setTimeout(()=>setView(current=>current?.profile?.receipt?.checkedAt===receiptAt?{...current,profile:{...current.profile,
      state:current.profile.state==="connected"?"unconfirmed":current.profile.state,receipt:null}}:current),Math.max(0,deadline-Date.now()));
    return ()=>clearTimeout(timer);
  },[receiptAt]);
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!view)return;
    const form=new FormData(event.currentTarget),s=(key:string)=>String(form.get(key)??"");
    await call("save",{revision:view.profile?.revision??0,poolRevision:view.pool?.revision??0,
      ...(view.nodeChoices?{nodeId:view.selectedNodeId??null}:{}),
      config:{...config,serverPublicKey:config.protocol==="wireguard"?config.serverPublicKey:"",clientCertificate:["sstp","openvpn"].includes(config.protocol)?config.clientCertificate:"",
        managementCidrs:networks.split(/[\n,]+/).map(v=>v.trim()).filter(Boolean)},
      ...(config.protocol!=="wireguard"?{username:s("username"),password:s("password")}:{ }),...(config.protocol==="l2tp"?{ipsecSecret:s("ipsecSecret")}:{})},
    t("Configuration saved and a private address reserved. Server activation is verified separately."));
  }
  function changeProtocol(protocol:TunnelProtocol){
    setConfig(c=>{const {openvpnCompatibility,...other}=c,listener=view?.selectedNodeId?view.provider.listeners.find(item=>item.protocol===protocol):null;return {...other,protocol,port:listener?.port??(c.port===protocolPorts[c.protocol]?protocolPorts[protocol]:c.port),
      ...(listener?{endpoint:listener.endpoint,...(protocol==="wireguard"?{serverPublicKey:listener.serverPublicKey??""}:{})}:{}),
      ...(protocol==="openvpn"?{openvpnCompatibility:openvpnCompatibility??observedCompatibility(view?.routerOsVersion)}:{})};});clearSecrets();clearTicket();
  }
  const p=view?.profile,canPrepare=!!view?.provider.available&&view.provider.protocols.includes(config.protocol),profileEditable=!p||["prepared","retired"].includes(p.state);
  const approved=view?.provider.listeners.find(item=>item.protocol===config.protocol);
  const retiring=p?.state==="retiring"||p?.state==="retire_unconfirmed";
  const version=view?.routerOsVersion||routerOsVersion;
  const command=view?.routerId===routerId&&view.mayInstall?ticket.current:null;
  return <section className="router-tunnel-setup" data-section-key="network-router-tunnel-setup" aria-label={t("VPN / Tunnel Setup")}>
    <header className="router-tunnel-heading"><div><span className="router-tunnel-eyebrow">{t("PRIVATE MANAGEMENT")}</span><h3>{t("VPN / Tunnel Setup")}</h3><p>{routerName||t("Router")} · {t("Router ID")} {routerId}{version?" · RouterOS "+version:""}</p></div>
      <span className="router-tunnel-state" data-state={p?.state??"prepared"}>{t(p?states[p.state]:"Not configured")}</span></header>
    <ol className="router-tunnel-steps" aria-label={t("Setup steps")}><li data-complete={!!view?.pool}><b>1</b>{t("Private pool")}</li><li data-complete={!!p}><b>2</b>{t("Server & protocol")}</li><li data-complete={!!p?.receipt&&["server_ready","connected"].includes(p.receipt.state)}><b>3</b>{t("Verify & connect")}</li></ol>
    {error&&<div role="alert" className="router-tunnel-alert" data-kind="error">{t(error)}</div>}
    {notice&&<div role="status" className="router-tunnel-alert" data-kind="success">{notice}</div>}
    {busy==="loading"&&!view?<p className="router-tunnel-loading" role="status"><span className="router-tunnel-spinner"/>{t("Loading tunnel settings…")}</p>:!view?<button type="button" onClick={()=>void call()} data-menu-key="network-tunnel-retry">{t("Reload settings")}</button>:<>
      {view.nodeChoices&&<section className="router-tunnel-pool" data-section-key="router-tunnel-vpn-node"><label>{t("VPN node")}<select className="w-full min-w-0" data-field-key="tunnel-vpn-node" value={view.selectedNodeId??""} disabled={!!busy||!view.mayEdit||!!p&&p.state!=="retired"} onChange={e=>{clearSecrets();clearTicket();void call(undefined,{nodeId:e.target.value||null});}}>
        <option value="">{t("Existing installation backend")}</option>
        {view.selectedNode&&!view.nodeChoices.nodes.some(item=>item.id===view.selectedNode!.id)&&<option value={view.selectedNode.id}>{view.selectedNode.name}</option>}
        {view.nodeChoices.nodes.map(item=><option key={item.id} value={item.id} disabled={item.lifecycle!=="active"}>{item.name}{view.defaultNodeId===item.id?" · "+t("Default for new tunnels"):""}{item.lifecycle!=="active"?" · "+t(item.lifecycle):""}</option>)}
      </select></label><p className="router-tunnel-help">{t("The saved node stays attached to this tunnel. Changing the default affects new tunnels only.")}</p>
        {view.nodeChoices.nextCursor&&<button type="button" disabled={!!busy} data-menu-key="network-tunnel-more-nodes" onClick={()=>void call(undefined,{nodesCursor:view.nodeChoices!.nextCursor,nodeId:view.selectedNodeId??null})}>{t("Load more VPN nodes")}</button>}
        {view.mayManageNodes&&<Link to="/network/vpn-nodes" data-menu-key="network-tunnel-manage-nodes">{t("Manage VPN nodes")}</Link>}
      </section>}
      {!view.provider.available&&<div className="router-tunnel-alert" data-kind="setup"><strong>{t("VPN server setup required")}</strong><p>{t(view.provider.reason??"A verified VPN server is not available.")}</p><p>{t("Save the pool and router settings here. Connect scripts become available after the matching server peer is verified.")} <Link to="/network/collector/ubuntu">{t("Backend setup")}</Link></p></div>}
      {view.provider.available&&!view.provider.installerTrustReady&&<div className="router-tunnel-alert" data-kind="setup"><strong>{t("Public certificate enrollment required")}</strong><p>{t("The approved server needs the current public certificate chain and CA for this ERP hostname. Connect commands become available after that enrollment is verified; no ERP private key is needed.")}</p></div>}
      <details className="router-tunnel-pool" open={!view.pool||undefined}><summary>{t("Private address pool")}{view.pool&&<span>{view.pool.cidr} · {t("Gateway")} {view.pool.gateway}</span>}</summary>
        {view.nodePoolManaged?<p className="router-tunnel-help">{t("This private pool comes from the selected VPN node. Router addresses are assigned automatically from that pool.")}</p>:view.mayEdit&&<form onSubmit={e=>{e.preventDefault();void call("save_pool",{pool,revision:view.pool?.revision??0,...(view.nodeChoices?{nodeId:view.selectedNodeId??null}:{})},t("Private pool saved. Addresses will be reserved automatically."));}}>
          <fieldset disabled={!!busy||!view.mayManagePool}><div className="router-tunnel-fields"><label>{t("Private IPv4 pool")}<input data-field-key="tunnel-pool-cidr" value={pool.cidr} onChange={e=>setPool({...pool,cidr:e.target.value})} placeholder="10.10.1.0/24" required autoComplete="off"/></label>
            <label>{t("Server tunnel gateway")}<input data-field-key="tunnel-pool-gateway" value={pool.gateway} onChange={e=>setPool({...pool,gateway:e.target.value})} placeholder="10.10.1.1" required autoComplete="off"/></label></div>
            {view.mayManagePool&&<button type="submit" data-menu-key="network-tunnel-save-pool">{busy==="save_pool"?<><span className="router-tunnel-spinner"/>{t("Saving…")}</>:t("Save private pool")}</button>}
          </fieldset><p className="router-tunnel-help">{t("The example is optional. Choose an unused private subnet for this installation; existing reservations remain protected.")}</p>
        </form>}</details>
      {view.mayEdit&&<form ref={profileForm} onSubmit={save}><fieldset disabled={!!busy||!profileEditable}>
        <div className="router-tunnel-fields"><label>{t("Tunnel protocol")}<select data-field-key="tunnel-protocol" value={config.protocol} onChange={e=>changeProtocol(e.target.value as TunnelProtocol)}>{Object.entries(tunnelProtocols).map(([key,label])=><option key={key} value={key}>{t(label)}</option>)}</select></label>
          <label>{t("Router interface name")}<input data-field-key="tunnel-interface" value={config.interfaceName} onChange={e=>setConfig({...config,interfaceName:e.target.value})} required maxLength={31}/></label>
          <label>{t("VPN server hostname / IP")}<input data-field-key="tunnel-endpoint" value={config.endpoint} onChange={e=>setConfig({...config,endpoint:e.target.value.trim()})} required maxLength={253} autoComplete="off"/></label>
          <label>{t("Server port")}<input data-field-key="tunnel-port" type="number" min={1} max={65535} value={config.port} onChange={e=>setConfig({...config,port:Number(e.target.value)})} required/></label>
          {config.protocol==="openvpn"&&<label className="router-tunnel-span">{t("OpenVPN RouterOS compatibility")}<select data-field-key="tunnel-openvpn-compatibility" value={config.openvpnCompatibility??""} required onChange={e=>setConfig({...config,openvpnCompatibility:e.target.value as OpenvpnCompatibility})}>
            <option value="" disabled>{t("Select the OpenVPN compatibility profile")}</option><option value="routeros6">{t("Legacy compatibility · RouterOS v6 & v7 · TCP / SHA1")}</option><option value="routeros7">{t("Modern · RouterOS v7 · TCP / SHA256")}</option>
          </select><small>{t("Legacy compatibility is an explicit SHA1 HMAC choice for a mixed v6/v7 listener. Modern profiles keep SHA256. This choice does not confirm the router's version or connection.")}</small></label>}
          {config.protocol==="wireguard"?<><label className="router-tunnel-span">{t("WireGuard server public key")}<input data-field-key="tunnel-server-key" value={config.serverPublicKey} onChange={e=>setConfig({...config,serverPublicKey:e.target.value.trim()})} required maxLength={44} autoComplete="off"/></label>
            <label>{t("NAT keepalive · seconds")}<input data-field-key="tunnel-keepalive" type="number" min={0} max={3600} value={config.keepalive} onChange={e=>setConfig({...config,keepalive:Number(e.target.value)})}/></label></>:<>
            <label>{t("Tunnel account")}<input name="username" data-field-key="tunnel-username" key={p?.username??"new"} defaultValue={p?.username??""} maxLength={config.protocol==="openvpn"?27:128}
              pattern={"[A-Za-z0-9][A-Za-z0-9_.@\\-]{0,"+(config.protocol==="openvpn"?26:127)+"}"} title={t("Start with a letter or number; use letters, numbers, '.', '_', '@' or '-'.")} autoComplete="off" placeholder={t("Auto-create if blank")}/></label>
            <label>{t("Tunnel password")}<input name="password" data-field-key="tunnel-password" type="password" maxLength={config.protocol==="openvpn"?233:256} autoComplete="new-password" placeholder={t(p?.secretConfigured?"Keep encrypted password":"Generate securely if blank")}/></label>
            {config.protocol==="l2tp"&&<label className="router-tunnel-span">{t("IPsec shared secret · optional")}<input name="ipsecSecret" data-field-key="tunnel-ipsec-secret" type="password" maxLength={256} autoComplete="new-password" placeholder={t(p?.secretConfigured?"Keep encrypted secret":"Enroll from the approved server if blank")}/><small>{t("A new blank secret is enrolled securely from the approved server and encrypted for this router generation. It is never shown in this workspace. You can still enter the server's existing shared secret.")}</small></label>}
            {["sstp","openvpn"].includes(config.protocol)&&<label className="router-tunnel-span">{t("Existing RouterOS client certificate · optional")}<input data-field-key="tunnel-certificate" value={config.clientCertificate} onChange={e=>setConfig({...config,clientCertificate:e.target.value})} maxLength={64}/>
              {config.protocol==="openvpn"&&<small>{t("Leave blank for password authentication over verified server TLS when enabled by the approved server. Selecting a certificate keeps the server's client certificate requirements.")}</small>}</label>}
          </>}
          <label className="router-tunnel-span">{t("Private management networks · one CIDR per line")}<textarea data-field-key="tunnel-management-networks" rows={2} required value={networks} onChange={e=>setNetworks(e.target.value)} maxLength={256}/></label>
        </div>
        {approved&&<div className="router-tunnel-alert" data-kind="setup" data-field-key="tunnel-approved-listener"><strong>{t("Verified server settings")}</strong><p>{approved.endpoint}:{approved.port}{approved.auth?" · TCP / "+approved.auth:""}</p>
          {approved.openvpnCompatibility&&<p>{t(approved.openvpnCompatibility==="routeros6"?"This listener accepts the explicit legacy SHA1 profile on RouterOS v6 or v7.":"This listener accepts the modern SHA256 profile on RouterOS v7.")}</p>}
          <button type="button" data-menu-key="network-tunnel-approved-settings" onClick={()=>setConfig(c=>({...c,endpoint:approved.endpoint,port:approved.port,...(c.protocol==="wireguard"?{serverPublicKey:approved.serverPublicKey??""}:{})}))}>{t("Use approved endpoint & public key")}</button>
          {!!approved.serverCaFingerprints.length&&<p>{t("Approved server CA SHA256")}: {approved.serverCaFingerprints.join(" · ")}</p>}
        </div>}
        <p className="router-tunnel-help">{config.protocol==="wireguard"?t("Client keys are generated securely. WireGuard requires RouterOS v7."):config.protocol==="l2tp"?t("L2TP uses IPsec encryption. Some L2TP/IPsec servers cannot handle several routers behind the same NAT; choose WireGuard, SSTP or OpenVPN for that topology."):t("The connect command installs the approved public CAs and verifies their fingerprints. TLS and hostname verification stay enabled. Any client certificate you select must already be installed on the router.")}</p>
        <button type="submit" data-menu-key="network-tunnel-save" disabled={!view.pool}>{busy==="save"?<><span className="router-tunnel-spinner"/>{t("Saving…")}</>:t(p?"Save configuration":"Save & reserve tunnel IP")}</button>
      </fieldset></form>}
      {p&&<section className="router-tunnel-result" aria-label={t("Tunnel verification")}>
        <dl><div><dt>{t(p.state==="retired"?"Released tunnel IP":"Reserved tunnel IP")}</dt><dd>{p.address}</dd></div><div><dt>{t("Optional IP binding")}</dt><dd>{t(view.ipBindingEnabled?"Enabled in Modes & Priorities":"Open by default")}</dd></div><div><dt>{t("Router identity")}</dt><dd>{t(view.identityConfirmed?"Confirmed":"Not confirmed yet")}</dd></div></dl>
        {p.publicKey&&<label>{t("Router WireGuard public key")}<input readOnly value={p.publicKey} onFocus={e=>e.currentTarget.select()}/></label>}
        {view.mayEdit&&p.state!=="retired"&&<div className="router-tunnel-actions"><button type="button" data-menu-key="network-tunnel-prepare" disabled={!!busy||!canPrepare||!["prepared","failed"].includes(p.state)} onClick={()=>void call("prepare",{revision:p.revision},t("The VPN server returned a verified provisioning receipt."))}>{busy==="prepare"?<><span className="router-tunnel-spinner"/>{t("Preparing…")}</>:t("Prepare server peer")}</button>
          <button type="button" data-menu-key="network-tunnel-status" disabled={!!busy||!view.provider.available} onClick={()=>void call("status",{revision:p.revision},t("VPN status refreshed from the server."))}>{busy==="status"?<><span className="router-tunnel-spinner"/>{t("Checking…")}</>:t(retiring?"Verify retirement":"Verify connection")}</button>
          {view.mayInstall&&!retiring&&<button type="button" data-menu-key="network-tunnel-installer" disabled={!!busy||!view.provider.installerTrustReady||!p.receipt||!["server_ready","connected"].includes(p.receipt.state)} onClick={()=>void call("installer",{revision:p.revision})}>{busy==="installer"?<><span className="router-tunnel-spinner"/>{t("Generating…")}</>:t("Generate 1-Line Connect")}</button>}
          <button type="button" data-menu-key="network-tunnel-retire" disabled={!!busy||!view.provider.available} onClick={()=>{clearSecrets();clearTicket();setConfirmRetire(true);}}>{busy==="retire"?<><span className="router-tunnel-spinner"/>{t("Retiring…")}</>:t("Retire server peer")}</button></div>}
        {confirmRetire&&view.mayEdit&&p.state!=="retired"&&<div className="router-tunnel-alert" data-kind="error" role="group" aria-label={t("Retire tunnel confirmation")}>
          <strong>{t("Disconnect this VPN tunnel?")}</strong><p>{routerName||t("Router")} · {p.address} · {t(tunnelProtocols[p.config.protocol])}</p>
          <p>{t("Retiring this server peer disconnects the tunnel and immediately invalidates its installer tickets. The private address stays reserved until the server verifies that this exact peer is absent. You can then save a new protocol and configuration with fresh credentials.")}</p>
          <div className="router-tunnel-actions"><button type="button" data-menu-key="network-tunnel-retire-confirm" disabled={!!busy} onClick={()=>void call("retire",{revision:p.revision,confirmDisconnect:true},t("The server verified retirement and released this tunnel address. You can now save a new configuration."))}>{t("Confirm disconnect & retire")}</button><button type="button" data-menu-key="network-tunnel-retire-cancel" disabled={!!busy} onClick={()=>setConfirmRetire(false)}>{t("Cancel")}</button></div>
        </div>}
        {p.receipt&&<p className="router-tunnel-help">{t("Verified receipt")}: {p.receipt.code} · <time dateTime={p.receipt.checkedAt}>{new Date(p.receipt.checkedAt).toLocaleString()}</time>{p.receipt.transports.length?" · "+p.receipt.transports.map(v=>({api:"API",api_ssl:"API-SSL",direct_rest:"HTTPS/REST",snmp:"SNMP read-only"}[v])).join(" / "):""}</p>}
        {p.retirement&&<p className="router-tunnel-help">{t("Server absence verified")}: <time dateTime={p.retirement.checkedAt}>{new Date(p.retirement.checkedAt).toLocaleString()}</time>. {t("The old address has been released. Saving reserves an available address and generates fresh credentials.")}</p>}
        {!profileEditable&&<p className="router-tunnel-help">{t(retiring?"Retirement is unconfirmed. Keep the reserved address and use Verify retirement to reconcile the server's observation.":"Retire the existing server peer before replacing this configuration.")}</p>}
        <p className="router-tunnel-help">{t("A reserved address is not a live connection. API, API-SSL, HTTPS/REST and read-only SNMP use your configured reachable endpoints and saved Modes & Priorities.")}</p>
        {!view.identityConfirmed&&<p className="router-tunnel-help">{t("The scoped connect command works behind NAT without Router Agent or a reachable public IP. After the tunnel connects, Test Connection can confirm this router's hardware identity.")}</p>}
      </section>}
      {command&&<section className="router-tunnel-installer"><h4>{t("1-Line MikroTik Tunnel Connect")}</h4><p>{t("Run once on this router. The single-use HTTPS ticket expires at")} <time>{new Date(command.expires).toLocaleTimeString()}</time>.</p><textarea readOnly rows={4} value={command.line} onFocus={e=>e.currentTarget.select()} aria-label={t("Tunnel connect command")}/><div className="router-tunnel-actions"><button type="button" data-menu-key="network-tunnel-copy" onClick={()=>{const epoch=life.current.epoch;void navigator.clipboard.writeText(command.line).then(()=>{if(live(epoch)&&ticket.current===command)setCopied(true);}).catch(()=>{if(live(epoch))setError(t("Select the command and copy it."));});}}>{t(copied?"Copied":"Copy command")}</button><button type="button" onClick={()=>clearTicket()}>{t("Hide command")}</button></div></section>}
    </>}
  </section>;
}
