import {useId, useLayoutEffect, useRef, useState, type ReactNode} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {formatReferencedMonth} from "../lib/payment-referenced-months";
import "../styles/compact-picker.css";

type PanelProps = {
  anchor: HTMLElement | null;
  close: () => void;
  label: string;
  children: ReactNode;
  clear?: () => void;
};

// Keep each popover in its own dialog / theme / form. The browser top layer
// escapes scroll clipping without moving form controls or sizing their parents.
export function PickerPanel({anchor, close, label, children, clear}: PanelProps) {
  const {t} = useUiLanguage();
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = useRef(close);
  useLayoutEffect(() => { dismiss.current = close; });
  function done() { close(); anchor?.focus({preventScroll:true}); }
  useLayoutEffect(() => {
    const box = panel.current;
    if (!anchor || !box) return;
    const view = window.visualViewport;
    const position = () => {
      if (!anchor.isConnected || !anchor.getClientRects().length || anchor.matches(":disabled")) {
        dismiss.current(); return;
      }
      const r = (anchor.closest(".quick-collect-reference-picker") ?? anchor).getBoundingClientRect();
      const x = view?.offsetLeft ?? 0, y = view?.offsetTop ?? 0;
      const w = view?.width ?? innerWidth, h = view?.height ?? innerHeight;
      const width = Math.min(w-16, Math.max(346, Math.min(430,r.width)));
      const below = y+h-r.bottom-14, above = r.top-y-14;
      const up = below < Math.min(330,h*.55) && above > below;
      const height = Math.min(365,h-16,Math.max(145,up ? above : below));
      Object.assign(box.style, {
        width:width+"px",maxHeight:height+"px",
        left:Math.max(x+8,Math.min(x+w-width-8,r.left))+"px",
        top:(up ? Math.min(y+h-8,Math.max(y+height+8,r.top-6)) : Math.max(y+8,Math.min(y+h-height-8,r.bottom+6)))+"px",
        transform:up ? "translateY(-100%)" : "none"
      });
    };
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (!path.includes(box) && !path.includes(anchor)) dismiss.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault(); event.stopPropagation();
      dismiss.current(); anchor.focus({preventScroll:true});
    };
    const oldPopup = anchor.getAttribute("aria-haspopup");
    anchor.setAttribute("aria-haspopup","dialog");
    anchor.setAttribute("aria-expanded","true"); anchor.setAttribute("aria-controls",id);
    box.showPopover?.(); position();
    const focus = box.querySelector<HTMLElement>("[data-picker-search],[aria-pressed=true],input:checked")
      ?? box.querySelector<HTMLElement>("button:not(:disabled),input:not(:disabled),select");
    focus?.focus({preventScroll:true});
    if (focus?.closest(".compact-picker-options")) focus.scrollIntoView({block:"nearest"});
    const size = new ResizeObserver(position);
    size.observe(anchor);
    document.addEventListener("pointerdown",outside,true);
    document.addEventListener("click",outside,true);
    document.addEventListener("focusin",outside,true);
    document.addEventListener("keydown",key,true);
    window.addEventListener("resize",position);
    window.addEventListener("scroll",position,true);
    view?.addEventListener("resize",position); view?.addEventListener("scroll",position);
    return () => {
      size.disconnect();
      if (oldPopup === null) anchor.removeAttribute("aria-haspopup"); else anchor.setAttribute("aria-haspopup",oldPopup);
      anchor.removeAttribute("aria-expanded"); anchor.removeAttribute("aria-controls");
      document.removeEventListener("pointerdown",outside,true);
      document.removeEventListener("click",outside,true);
      document.removeEventListener("focusin",outside,true);
      document.removeEventListener("keydown",key,true);
      window.removeEventListener("resize",position);
      window.removeEventListener("scroll",position,true);
      view?.removeEventListener("resize",position); view?.removeEventListener("scroll",position);
    };
  },[anchor,id]);
  if (!anchor) return null;
  return <div className="compact-picker-panel" role="dialog" aria-label={label} id={id} popover="manual"
      ref={panel} onKeyDown={event=>{
        if (!["ArrowDown","ArrowUp"].includes(event.key) || event.target instanceof HTMLSelectElement) return;
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-picker-search],.compact-picker-options :is(input,button):enabled")];
        if (!items.length) return;
        const index = items.indexOf(event.target as HTMLElement);
        event.preventDefault();
        items[(index+(event.key==="ArrowDown"?1:-1)+items.length)%items.length].focus();
      }}>
    {children}
    <div className="compact-picker-actions">
      {clear && <button type="button" onClick={clear}>{t("Clear")}</button>}
      <button type="button" data-picker-done="" onClick={done}>{t("Done")}</button>
    </div>
  </div>;
}

export function EmployeeOptions({items, change, multiple, all}: {
  items: {value:string; label:string; selected:boolean; disabled?:boolean}[];
  change:(value:string)=>void;
  multiple?:boolean;
  all?:()=>void;
}) {
  const {t} = useUiLanguage();
  const [query,setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase();
  const matches = search ? items.filter(item=>item.label.toLocaleLowerCase().includes(search)) : items;
  return <>
    <input type="search" data-picker-search="" aria-label={t("Search employees")} placeholder={t("Search employees")}
      autoComplete="off" value={query} onChange={event=>setQuery(event.target.value)}
      onKeyDown={event=>{
        if (event.key==="Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          const option = matches.find(o=>!o.disabled && o.value);
          if (option && search) change(option.value);
        }
      }}/>
    <div className="compact-picker-options">
      {all && !search && <label><input type="checkbox" checked={items.every(item=>item.selected)} onChange={all}/>{t("Select All")}</label>}
      {!matches.length && <small role="status">{t(items.length ? "No matching employees" : "No available employees")}</small>}
      {matches.map(item=>multiple
        ? <label key={item.value}><input type="checkbox" checked={item.selected} disabled={item.disabled} onChange={()=>change(item.value)}/>{item.label}</label>
        : <button type="button" key={item.value} data-employee-option={item.value}
            disabled={item.disabled} aria-pressed={item.selected} onClick={()=>change(item.value)}>{item.label}</button>)}
    </div>
  </>;
}

export function YearNavigation({year, setYear, first=2000, last=2100}: {
  year:number; setYear:(year:number)=>void; first?:number; last?:number;
}) {
  const {t, language} = useUiLanguage();
  const start = Math.max(first, Math.min(last-100,year-50));
  return <div className="compact-picker-year">
    <button type="button" disabled={year<=first} aria-label={t("Previous year")} onClick={()=>setYear(year-1)}>‹</button>
    <select aria-label={t("Year")} value={year} onChange={e=>setYear(Number(e.target.value))}>
      {Array.from({length:Math.min(101,last-start+1)},(_,i)=>start+i).map(y=>
        <option key={y} value={y}>{y.toLocaleString(language,{useGrouping:false})}</option>)}
    </select>
    <button type="button" disabled={year>=last} aria-label={t("Next year")} onClick={()=>setYear(year+1)}>›</button>
  </div>;
}

export function monthOptions(year:number, language:string, render:(value:string, label:string)=>ReactNode) {
  return Array.from({length:12}, (_,index)=>{
    const value=String(year).padStart(4,"0")+"-"+String(index+1).padStart(2,"0");
    return render(value,formatReferencedMonth(value,language));
  });
}
