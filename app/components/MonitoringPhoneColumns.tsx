import { Children, Fragment, isValidElement, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { RosterColumnsMenu } from "./ListColumns";

type Column = { key: string; label: string };
const preferenceKey = "jupiter-list-columns:v4:monitoring-phone:1";

export function MonitoringPhoneColumns({ columns }: { columns: Column[] }) {
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(preferenceKey) || "null");
      if (Array.isArray(stored)) setHidden(stored.filter(key => typeof key === "string"));
    } catch { /* preferences must not block the roster */ }
  }, []);
  function save(next: string[]) {
    setHidden(next);
    try { localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* UI remains usable */ }
  }
  // Only the loader-permitted, literal column keys are interpolated.
  const visibleGroups=columns.filter(c=>!hidden.includes(c.key)).map(c=>'[data-ocm-group-fields~="'+c.key+'"]').join(",");
  const groupRule='.ocm-page .roster-phone-table [data-ocm-group-fields]'+(visibleGroups?":not(:is("+visibleGroups+"))":"")+'{display:none!important}';
  const rules = columns.filter(c => hidden.includes(c.key)).map(c => (
    '.ocm-page .roster-phone-table [data-ocm-phone-col="' + c.key + '"]{display:none!important}'
  )).concat(groupRule,hidden.includes("code")&&hidden.includes("pppoe")?[".ocm-page .roster-phone-table [data-ocm-phone-identity]{display:none!important}"]:[]).join("\n");
  return <RosterColumnsMenu menuKey="monitoring-columns" className="ocm-phone-columns"
    fields={columns.map(c=>({id:c.key,label:c.label}))} hidden={hidden}
    onToggleField={(key,visible)=>save(visible?hidden.filter(id=>id!==key):[...hidden,key])}
    onReset={()=>save([])} rules={rules}/>;
}

const compactGroups = [
  { field:"ref-contact", label:"Client & Contact", keys:["name","contact"] },
  { field:"ref-package", label:"Package & Expiry", keys:["package","expiry"] },
  { field:"ref-billing", label:"Billing Details", keys:["payment","payment-date"] },
  { field:"ref-optical", label:"Server / IP & OLT / ONU", keys:["router"] },
  { field:"ref-control", label:"ON / OFF", keys:["control"] },
  { field:"ref-status", label:"Status & Action", keys:["billing","presence","action"] },
] as const;

type MonitorCell = ReactElement<{children?:ReactNode;"data-ocm-phone-col"?:string;"data-erp-style"?:string}>;

// Fold the already permission-filtered cells into the Billing shape. The
// list keeps the exact per-field preference keys and existing action elements.
export function MonitoringCompactCells({enabled,heading=false,translate,children}:{
  enabled:boolean; heading?:boolean; translate:(label:string)=>string; children:ReactNode;
}){
  if(!enabled)return <>{children}</>;
  const flatten=(value:ReactNode):MonitorCell[]=>Children.toArray(value).flatMap(node=>
    !isValidElement(node)?[]:node.type===Fragment?flatten((node.props as {children?:ReactNode}).children):[node as MonitorCell]);
  const cells=flatten(children);
  const byKey=new Map(cells.flatMap(cell=>{
    const key=cell.props["data-ocm-phone-col"];
    return key?[[key,cell] as const]:[];
  }));
  return <>{cells.filter(cell=>!cell.props["data-ocm-phone-col"])}
    {compactGroups.map(({field,label,keys})=>{
      const members=keys.filter(key=>byKey.has(key));
      if(!members.length)return null;
      const attrs={"data-phone-field":field,"data-ocm-group-fields":members.join(" ")};
      if(heading)return <th key={field} scope="col" {...attrs}>{translate(label)}</th>;
      return <td key={field} {...attrs}><div className="roster-phone-ref-content">{members.map(key=>{
        const cell=byKey.get(key)!;
        return <div key={key} data-ocm-phone-col={key} data-erp-style={cell.props["data-erp-style"]} className="roster-phone-ref-line">{cell.props.children}</div>;
      })}</div></td>;
    })}
  </>;
}
