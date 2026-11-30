export const families={mikrotik:"MikroTik",switch:"Switches / routers",olt:"OLTs",collector:"Collectors"} as const;
export type Family=keyof typeof families;
export const tabs={setup:"Devices & Setup",queue:"Pending Task Queue",discovery:"Discovery & Mapping",clients:"ERP Clients Import/Export",unmapped:"Unmapped Clients / ONUs"} as const;
export type Tab=keyof typeof tabs;
export const deviceModes:Record<string,string>={api:"API",api_ssl:"API-SSL",direct_rest:"HTTPS / REST",outbound_agent:"2-Script Agent",snmp:"SNMP (read-only)",tunnel_rest:"VPN / Tunnel",
 ssh:"SSH / CLI",netconf:"NETCONF",restconf:"RESTCONF",snmp2:"SNMP v2c (read-only)",snmp3:"SNMP v3 (read-only)",tunnel:"VPN / Tunnel",telnet:"Telnet CLI",olt_web:"OLT API / Web",heartbeat:"Outbound agent heartbeat",radius:"RADIUS accounting",ssh_tunnel:"SSH key / tunnel"};
export type Mode={key:string;host:string;port:string;username:string;secret?:string;hasSecret?:boolean;verify:boolean;enabled:boolean;profile?:string};
export type Vendor={key:string;label:string;family:Family;modes:string[]};
export const actions=["add","edit","probe","sync","map","retry","cancel","import","export","enable","disable","remove","installer","vendor_profiles"] as const;
export const rightsKeys=[...Object.keys(families).map(x=>"family."+x),...Object.keys(tabs).map(x=>"tab."+x),...Object.keys(deviceModes).map(x=>"mode."+x),...actions.map(x=>"action."+x)];
export const allowed=(off:string[],key:string)=>!off.includes(key);
export function modeOrder(modes:Pick<Mode,"enabled"|"key">[],supported:string[],disabled:string[]=[]){
 return modes.filter(m=>m.enabled&&supported.includes(m.key)&&allowed(disabled,"mode."+m.key)).map(m=>m.key);
}
export type Device={card?:import("./router-card").RouterCardData;id:number;family:Family;name:string;vendor:string;vendorKey:string|null;role:string;branch_id:number|null;pop_id:number|null;location:string;
 modes:Mode[];interval:number|null;retries:number|null;direction:string;revision:number;seen:string|null;online:boolean|null;canEdit:boolean;metrics:Record<string,string|number|null>};
export type Inventory={devices:Device[];vendors:Vendor[];disabled:string[];canAdmin:boolean;canClients:boolean;canUpdateClients:boolean;canAdd:Family[];roles:string[];
 branches:{id:number;name:string}[];pops:{id:number;branch_id:number|null;name:string}[]};
