import {defaultMenu,destinations} from "../lib/ui-catalog";
import type {UiNavItem} from "../lib/ui-types";
import {PublishedMenu} from "./PublishedUi";
import "./network-management-nav.css";

// The legacy shell has no server-projected menu. Apply its existing route permissions
// to the same catalog tree used by the published sidebar.
const networkView=["network.view"];
const routerView=["network.mikrotik.view","network.mikrotik.manage"];
const opticalView=["network.olt.view"];
const opticalOrSwitch=["network.olt.view","network.switch.view"];
const packetLoss=[...networkView,...routerView];
const fallbackPermissions:Record<string,readonly string[]>={
  "/network":networkView, "/network/ip-management":networkView, "/network/traffic-analytics":networkView,
  "/modules/mikrotik":routerView, "/modules/mikrotik/telemetry/live":routerView,
  "/network/packet-loss":packetLoss,
  "/network/devices":[...networkView,...opticalOrSwitch,"network.mikrotik.view"],
  "/network/traffic-graphs":[...opticalOrSwitch,"network.mikrotik.view"],
  "/network/olt-switch":opticalOrSwitch, "/network/olt-router-discovery":opticalOrSwitch, "/network/router-topology":opticalOrSwitch,
  "/network/olt-dashboard":opticalView, "/network/olt-snmp-monitoring":opticalView, "/network#olt-topology-details":opticalView,
  "/modules/olts":[...opticalView,"network.olt.manage"], "/modules/switches":["network.switch.view","network.switch.manage"],
  "/network/collector/ubuntu":[], "/network/nms":["network.nms.view"], "/network/online-clients":["customers.view","customers.list"]
};

export function isNetworkManagementPath(pathname:string){
  return pathname.startsWith("/network/")||pathname==="/network"||pathname.startsWith("/modules/mikrotik")||
    ["/modules/olts","/modules/switches","/modules/network"].includes(pathname);
}
export function NetworkManagementNav({allowed,role,permissions,lang}:{allowed:(path:string)=>boolean;role:string|null|undefined;permissions:readonly string[];lang:"en"|"bn"}){
  if(!role)return null;
  const network=defaultMenu().find(item=>item.key==="nav0.4");
  if(!network)return null;
  const admin=role==="admin"||role==="super_admin"||permissions.includes("*");
  function project(item:UiNavItem):UiNavItem[] {
    const path=item.routeKey&&destinations[item.routeKey]?.path;
    const required=path&&fallbackPermissions[path];
    const canVisit=path&&required&&allowed(path)&&(path==="/network/collector/ubuntu"?role==="super_admin":admin||required.some(p=>permissions.includes(p)));
    const children=item.children.flatMap(project);
    return canVisit||children.length?[{...item,routeKey:canVisit?item.routeKey:null,children}]:[];
  }
  return <PublishedMenu items={project(network)} lang={lang}/>;
}
