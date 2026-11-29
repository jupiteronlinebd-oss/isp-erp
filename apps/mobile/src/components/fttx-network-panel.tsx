import {useRef,useState,type ReactNode} from "react";
import {Pressable,ScrollView,Text,TextInput,View,useColorScheme} from "react-native";
import {apiRequest,ERP_ORIGIN,type MobileIdentity} from "@/lib/api";
import {isStaffAdministrator,hasStaffPermission} from "@/lib/staff-modules";
type Row=Record<string,unknown>;
const obj=(v:unknown):Row=>v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
const rows=(v:unknown):Row[]=>Array.isArray(v)?v.map(obj):[];
const show=(v:unknown)=>typeof v==="string"&&v.trim()?v:typeof v==="number"&&Number.isFinite(v)?String(v):"Unknown";
const views=["Monitor","Map","Diagram","Trace","Ops"] as const;
export function FttxNetworkPanel({data,identity}:{data:Row|null;identity:MobileIdentity}){
 const dark=useColorScheme()==="dark",fg=dark?"#f1f5f9":"#1e293b",bg=dark?"#1e293b":"#ffffff";
 const [view,setView]=useState<typeof views[number]>("Monitor"),[scope,setScope]=useState(""),[query,setQuery]=useState(""),[result,setResult]=useState<Row>({}),[error,setError]=useState(""),[busy,setBusy]=useState(false),[expanded,setExpanded]=useState<string[]>([]),[lab,setLab]=useState("LOS"),[name,setName]=useState(""),[subtitle,setSubtitle]=useState(""),[logo,setLogo]=useState("");
 const serial=useRef(0);
 const devices=rows(data?.devices),scopes=[...new Set(devices.filter(d=>Number(d.branch_id)>0&&Number(d.pop_id)>0).map(d=>String(d.branch_id)+":"+String(d.pop_id)))],valid=scopes.includes(scope),[branch,pop]=scope.split(":");
 const clear=()=>{serial.current++;setResult({});setError("");setBusy(false);setExpanded([]);};
 const safeOrigin=()=>{const configured=(process.env.EXPO_PUBLIC_ERP_ORIGIN||"").replace(/\/$/,"");try{const u=new URL(configured);return u.protocol==="https:"&&u.origin===configured&&configured===ERP_ORIGIN;}catch{return false;}};
 async function request(kind:string,save=false){
  if(!valid||busy)return;
  if(!safeOrigin()){setError("Verified installation origin required for FTTX requests.");return;}
  const token=++serial.current;setBusy(true);setResult({});setError("");
  try{const q=new URLSearchParams({view:kind,branch_id:branch,pop_id:pop});if(kind==="fttx_trace")q.set("username",query.trim());
   const response=await apiRequest("/api/nms?"+q,save?{method:"POST",body:JSON.stringify({operation:"save_fttx_branding",appName:name.trim()||null,subtitle:subtitle.trim()||null,logoAsset:logo.trim()||null})}:{});
   const payload=obj(await response.json());if(!response.ok||payload.success!==true)throw Error(show(payload.error));if(serial.current!==token)return;setResult(payload);
   if(kind==="fttx_branding"){const b=obj(payload.branding);setName(typeof b.appName==="string"?b.appName:"");setSubtitle(typeof b.subtitle==="string"?b.subtitle:"");setLogo(typeof b.logoAsset==="string"?b.logoAsset:"");}
  }catch(e){if(serial.current===token)setError(e instanceof Error?e.message:"Request failed");}finally{if(serial.current===token)setBusy(false);}
 }
 const text=(s:string)=><Text style={{color:fg}}>{s}</Text>;
 const button=(label:string,action:()=>void,disabled=false)=><Pressable accessibilityRole="button" disabled={disabled} onPress={action} style={{padding:10,borderWidth:1,borderColor:dark?"#64748b":"#94a3b8",borderRadius:8,opacity:disabled ? 0.5 : 1}}>{text(label)}</Pressable>;
 const field=(label:string,v:string,update:(s:string)=>void,max:number)=><TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={dark?"#cbd5e1":"#475569"} value={v} onChangeText={update} maxLength={max} autoCapitalize="none" style={{color:fg,borderWidth:1,borderColor:"#94a3b8",padding:8,borderRadius:6}}/>;
 const graph=obj(result.graph),nodes=rows(graph.nodes),ports=rows(graph.inventory),brand=obj(result.branding),ident=obj(result.routerIdentity),client=nodes.find(n=>n.kind==="client"),onu=nodes.find(n=>n.kind==="onu"&&n.id===client?.parentId),canEdit=isStaffAdministrator(identity)&&hasStaffPermission(identity,"ui.publish");
 function tree(parent:string|null,depth=0):ReactNode{
  if(depth>12)return null;
  return nodes.filter(n=>(n.parentId??null)===parent).map(n=>{const id=String(n.id),open=expanded.includes(id),p=ports.find(x=>x.nodeId===id);return <View key={id} style={{marginLeft:depth?8:0,gap:4}}><Pressable onPress={()=>setExpanded(v=>open?v.filter(x=>x!==id):[...v,id])}><Text style={{color:n.status==="online"?(dark?"#86efac":"#15803d"):n.status==="offline"?(dark?"#fca5a5":"#dc2626"):fg}}>● {show(n.kind)} · {show(n.pppoeUsername??n.id)} {open?"−":"+"}</Text></Pressable>{p&&text("Total "+show(p.totalPorts)+" / Used "+show(p.verifiedUsedPorts)+" / Free "+show(p.freePorts)+" · Core "+show(n.fiberCoreColor))}{open&&tree(id,depth+1)}</View>});
 }
 return <View style={{backgroundColor:bg,padding:12,borderRadius:10,gap:10}}>
 <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{gap:6}}>{views.map(v=><Pressable key={v} accessibilityRole="tab" accessibilityState={{selected:v===view}} onPress={()=>{clear();setView(v);}} style={{padding:10,borderBottomWidth:v===view?3:1,borderColor:"#64748b"}}>{text(v)}</Pressable>)}</ScrollView>
 {text("Branch / POP")}<ScrollView horizontal contentContainerStyle={{gap:5}}>{scopes.map(s=><Pressable key={s} accessibilityState={{selected:scope===s}} onPress={()=>{clear();setScope(s);setName("");setSubtitle("");setLogo("");}} style={{padding:8,borderWidth:scope===s?2:1,borderColor:"#94a3b8"}}>{text(s.replace(":"," / "))}</Pressable>)}</ScrollView>
 {!!error&&<Text accessibilityRole="alert" style={{color:dark?"#fca5a5":"#b91c1c"}}>{error}</Text>}{busy&&text("Loading…")}
 {view==="Monitor"&&<>{text("Existing live device, ONU and alert records below. Freshness must be verified; absent health metrics are Unknown.")}{devices.filter(d=>!valid||String(d.branch_id)+":"+String(d.pop_id)===scope).slice(0,50).map(d=><View key={String(d.id)} style={{borderWidth:1,borderColor:"#94a3b8",padding:8}}>{text(show(d.name)+" · "+show(d.device_type??d.type))}{text("Power: "+show(d.power_supply)+" · Fan: "+show(d.fan_status)+" · Temperature: "+show(d.temperature))}{text("SFP Tx/Rx: "+show(d.sfp_tx_dbm)+" / "+show(d.sfp_rx_dbm))}</View>)}</>}
 {view==="Map"&&<>{button("Load field inventory",()=>void request("fttx_topology"),!valid||busy)}{text("Verified coordinates only; interactive GIS remains on existing PC web map.")}{nodes.filter(n=>n.gps).map(n=><View key={String(n.id)}>{text(show(n.kind)+" · "+show(n.id)+" · "+show(obj(n.gps).latitude)+", "+show(obj(n.gps).longitude))}{text("Pole "+show(n.poleId)+" / Box "+show(n.boxId)+" · Core "+show(n.fiberCoreColor))}</View>)}</>}
 {view==="Diagram"&&<>{button("Load verified topology",()=>void request("fttx_topology"),!valid||busy)}{tree(null)}</>}
 {view==="Trace"&&<>{field("PPPoE username",query,v=>{clear();setQuery(v);},120)}{button("Search",()=>void request("fttx_trace"),!valid||!query.trim()||busy)}{result.success===true&&<>{text("ONU: "+show(onu?.status)+" · Optical RX "+show(onu?.rxDbm)+" dBm · Distance "+show(onu?.distanceMeters)+" m")}{text("Package "+show(client?.packageName)+" · Billing "+show(client?.billingStatus))}{text("RX/TX Mbps "+show(client?.rxMbps)+" / "+show(client?.txMbps))}{text("Router "+show(ident.router_brand)+" · Model "+show(ident.router_model)+" · Hostname "+show(ident.dhcp_hostname))}{text("Line sharing: "+show(obj(ident.sharing).state)+" (advisory)")}{rows(result.faults).map((f,i)=><View key={i}>{text(show(f.nodeId)+" · "+show(f.kind))}</View>)}</>}</>}
 {view==="Ops"&&<>{text("Lab simulator — synthetic only")}{["LOS","Dying gasp","Splitter down"].map(s=><View key={s}>{button(s,()=>setLab(s))}</View>)}{text(lab==="LOS"?"Possible fiber fault":lab==="Dying gasp"?"Possible power off":"Possible common fiber fault")}{text("No live commands or alerts sent. Alert settings remain in existing ERP NMS.")}{button("Load branding",()=>void request("fttx_branding"),!valid||busy)}{typeof brand.appName==="string"&&text(brand.appName+" · "+show(brand.subtitle))}{canEdit&&<>{field("App name",name,setName,120)}{field("Subtitle",subtitle,setSubtitle,200)}{field("Published logo asset",logo,setLogo,37)}{button("Save branding",()=>void request("fttx_branding",true),!valid||busy||typeof brand.appName!=="string")}</>}</>}
 </View>;
}
