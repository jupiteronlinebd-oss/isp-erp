import { Link } from "react-router";
import "./network-management-nav.css";

type Destination = { to: string; label: string; permissions?: string[] };
type Section = { id: string; label: string; bn: string; icon: string; links: Destination[] };
const destinations: Section[] = [
  { id:"servers",label:"MikroTik Servers",bn:"মাইক্রোটিক সার্ভার",icon:"server",links:[
    {to:"/modules/mikrotik",label:"MikroTik",permissions:["network.mikrotik.view","network.mikrotik.manage"]},
  ]},
  { id:"devices",label:"OLT & Switch",bn:"ওএলটি ও সুইচ",icon:"devices",links:[
    {to:"/network/devices",label:"Network & Device Management",permissions:["network.view","network.mikrotik.view","network.switch.view","network.olt.view"]},
    {to:"/network/olt-switch",label:"OLT & Switch Management",permissions:["network.switch.view","network.olt.view"]},
    {to:"/network/olt-router-discovery",label:"OLT Router Auto Discovery",permissions:["network.olt.view","network.switch.view"]},
    {to:"/network/olt-dashboard",label:"OLT Dashboard",permissions:["network.olt.view"]},
    {to:"/network/olt-snmp-monitoring",label:"OLT Optical Monitoring",permissions:["network.olt.view"]},
    {to:"/modules/olts",label:"OLT Settings & Devices",permissions:["network.olt.view","network.olt.manage"]},
    {to:"/modules/switches",label:"Switch Inventory",permissions:["network.switch.view","network.switch.manage"]},
  ]},
  { id:"topology",label:"Network Topology",bn:"নেটওয়ার্ক টপোলজি",icon:"dashboard",links:[
    {to:"/network/router-topology",label:"Router Topology",permissions:["network.olt.view","network.switch.view"]},
    {to:"/network",label:"Network Diagram",permissions:["network.view"]},
    {to:"/network#olt-topology-details",label:"PON / Splitter / ONU Topology",permissions:["network.olt.view"]},
    {to:"/network/nms",label:"Enterprise NMS & FTTH",permissions:["network.nms.view"]}
  ]},
  { id:"clients",label:"Clients & ONU",bn:"ক্লায়েন্ট ও ONU",icon:"users",links:[
    {to:"/network/online-clients",label:"Clients & ONU",permissions:["customers.view","customers.list"]},
  ]},
  { id:"traffic",label:"Traffic & Ping",bn:"ট্রাফিক ও পিং",icon:"chart",links:[
    {to:"/network/traffic-analytics",label:"Network Traffic Analytics",permissions:["network.view"]},
    {to:"/network/traffic-graphs",label:"Traffic Graph",permissions:["network.mikrotik.view","network.olt.view","network.switch.view"]},
    {to:"/network/packet-loss",label:"Packet Loss History",permissions:["network.view","network.mikrotik.view","network.mikrotik.manage"]},
    {to:"/network/packet-loss/targets",label:"Ping Targets",permissions:["network.view","network.mikrotik.view","network.mikrotik.manage"]}
  ]},
  { id:"settings",label:"IP Management",bn:"আইপি ম্যানেজমেন্ট",icon:"settings",links:[
    {to:"/network/ip-management",label:"IP Management",permissions:["network.view"]}
  ]}
];

export function visibleNetworkSections(role: string | null | undefined, permissions: readonly string[],allowed:(path:string)=>boolean=()=>true): Section[] {
  if(!role) return [];
  const admin=role==="admin"||role==="super_admin"||permissions.includes("*");
  return destinations.map(section=>({...section,links:section.links.filter(link=>allowed(link.to)&&(admin||!link.permissions||link.permissions.some(permission=>permissions.includes(permission))))})).filter(section=>section.links.length);
}

export function isNetworkManagementPath(pathname:string){
  return pathname.startsWith("/network/")||pathname==="/network"||pathname.startsWith("/modules/mikrotik")||
    ["/modules/olts","/modules/switches","/modules/network"].includes(pathname);
}
export function NetworkManagementNav({menuToken,allowed,role,permissions,pathname,hash,lang,t}:{menuToken?:(path:string)=>{key:string;icon:string}|undefined;allowed?:(path:string)=>boolean;role:string|null|undefined;permissions:readonly string[];pathname:string;hash:string;search?:string;lang:string;t:(v:string)=>string}){
  const sections=visibleNetworkSections(role,permissions,allowed);
  const links=sections.flatMap(section=>section.links);
  const current=links.find(link=>link.to===pathname+hash)??links.find(link=>link.to===pathname);
  const item=(link:Destination)=>{
    const token=menuToken?.(link.to);
    return <Link key={link.to} to={link.to} data-menu-key={token?.key} className={link===current?"active":undefined} aria-current={link===current?"page":undefined}>
      {token?.icon && <span className="j-nav-icon" aria-hidden="true">{token.icon}</span>}{t(link.label)}
    </Link>;
  };
  if(!sections.length)return null;
  return <details className="j-nav-parent" open={isNetworkManagementPath(pathname)}><summary data-menu-key="Network">{t("Network")}</summary>
    <div className="j-subnav">{sections.map(s=>s.links.length===1?item(s.links[0]):<details className="j-nav-parent" key={s.id} open={!!current&&s.links.includes(current)}>
      <summary data-menu-key={"network-"+s.id}>{lang==="bn"?s.bn:s.label}</summary><div className="j-subnav">{s.links.map(item)}</div></details>)}</div>
  </details>;
}
