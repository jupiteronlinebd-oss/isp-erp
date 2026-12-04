export const protocolNames={pppoe:"PPPoE",hotspot:"Hotspot","static-ip":"Static IP",dhcp:"DHCP",ipoe:"IPoE"} as const;
export const networkFieldNames={protocol_type:"Protocol",mikrotik_router_id:"MikroTik Router",pppoe_server:"PPPoE Server",mikrotik_profile:"MikroTik Profile",ip_pool:"IP Pool"} as const;
export type Protocol=keyof typeof protocolNames;
export type NetworkField=keyof typeof networkFieldNames;
export type NetworkPolicy={configuredProtocolChoices?:{value:string;label:string}[];requireConnected?:boolean;mode:"selectable"|"package";protocols:Protocol[];fields:NetworkField[]};
export type PackageBinding={client_form_mode?:"package"|"selectable"|null;id:number;router_id:number|null;server_name:string|null;profile_name:string|null;network_protocol:Protocol|null;pppoe_server:string|null;ip_pool:string|null};
export type NetworkInventory={routers:{id:number;name:string;online?:number}[];profiles:{router_id:number;profile_name:string}[];packages:PackageBinding[]};
export type AppliedNetwork={protocol_type:string;mikrotik_router_id:number|null;server_name:string|null;mikrotik_profile:string|null;pppoe_server:string|null;ip_pool:string|null};
export function networkFormInput(form:FormData){return Object.fromEntries(["client_form_mode",...Object.keys(networkFieldNames)].map(key=>[key,form.get("net_"+key)]));}
export const replacedNetworkFields=["protocol_type","package_server","mikrotik_profile"];
export function visibleNetworkField(policy:NetworkPolicy,field:NetworkField){return policy.mode==="selectable"&&policy.fields.includes(field);}
export function clientFormMode(policy:NetworkPolicy,pkg:PackageBinding|undefined,choice:unknown):NetworkPolicy["mode"]{
 if(policy.mode==="package"||pkg?.client_form_mode==="package"||choice==="package")return "package";
 return "selectable";
}
export function defaultPackageProtocol(policy:NetworkPolicy,pkg?:PackageBinding){
 return pkg?.network_protocol??(policy.protocols.length===1?policy.protocols[0]:pkg?.profile_name&&policy.protocols.includes("pppoe")?"pppoe":null);
}
export function resolvePackageNetwork(policy:NetworkPolicy,inventory:NetworkInventory,packageId:number,submitted:Record<string,unknown>):AppliedNetwork {
 const pkg=inventory.packages.find(row=>row.id===packageId);
 if(!pkg)throw Error("Select a package within your assignment.");
 policy={...policy,mode:clientFormMode(policy,pkg,submitted.client_form_mode)};
 const picked=(field:NetworkField,fallback:string|null)=>visibleNetworkField(policy,field)&&submitted[field]!=null&&String(submitted[field]).trim()!==""?String(submitted[field]).trim():fallback;
 const protocol=picked("protocol_type",defaultPackageProtocol(policy,pkg));
 // A configured customer classification never adds a router driver or changes a package default.
 const custom=visibleNetworkField(policy,"protocol_type")&&!!protocol&&!Object.hasOwn(protocolNames,protocol)&&policy.configuredProtocolChoices?.some(o=>o.value===protocol);
 if(!protocol||(!policy.protocols.some(p=>p===protocol)&&!custom))throw Error("Select an enabled protocol or correct the package default.");
 const raw=picked("mikrotik_router_id",pkg.router_id==null?null:String(pkg.router_id));
 if(raw==="billing-only"){
  if(policy.requireConnected||pkg.router_id!==null)throw Error("Billing-only requires a package without a router and the connected-router lock off.");
  return {protocol_type:protocol,mikrotik_router_id:null,server_name:null,mikrotik_profile:null,pppoe_server:null,ip_pool:null};
 }
 const router=raw===null?null:inventory.routers.find(r=>String(r.id)===raw);
 if(policy.requireConnected&&router?.online!==1)throw Error("A recently verified connected router is required.");
 if(raw!==null&&!router)throw Error("Router outside your assignment.");
 const same=(router?.id??null)===pkg.router_id;
 const profile=picked("mikrotik_profile",same?pkg.profile_name:null);
 const server=protocol==="pppoe"?picked("pppoe_server",same?pkg.pppoe_server:null):null;
 const pool=picked("ip_pool",same?pkg.ip_pool:null);
 const allowed=inventory.packages.filter(p=>p.router_id===router?.id);
 if(profile&&(!router||!inventory.profiles.some(p=>p.router_id===router.id&&p.profile_name===profile)))throw Error("Select a profile available on this router.");
 if((server&&!allowed.some(p=>p.pppoe_server===server))||(pool&&!allowed.some(p=>p.ip_pool===pool)))throw Error("Select a PPPoE server or IP pool configured for this router.");
 return {protocol_type:protocol,mikrotik_router_id:router?.id??null,server_name:router?.name??null,mikrotik_profile:profile,pppoe_server:server,ip_pool:pool};
}

// An existing customer's ordinary profile edit must not depend on transient
// router polling. A new or changed binding still needs the original live gate.
// Re-resolve all package, protocol, profile and scope checks before allowing
// the exception; never manufacture an online observation.
export function resolveExistingPackageNetwork(policy:NetworkPolicy,inventory:NetworkInventory,packageId:number,submitted:Record<string,unknown>,previous:{packageId:unknown;unchanged:boolean;network:Partial<Record<keyof AppliedNetwork,unknown>>}):AppliedNetwork {
 try{return resolvePackageNetwork(policy,inventory,packageId,submitted);}
 catch(error){
  if(!(error instanceof Error)||error.message!=="A recently verified connected router is required."||!previous.unchanged||String(previous.packageId??"")!==String(packageId))throw error;
  const binding=resolvePackageNetwork({...policy,requireConnected:false},inventory,packageId,submitted);
  const normalized=(value:unknown)=>value==null||value===""?null:String(value);
  if(binding.mikrotik_router_id===null||!(Object.keys(binding) as (keyof AppliedNetwork)[]).every(key=>normalized(binding[key])===normalized(previous.network[key])))throw error;
  return binding;
 }
}
