import {useEffect,useRef,useState, type FormEvent} from "react";
import {useUiLanguage} from "../lib/use-ui-language";

const bootstrap = `import hashlib,json,os,subprocess,tempfile,urllib.request
class LocalOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None
path="/run/erp-collector-ticket.json"
with open(path,encoding="utf-8") as source:
    cfg=json.load(source)
try:
    request=urllib.request.Request(cfg["endpoint"],method="POST",data=b"",headers={"Authorization":"Bearer "+cfg["ticket"]})
    with urllib.request.build_opener(LocalOnly()).open(request,timeout=30) as response:
        script=response.read(2097153)
    if len(script)>2097152 or hashlib.sha256(script).hexdigest()!=cfg["sha"]:
        raise ValueError("Collector installer checksum mismatch")
    with tempfile.NamedTemporaryFile(dir="/run") as f:
        f.write(script)
        f.flush()
        subprocess.run(["/bin/bash",f.name],check=True)
    node=cfg.get("node")
    if node:
        with urllib.request.build_opener(LocalOnly()).open(cfg["origin"]+"/downloads/collector-node.py",timeout=30) as response:
            agent=response.read(1048577)
        if len(agent)>1048576 or hashlib.sha256(agent).hexdigest()!=node["installer_sha256"]:
            raise ValueError("Node installer checksum mismatch")
        with tempfile.NamedTemporaryFile(dir="/run") as f:
            f.write(agent)
            f.flush()
            subprocess.run(["/usr/bin/python3","-I",f.name,"--install",cfg["origin"],node["id"],"--token-stdin"],input=(node["enrollment"]+chr(10)).encode(),check=True)
finally:
    os.unlink(path)
`;

type Tunnel={config:string;peer:string};
export async function wireGuardPeer(f:FormData):Promise<Tunnel>{
  const val=(k:string)=>String(f.get(k)??"").trim();
  const iface=val("interface"),key=val("routerKey"),host=val("endpoint"),port=Number(val("port")),ip=val("address");
  const parts=ip.split(".").map(Number);
  if(!/^[A-Za-z0-9_-]{1,15}$/.test(iface)||!/^[A-Za-z0-9+/]{43}=$/.test(key)||! /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(host)
    ||!Number.isInteger(port)||port<1||port>65535||parts.length!==4||parts.join(".")!==ip||parts.some(n=>!Number.isInteger(n)||n<0||n>255)
    ||!(parts[0]===10||parts[0]===192&&parts[1]===168||parts[0]===172&&parts[1]>=16&&parts[1]<=31||parts[0]===100&&parts[1]>=64&&parts[1]<=127))
    throw Error("Check the router interface, public key, endpoint and private collector address.");
  const pair=await crypto.subtle.generateKey({name:"X25519"},true,["deriveBits"]) as CryptoKeyPair;
  const jwk=await crypto.subtle.exportKey("jwk",pair.privateKey);
  const base64=(v:string)=>v.replace(/-/g,"+").replace(/_/g,"/")+"=";
  const cidr=val("network");
  if(!/^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(cidr))throw Error("Enter a private management CIDR.");
  const publicKey=base64(jwk.x!);
  return {config:`[Interface]\nAddress = ${ip}/32\nPrivateKey = ${base64(jwk.d!)}\n[Peer]\nPublicKey = ${key}\nEndpoint = ${host}:${port}\nAllowedIPs = ${cidr}\nPersistentKeepalive = 25\n`,
    peer:`:if ([:len [/interface/wireguard/peers find where public-key="${publicKey}"]] = 0) do={ /interface/wireguard/peers add interface="${iface}" public-key="${publicKey}" allowed-address="${ip}/32" }`};
}

type NodeEnrollment={id:string;enrollment?:string;installer_sha256?:string;enrollment_expires_at?:number};
export function cloudConfig(origin:string,ticket:string,sha:string,tunnel:Tunnel|null,node?:NodeEnrollment,networks:string[]=[]){
  if(new URL(origin).origin!==origin||!origin.startsWith("https://")||![ticket,sha].every(s=>/^[0-9a-f]{64}$/.test(s)))throw Error("Invalid setup ticket.");
  if(node&&(!/^[a-f0-9-]{36}$/.test(node.id)||![node.enrollment,node.installer_sha256].every(v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v))))throw Error("Invalid node enrollment.");
  const file=(path:string,content:string)=>({path,owner:"root:root",permissions:"0600",content});
  const files=[file("/run/erp-collector-ticket.json",JSON.stringify({ticket,sha,origin,node,endpoint:origin+"/api/nms/agent-config?collector=bootstrap"})),file("/run/erp-collector-setup.py",bootstrap)];
  // Reuse the CIDRs already validated by the installation bootstrap endpoint.
  // This public, root-owned policy contains no enrollment or SNMP credential.
  if(node)files.push({...file("/etc/jupiter-collector-node/policy.json",JSON.stringify({diagnostic_networks:networks,slots:[],allow_public_snmp_v3:false})),permissions:"0644"});
  if(tunnel)files.push(file("/etc/wireguard/erp-collector.conf",tunnel.config));
  const commands=[...(tunnel?[["systemctl","enable","--now","wg-quick@erp-collector"]]:[]),["python3","-I","/run/erp-collector-setup.py"]];
  return "#cloud-config\npackages: "+JSON.stringify(["snmp",...(tunnel?["wireguard-tools"]:[]),...(node?["policykit-1"]:[])])+"\nwrite_files: "+JSON.stringify(files)+"\nruncmd: "+JSON.stringify(commands)+"\n";
}

export function CollectorSetupGuide({pops,enroll}:{pops:{id:number;name:string}[];enroll:(name:string,pop:number)=>Promise<NodeEnrollment>}){
  const {t}=useUiLanguage(),[tunnel,setTunnel]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [guide,setGuide]=useState<{cloud:string;peer?:string;expires:number;tenant:string}|null>(null);
  const active=useRef(true),locked=useRef(false),opened=useRef(false);
  useEffect(()=>{active.current=true;return ()=>{active.current=false}},[]);
  useEffect(()=>{if(!guide)return;const timer=setTimeout(()=>setGuide(null),Math.max(0,guide.expires-Date.now()));return ()=>clearTimeout(timer)},[guide]);
  async function generate(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(locked.current)return;locked.current=true;setBusy(true);setGuide(null);setError("");
    try{
      const f=new FormData(event.currentTarget),peer=tunnel?await wireGuardPeer(f):null;
      if(f.get("pop")&&!String(f.get("node")??"").trim())throw Error("Enter a node name.");
      const r=await fetch("/api/nms",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"oracle_sync_bootstrap",private_networks:[String(f.get("network")).trim()]})});
      const v=await r.json() as {success?:boolean;error?:string;ticket:string;sha:string;expires:number;tenant:string};if(!r.ok||!v.success)throw Error(v.error??"Setup unavailable");
      const pop=Number(f.get("pop")),node=pop?await enroll(String(f.get("node")).trim(),pop):undefined;
      if(active.current&&opened.current)setGuide({cloud:cloudConfig(location.origin,v.ticket,v.sha,peer,node,[String(f.get("network")).trim()]),peer:peer?.peer,expires:node?Math.min(v.expires,node.enrollment_expires_at??Date.now()+600000):v.expires,tenant:v.tenant});
    }catch(e){if(active.current)setError(e instanceof Error?e.message:"Setup unavailable")}finally{locked.current=false;if(active.current)setBusy(false)}
  }
  const output=(name:string,value:string)=><label>{t(name)}<textarea readOnly rows={4} value={value} onFocus={e=>e.currentTarget.select()}/><button type="button" onClick={()=>void navigator.clipboard.writeText(value).catch(()=>setError(t("Select the text and copy it.")))}>{t("Copy")} {t(name)}</button></label>;
  return <details data-section-key="isp-collector-setup" onToggle={e=>{opened.current=e.currentTarget.open;if(!opened.current)setGuide(null)}}>
    <summary>{t("One-Click ISP Collector Setup / Tunnel Guide")}</summary>
    <form onSubmit={generate}><fieldset disabled={busy}><label>{t("Private management network (CIDR)")}<input name="network" required/></label>
    {pops.length>0&&<><label>{t("VPS controls for POP")}<select name="pop"><option value="">{t("Polling only")}</option>{pops.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>{t("Node name")}<input name="node" maxLength={64}/></label></>}
    <label><input type="checkbox" checked={tunnel} onChange={e=>setTunnel(e.target.checked)}/>{t("Connect via an existing MikroTik WireGuard interface")}</label>
    {tunnel&&<>{[["interface","MikroTik WireGuard interface"],["routerKey","MikroTik public key"],["endpoint","MikroTik endpoint host"],["port","WireGuard UDP port"],["address","Collector tunnel IPv4"]].map(([k,label])=><label key={k}>{t(label)}<input name={k} required type={k==="port"?"number":"text"}/></label>)}</>}
    <button data-menu-key="generate-collector-setup">{t("Generate ISP setup")}</button></fieldset></form>
    {error&&<p role="alert">{t(error)}</p>}{guide&&<div><p>{guide.tenant} · {t("Setup ticket expires")} <time>{new Date(guide.expires).toLocaleString()}</time></p>
    {guide.peer&&<>{output("MikroTik peer",guide.peer)}<p>{t("Apply the peer in WinBox. Allow the collector tunnel address to reach the device management UDP port through the existing firewall.")}</p></>}
    <p>{t("Paste the private Ubuntu configuration into the new VM’s cloud-init user data before first boot. Return here to see its heartbeat.")}</p>
    {output("Ubuntu cloud-init",guide.cloud)}<button onClick={()=>setGuide(null)}>{t("Hide configuration")}</button></div>}
  </details>;
}
