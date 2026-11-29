import { Link } from "react-router";
import type { ParentCrumb } from "../lib/erp-parent-breadcrumbs";

export function ErpParentBreadcrumbs({items,language,t}: {items:readonly ParentCrumb[];language:string;t:(label:string)=>string}) {
  if (!items.length) return null;
  return <nav className="erp-parent-crumbs" aria-label={language==="bn"?"মূল মেনু":"Parent navigation"}>
    <ol>{items.map(item=><li key={item.to}><Link to={item.to}>{t(item.label)}</Link></li>)}</ol>
  </nav>;
}
