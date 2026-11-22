import { useState } from "react";
import { byDashboardOrder, isDashboardLayout, type SharedDashboardLayout } from "../lib/dashboard-layout";
import type { DashboardCardChoice } from "./DashboardCardPreferences";

export async function saveDashboardLayout(layout:SharedDashboardLayout):Promise<SharedDashboardLayout> {
  const response=await fetch("/api/dashboard-layout",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(layout)});
  const body=await response.json();
  if(!body || typeof body!=="object") throw new Error("Could not save layout");
  if(!response.ok || !("layout" in body) || !isDashboardLayout(body.layout)) {
    throw new Error("error" in body && typeof body.error==="string" ? body.error : "Could not save layout");
  }
  return body.layout;
}

type Props={cards:DashboardCardChoice[];saved:SharedDashboardLayout;onSave:(layout:SharedDashboardLayout)=>void;tr:(text:string)=>string};
export function DashboardLayoutEditor({cards,saved,onSave,tr}:Props) {
  const [order,setOrder]=useState(()=>byDashboardOrder(cards,saved.order,card=>card.id).map(card=>card.id));
  const [extras,setExtras]=useState(saved.extras);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [dirty,setDirty]=useState(false);
  function move(id:string,to:number) {
    const next=order.filter(key=>key!==id);
    next.splice(to,0,id);
    setOrder(next); setDirty(true); setMessage("");
  }
  async function save() {
    setBusy(true); setMessage("");
    try {
      // Preserve entries outside this administrator's card permissions.
      const visible=new Set(order);
      const pending=[...order];
      const merged=saved.order.map(id=>visible.has(id)?pending.shift()!:id).concat(pending);
      const result=await saveDashboardLayout({...saved,order:merged,extras});
      onSave(result); setDirty(false); setMessage(tr("Layout saved"));
    } catch(error) { setMessage(tr(error instanceof Error?error.message:"Could not save layout")); }
    finally {setBusy(false);}
  }
  const sorted=byDashboardOrder(cards,order,card=>card.id);
  return <section className="jbd-order-editor" aria-label={tr("Team layout")}>
    <p>{tr("Set the card order for everyone. Staff see the cards their permissions allow.")}</p>
    <div className="jbd-order-save"><button type="button" disabled={busy||!dirty} onClick={save}>{tr(busy?"Saving…":"Save team layout")}</button><span role="status">{message}</span></div>
    <ol>{sorted.map(({id,label,extra},i)=><li key={id}>
      <div><strong>{tr(label)}</strong>{extra && <label><input type="checkbox" disabled={busy} checked={extras.includes(id)} onChange={e=>{setExtras(e.target.checked?[...extras,id]:extras.filter(key=>key!==id));setDirty(true);setMessage("");}}/>{tr("Show by default")}</label>}</div>
      <select aria-label={tr("Position")+" · "+tr(label)} disabled={busy} value={i} onChange={e=>move(id,Number(e.target.value))}>{sorted.map((card,index)=><option value={index} key={card.id}>{index+1}</option>)}</select>
    </li>)}</ol>
  </section>;
}
