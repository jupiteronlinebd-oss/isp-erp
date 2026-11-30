import { Link } from "react-router";
import type { ReactNode } from "react";
import "./network-management-nav.css";

type Destination = { to: string; label: string; permissions?: string[] };
type Section = { id: string; label: string; bn: string; icon: string; links: Destination[] };
const destinations: Section[] = [
  { id:"servers",label:"MikroTik Servers",bn:"মাইক্রোটিক সার্ভার",icon:"server",links:[
    {to:"/modules/mikrotik",label:"Router Agent Create / Manage",permissions:["network.mikrotik.view","network.mikrotik.manage"]},
    {to:"/modules/mikrotik/telemetry/setup",label:"Router Telemetry Setup",permissions:["network.mikrotik.view","network.mikrotik.manage"]},
    {to:"/modules/mikrotik/telemetry/live",label:"Live Telemetry & Ping",permissions:["network.mikrotik.view","network.mikrotik.manage"]}
  ]},
  { id:"devices",label:"OLT & Switch",bn:"ওএলটি ও সুইচ",icon:"devices",links:[
    {to:"/network/olt-router-discovery",label:"OLT Router Auto Discovery",permissions:["network.olt.view","network.switch.view"]},
    {to:"/network/olt-dashboard",label:"OLT Dashboard",permissions:["network.olt.view"]},
    {to:"/network/olt-snmp-monitoring",label:"OLT Optical Monitoring",permissions:["network.olt.view"]},
    {to:"/modules/olts",label:"OLT Settings & Devices",permissions:["network.olt.view","network.olt.manage"]},
    {to:"/modules/switches",label:"Switch Inventory",permissions:["network.switch.view","network.switch.manage"]},
    {to:"/modules/network",label:"Shared OLT / Switch Device Tools",permissions:["network.olt.view","network.switch.view"]}
  ]},
  { id:"topology",label:"Network Topology",bn:"নেটওয়ার্ক টপোলজি",icon:"dashboard",links:[
    {to:"/network/olt-router-discovery#router-topology",label:"Router Topology",permissions:["network.olt.view","network.switch.view"]},
    {to:"/network",label:"Network Diagram",permissions:["network.view"]},
    {to:"/network/nms",label:"Enterprise NMS & FTTH",permissions:["network.nms.view"]}
  ]},
  { id:"clients",label:"Clients & ONU",bn:"ক্লায়েন্ট ও ONU",icon:"users",links:[
    {to:"/network/online-clients",label:"Online Clients Monitoring",permissions:["customers.view","customers.list"]},
    {to:"/network/online-clients?view=network",label:"Client, Port & ONU Control Panel",permissions:["customers.view","customers.list"]},
    {to:"/network#olt-topology-details",label:"PON / Splitter / ONU Topology",permissions:["network.olt.view"]}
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

function matches(to: string, pathname: string, hash: string, search="") {
  const [destination,anchor]=to.split("#");
  const [path,query]=destination.split("?");
  if(path!==pathname||(anchor&&hash!=="#"+anchor))return false;
  if(path==="/network/online-clients"){
    const compact=new URLSearchParams(search).get("view")==="network";
    return Boolean(query)===compact;
  }
  return true;
}
function currentSection(sections: Section[], pathname: string, hash: string, search: string) {
  // Prefer a specific anchor over the general diagram destination.
  if(hash) {
    const anchored=sections.find(section=>section.links.some(link=>link.to.includes("#")&&matches(link.to,pathname,hash,search)));
    if(anchored)return anchored;
  }
  if(pathname.startsWith("/network/switch/"))return sections.find(section=>section.id==="devices");
  return sections.find(section=>section.links.some(link=>matches(link.to,pathname,hash,search)));
}
export function isNetworkManagementPath(pathname: string) {
  return pathname.startsWith("/network/switch/")||destinations.some(section=>section.links.some(link=>link.to.split(/[?#]/)[0]===pathname));
}
const glyphs: Record<string,ReactNode> = {
  dashboard:<><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
  server:<><rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01M11 6.5h7M11 17.5h7"/></>,
  devices:<><rect x="3" y="3" width="18" height="7" rx="2"/><path d="M12 10v4M5 18h14M5 14v4M19 14v4"/><circle cx="5" cy="20" r="1"/><circle cx="19" cy="20" r="1"/></>,
  users:<><circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M21 21v-3a5 5 0 0 0-4-5"/></>,
  chart:<><path d="M3 3v18h18M6 15l4-5 4 3 6-8"/></>,
  settings:<><circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4a17 17 0 0 1 0 16M12 4a17 17 0 0 0 0 16"/></>,
};
export function NetworkManagementNav({allowed,role,permissions,pathname,hash,search="",lang,t}:{allowed?:(path:string)=>boolean;role:string|null|undefined;permissions:readonly string[];pathname:string;hash:string;search?:string;lang:string;t:(value:string)=>string}){
  if(!isNetworkManagementPath(pathname))return null;
  const sections=visibleNetworkSections(role,permissions,allowed);
  const active=currentSection(sections,pathname,hash,search);
  if(!active||!sections.length)return null;
  const manager="/modules/mikrotik";
  const packetLoss="/network/packet-loss";
  if(active.id==="servers"||pathname===packetLoss||pathname===packetLoss+"/targets"){
    const tools=sections.flatMap(section=>section.links.filter(link=>
      link.to!==pathname&&(section.id==="servers"||link.to===packetLoss||
        (pathname===packetLoss&&link.to===packetLoss+"/targets"))
    ));
    if(!tools.length)return null;
    const title=lang==="bn"?"মনিটরিং টুলস":"Monitoring tools";
    return <nav className="nm-router-tools" aria-label={title}>
      <details key={pathname}><summary>{title}</summary>
        <div className="nm-secondary">{tools.map(link=><Link key={link.to} to={link.to}>{link.to===manager?"MikroTik":t(link.label)}</Link>)}</div>
      </details>
    </nav>;
  }
  return <section className="nm-workspace" aria-label={lang==="bn"?"নেটওয়ার্ক ম্যানেজমেন্ট":"Network Management"} data-section-key="network-management-workspace">
    <header className="nm-workspace-header">
      <div className="nm-workspace-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="8" y="2" width="8" height="6" rx="1.5"/><path d="M12 8v4M4 12h16M4 12v4M20 12v4M12 12v4"/><rect x="1" y="16" width="6" height="6" rx="1.5"/><rect x="9" y="16" width="6" height="6" rx="1.5"/><rect x="17" y="16" width="6" height="6" rx="1.5"/></svg></div>
      <div className="nm-workspace-copy"><div className="nm-workspace-eyebrow">{lang==="bn"?"ড্যাশবোর্ড / নেটওয়ার্ক":"Dashboard / Network"}</div><strong>{lang==="bn"?"মাইক্রোটিক ও নেটওয়ার্ক ম্যানেজমেন্ট":"Network Management"}</strong><p>{lang==="bn"?"রাউটার, ডিভাইস, ক্লায়েন্ট ও মনিটরিং এক জায়গায়":"Routers, devices, clients and monitoring in one workspace"}</p></div>
      <span className="nm-workspace-section">{lang==="bn"?active.bn:active.label}</span>
    </header>
    <nav className="nm-primary" aria-label={lang==="bn"?"নেটওয়ার্ক বিভাগ":"Network sections"}>{sections.map(section=><Link key={section.id} to={section.links[0].to} className={section.id===active.id?"nm-primary-active":undefined} aria-current={section.id===active.id?"location":undefined}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{glyphs[section.icon]}</svg><span>{lang==="bn"?section.bn:section.label}</span></Link>)}</nav>
    {active.links.length>1&&<nav className="nm-secondary" aria-label={lang==="bn"?"বিভাগের টুলস":"Section tools"}>{active.links.map(link=><Link key={link.to} to={link.to} aria-current={matches(link.to,pathname,hash,search)?"page":undefined}>{t(link.label)}</Link>)}</nav>}
  </section>;
}
