import {useEffect,useState} from "react";
import {networkFieldNames,protocolNames,visibleNetworkField,type NetworkInventory,type NetworkPolicy,type NetworkField} from "../lib/package-network";
export function ClientNetworkFields({policy,inventory,packageId,current,onProtocol}:{policy:NetworkPolicy;inventory:NetworkInventory;packageId:string;current?:Record<string,unknown>;onProtocol:(protocol:string)=>void}){
 const pkg=inventory.packages.find(p=>String(p.id)===packageId);
 const [router,setRouter]=useState(visibleNetworkField(policy,"mikrotik_router_id")?String(current?.mikrotik_router_id??pkg?.router_id??""):String(pkg?.router_id??""));
 const fallback=pkg?.network_protocol??(policy.protocols.length===1?policy.protocols[0]:"");
 const initial=String(current?.protocol_type??fallback);
 const [protocol,setProtocol]=useState(visibleNetworkField(policy,"protocol_type")&&policy.protocols.some(p=>p===initial)?initial:fallback);
 useEffect(()=>{onProtocol(protocol);},[protocol,onProtocol]);
 if(policy.mode==="package")return null;
 const allowed=inventory.packages.filter(p=>router!==""&&String(p.router_id)===router);
 const options=(field:NetworkField,list:{id:string;name:string}[],initialValue:string,change?:(s:string)=>void)=>
 visibleNetworkField(policy,field)&&<label key={field} className="client-form-field">{networkFieldNames[field]}<select key={field+(field==="mikrotik_profile"||field==="pppoe_server"||field==="ip_pool"?router:"")} name={"net_"+field} defaultValue={initialValue} onChange={e=>change?.(e.currentTarget.value)}><option value="">Package default</option>{list.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select></label>;
 const names=(values:(string|null)[])=>[...new Set(values.filter((v):v is string=>!!v))].map(v=>({id:v,name:v}));
 return <>{options("protocol_type",policy.protocols.map(id=>({id,name:protocolNames[id]})),protocol,s=>setProtocol(s||fallback))}
 {options("mikrotik_router_id",[...(!policy.requireConnected&&pkg?.router_id===null?[{id:"billing-only",name:"No router / Billing only · শুধু বিলিং"}]:[]),...inventory.routers.filter(r=>!policy.requireConnected||r.online===1).map(r=>({id:String(r.id),name:r.name}))],router,s=>setRouter(s||String(pkg?.router_id??"")))}
 {protocol==="pppoe"&&options("pppoe_server",names(allowed.map(p=>p.pppoe_server)),String(current?.pppoe_server??pkg?.pppoe_server??""))}
 {options("mikrotik_profile",names(inventory.profiles.filter(p=>String(p.router_id)===router).map(p=>p.profile_name)),String(current?.mikrotik_profile??pkg?.profile_name??""))}
 {options("ip_pool",names(allowed.map(p=>p.ip_pool)),String(current?.ip_pool??pkg?.ip_pool??""))}</>;
}
