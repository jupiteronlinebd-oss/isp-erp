import { navGroups, type NavItem } from "./ui-navigation";

export type ParentCrumb = { to: string; label: string };
type Rule = { parent: ParentCrumb; contains: (path: string) => boolean };
const starts = (path:string, prefix:string) => path === prefix || path.startsWith(prefix + "/");
const exact = (path:string, values:readonly string[]) => values.includes(path);
const rules: Rule[] = [
  {parent:{to:"/customers",label:"Clients"}, contains:p=>starts(p,"/customers")||p==="/modules/client-portal-manage"},
  {parent:{to:"/billing/list",label:"Billing"}, contains:p=>starts(p,"/billing")||starts(p,"/payments")},
  {parent:{to:"/network",label:"Network"}, contains:p=>starts(p,"/network")||starts(p,"/modules/mikrotik")||exact(p,["/modules/olts","/modules/switches","/modules/network"])},
  {parent:{to:"/modules/olts",label:"OLT Management"}, contains:p=>p.startsWith("/network/olt-")||p==="/network/nms"},
  {parent:{to:"/modules/settings",label:"Settings"}, contains:p=>starts(p,"/settings")||starts(p,"/configuration")||starts(p,"/modules/sms")||exact(p,["/staff-permissions","/security-activity","/security-geofence","/portal-notices"])},
  {parent:{to:"/modules/sms",label:"SMS Service"}, contains:p=>starts(p,"/modules/sms")||starts(p,"/sms")},
];
function primaryPath(path:string) { return path.split(/[?#]/,1)[0].replace(/\/+$/,"") || "/"; }
function descendant(items:readonly NavItem[], path:string): boolean {
  return items.some(item=>primaryPath(item.to)===path || (!!item.children && descendant(item.children,path)));
}

/** Select only known in-app parent destinations. Never infer links from the URL or record ID. */
export function parentBreadcrumbs(pathname:string, canVisit:(to:string)=>boolean, visible?:ReadonlyMap<string,string>): ParentCrumb[] {
  const path=primaryPath(pathname);
  const candidates=rules.filter(x=>x.contains(path)).map(x=>x.parent);
  for (const nav of navGroups.flatMap(g=>g.items)) {
    if (nav.children && !candidates.some(existing=>existing.to===primaryPath(nav.to)) && descendant(nav.children,path))
      candidates.unshift({to:primaryPath(nav.to),label:nav.label});
  }
  const seen=new Set<string>();
  return candidates.flatMap(crumb=>{
    if (crumb.to===path || seen.has(crumb.to) || !canVisit(crumb.to) || (visible && !visible.has(crumb.to))) return [];
    seen.add(crumb.to);
    return [{...crumb,label:visible?.get(crumb.to)||crumb.label}];
  });
}
