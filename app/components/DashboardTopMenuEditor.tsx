import { useState } from "react";
import { defaultTopMenu, titlePositions, topMenuItems, type TitlePosition, type SharedDashboardLayout, type TopMenuId } from "../lib/dashboard-layout";
import { saveDashboardLayout } from "./DashboardLayoutEditor";

type Props={saved:SharedDashboardLayout;onSave:(layout:SharedDashboardLayout)=>void;tr:(text:string)=>string};

export function DashboardTopMenuEditor({saved,onSave,tr}:Props) {
  const initial=saved.topMenu ?? defaultTopMenu;
  const [menu,setMenu]=useState<TopMenuId[]>(initial);
  const [position,setPosition]=useState<TitlePosition>(saved.attendanceTitlePosition ?? "left");
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const dirty=menu.join(",")!==initial.join(",") || position!==(saved.attendanceTitlePosition ?? "left");
  function edit(next:TopMenuId[]) { setMenu(next); setMessage(""); }
  function move(id:TopMenuId,position:number) {
    const next=menu.filter(key=>key!==id);
    next.splice(position,0,id);
    edit(next);
  }
  async function save() {
    setBusy(true); setMessage("");
    try {
      onSave(await saveDashboardLayout({...saved,topMenu:menu,attendanceTitlePosition:position}));
      setMessage(tr("Menu saved"));
    } catch(error) { setMessage(tr(error instanceof Error?error.message:"Could not save layout")); }
    finally { setBusy(false); }
  }
  const ordered=[...menu,...topMenuItems.map(item=>item.id).filter(id=>!menu.includes(id))];
  return <section className="jbd-order-editor" aria-label={tr("Top menu")}>
    <p>{tr("Choose the shortcuts and their order. Each person sees only permitted shortcuts.")}</p>
    <div className="jbd-order-save"><button type="button" disabled={!dirty||busy} onClick={save}>{tr(busy?"Saving…":"Save top menu")}</button><span role="status">{message}</span></div>
    <label className="jbd-heading-position">{tr("Attendance title position")}
      <select value={position} disabled={busy} onChange={e=>{setPosition(e.target.value as TitlePosition);setMessage("");}}>
        {titlePositions.map(value=><option key={value} value={value}>{tr({left:"Align left",center:"Align center",right:"Align right"}[value])}</option>)}
      </select>
    </label>
    <ol>{ordered.map(id=>{
      const label=tr(topMenuItems.find(item=>item.id===id)!.label);
      const index=menu.indexOf(id);
      return <li key={id}><label><input type="checkbox" disabled={busy} checked={index>=0} onChange={e=>edit(e.target.checked?[...menu,id]:menu.filter(key=>key!==id))}/>{label}</label>
        {index>=0 && <select aria-label={tr("Menu position")+" · "+label} disabled={busy} value={index} onChange={e=>move(id,Number(e.target.value))}>
          {menu.map((key,i)=><option key={key} value={i}>{i+1}</option>)}
        </select>}
      </li>;
    })}</ol>
  </section>;
}
