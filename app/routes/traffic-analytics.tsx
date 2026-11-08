import { useMemo, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

type Period = "Second" | "Minute" | "Hour" | "Day" | "Month" | "Year";
type Unit = "Mbps" | "Gbps" | "MB" | "GB";
type View = "overview" | "customers" | "routers" | "zones" | "history";

const base = [42,55,48,72,68,91,83,105,98,126,112,142,130,160,148,176];
const customers = [
  ["JBD-10021","Customer 01",82.4],["JBD-10034","Customer 02",74.8],["JBD-10057","Customer 03",68.2],
  ["JBD-10068","Customer 04",61.7],["JBD-10072","Customer 05",57.3],["JBD-10089","Customer 06",51.6],
  ["JBD-10102","Customer 07",46.1],["JBD-10118","Customer 08",42.5],["JBD-10129","Customer 09",38.8],["JBD-10145","Customer 10",34.2]
] as const;
const routers = [["MikroTik-01",420,86],["MikroTik-02",365,72],["MikroTik-03",310,64],["MikroTik-04",285,58],["MikroTik-05",240,49]] as const;
const zones = [["Zone A",680,142],["Zone B",540,116],["Zone C",420,91],["Zone D",310,67]] as const;

export default function TrafficAnalyticsPage() {
  const { t } = useUiLanguage();
  const [period,setPeriod]=useState<Period>("Minute");
  const [traffic,setTraffic]=useState("Both");
  const [unit,setUnit]=useState<Unit>("Mbps");
  const [range,setRange]=useState("last-15");
  const [refresh,setRefresh]=useState("off");
  const [router,setRouter]=useState("All Routers");
  const [zone,setZone]=useState("All Zones");
  const [customer,setCustomer]=useState("All Customers");
  const [view,setView]=useState<View>("overview");
  const seconds:Record<Period,number>={Second:1,Minute:60,Hour:3600,Day:86400,Month:2592000,Year:31536000};
  const factor=unit==="Gbps"?1000:unit==="MB"?8/seconds[period]:unit==="GB"?8000/seconds[period]:1;
  const points=useMemo(()=>base.map((v,i)=>({download:v/factor,upload:Math.round(v*(.26+(i%4)*.035)/factor)})),[factor]);
  const peak=Math.max(1,...points.map(p=>traffic==="Upload"?p.upload:traffic==="Download"?p.download:p.download+p.upload));
  const totalDown=points.reduce((a,p)=>a+p.download,0),totalUp=points.reduce((a,p)=>a+p.upload,0);
  const w=820,h=260,pad=34;
  const xy=(v:number,i:number)=>`${pad+i*(w-2*pad)/(points.length-1)},${h-pad-v/peak*(h-2*pad)}`;
  const line=(key:"download"|"upload")=>points.map((p,i)=>`${i?"L":"M"}${xy(p[key],i)}`).join(" ");
  const exportCsv=()=>{
    const rows=[["Interval","Download","Upload","Unit"],...points.map((p,i)=>[String(i+1),p.download.toFixed(2),p.upload.toFixed(2),unit])];
    const blob=new Blob([rows.map(r=>r.join(",")).join("\n")],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="jupiterbd-traffic-demo.csv";a.click();URL.revokeObjectURL(url);
  };
  const tabs:View[]=["overview","customers","routers","zones","history"];
  return <main className="traffic-analytics-page" style={{maxWidth:1280,margin:"0 auto",display:"grid",gap:15,color:"#173047"}}>
    <style>{`
      .traffic-analytics-page{width:100%;min-width:0}
      .traffic-analytics-page *{min-width:0}
      .traffic-analytics-page .traffic-tabs{max-width:100%;overflow-x:auto;flex-wrap:nowrap!important;padding-bottom:4px;-webkit-overflow-scrolling:touch}
      .traffic-analytics-page .traffic-tabs button{flex:0 0 auto;white-space:nowrap}
      .traffic-analytics-page .traffic-filters{grid-template-columns:repeat(4,minmax(0,1fr))!important}
      .traffic-analytics-page .traffic-metrics{grid-template-columns:repeat(4,minmax(0,1fr))!important}
      .traffic-analytics-page .traffic-detail-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}
      .traffic-analytics-page .traffic-chart{overflow:hidden}
      .traffic-analytics-page .traffic-chart svg{display:block;min-width:0!important;width:100%;height:auto}
      .traffic-analytics-page .traffic-table-wrap{width:100%;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
      .traffic-analytics-page table{min-width:520px}
      @media(max-width:900px){
        .traffic-analytics-page .traffic-filters{grid-template-columns:repeat(2,minmax(0,1fr))!important}
        .traffic-analytics-page .traffic-metrics{grid-template-columns:repeat(2,minmax(0,1fr))!important}
        .traffic-analytics-page .traffic-detail-grid{grid-template-columns:minmax(0,1fr)!important}
      }
      @media(max-width:620px){
        .traffic-analytics-page{gap:10px!important}
        .traffic-analytics-page>header{align-items:stretch!important}
        .traffic-analytics-page>header>div{width:100%}
        .traffic-analytics-page>header h1{font-size:21px!important}
        .traffic-analytics-page>header>button{width:100%;min-height:42px}
        .traffic-analytics-page .traffic-tabs{margin-right:-2px}
        .traffic-analytics-page .traffic-filters{grid-template-columns:minmax(0,1fr)!important}
        .traffic-analytics-page .traffic-metrics{grid-template-columns:repeat(2,minmax(0,1fr))!important}
        .traffic-analytics-page article[style]{padding:12px!important}
        .traffic-analytics-page .traffic-chart svg{min-width:0!important}
      }
      @media(max-width:360px){
        .traffic-analytics-page .traffic-metrics{grid-template-columns:minmax(0,1fr)!important}
      }
    `}</style>
    <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
      <div><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / {t("Network")}</div><h1 style={{fontSize:25,margin:"5px 0"}}>{t("Traffic Analytics")}</h1><div style={{fontSize:12,color:"#64748b"}}>{t("Network traffic overview and usage reports")}</div></div>
      <button type="button" onClick={exportCsv} style={button}>{t("Export CSV")}</button>
    </header>
    <div role="note" style={{padding:12,borderRadius:9,border:"1px solid #f2d18a",background:"#fffbeb",color:"#805500",fontSize:13}}><b>{t("DEMO DATA")}</b> — {t("Illustrative data only. No live router or customer traffic is connected yet. Live figures will replace demo figures after telemetry and accounting integration.")}</div>
    <nav className="traffic-tabs" style={{display:"flex",gap:7,flexWrap:"wrap"}}>{tabs.map(x=><button key={x} type="button" onClick={()=>setView(x)} style={{...tabButton,background:view===x?"#123b59":"#fff",color:view===x?"#fff":"#36536b"}}>{t(x==="overview"?"Overview":x==="customers"?"Customer Usage":x==="routers"?"Router Usage":x==="zones"?"Zone Usage":"Historical Reports")}</button>)}</nav>
    <section style={card}>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:11}}>
        <label style={label}>{t("Time Period")}<select style={input} value={period} onChange={e=>setPeriod(e.target.value as Period)}>{(["Second","Minute","Hour","Day","Month","Year"] as Period[]).map(x=><option key={x} value={x}>{t(x)}</option>)}</select></label>
        <label style={label}>{t("Traffic Type")}<select style={input} value={traffic} onChange={e=>setTraffic(e.target.value)}>{["Both","Download","Upload"].map(x=><option key={x}>{t(x)}</option>)}</select></label>
        <label style={label}>{t("Unit")}<select style={input} value={unit} onChange={e=>setUnit(e.target.value as Unit)}>{(["Mbps","Gbps","MB","GB"] as Unit[]).map(x=><option key={x}>{x}</option>)}</select></label>
        <label style={label}>{t("Date Range")}<select style={input} value={range} onChange={e=>setRange(e.target.value)}><option value="last-15">{t("Last 15 intervals")}</option><option value="today">{t("Today")}</option><option value="week">{t("Last 7 days")}</option><option value="month">{t("This month")}</option><option value="custom">{t("Custom range")}</option></select></label>
        <label style={label}>{t("Router")}<select style={input} value={router} onChange={e=>setRouter(e.target.value)}>{["All Routers",...routers.map(x=>x[0])].map(x=><option key={x}>{t(x)}</option>)}</select></label>
        <label style={label}>{t("Zone")}<select style={input} value={zone} onChange={e=>setZone(e.target.value)}>{["All Zones",...zones.map(x=>x[0])].map(x=><option key={x}>{t(x)}</option>)}</select></label>
        <label style={label}>{t("Customer")}<select style={input} value={customer} onChange={e=>setCustomer(e.target.value)}>{["All Customers",...customers.map(x=>x[0])].map(x=><option key={x}>{t(x)}</option>)}</select></label>
        <label style={label}>{t("Auto Refresh")}<select style={input} value={refresh} onChange={e=>setRefresh(e.target.value)}>{[["off","Off"],["5","5 sec"],["10","10 sec"],["30","30 sec"],["60","1 min"]].map(([v,x])=><option value={v} key={v}>{t(x)}</option>)}</select></label>
      </div>
      {range==="custom"&&<div style={{display:"flex",gap:12,marginTop:12,flexWrap:"wrap"}}><label style={label}>{t("From")}<input type="date" style={input}/></label><label style={label}>{t("To")}<input type="date" style={input}/></label></div>}
      <div style={{fontSize:12,color:"#718096",marginTop:10}}>{t("Filters are presentation examples until the live traffic data source is connected.")}</div>
    </section>
    {view==="overview"&&<>
      <section className="traffic-metrics" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12}}>
        <Metric title={t("Total Download")} value={totalDown.toFixed(1)} unit={unit} detail={t("Demo aggregate")}/>
        <Metric title={t("Total Upload")} value={totalUp.toFixed(1)} unit={unit} detail={t("Demo aggregate")}/>
        <Metric title={t("Combined Traffic")} value={(totalDown+totalUp).toFixed(1)} unit={unit} detail={t("Download + Upload")}/>
        <Metric title={t("Peak Download")} value={Math.max(...points.map(p=>p.download)).toFixed(1)} unit={unit} detail={t("Highest demo interval")}/>
      </section>
      <section className="traffic-chart" style={card}><div style={{display:"flex",justifyContent:"space-between",flexWrap:"wrap",gap:8}}><div><h2 style={h2}>{t(period)} {t("Traffic Trend")}</h2><p style={sub}>{t("Download and upload over selected intervals")}</p></div><div style={{fontSize:12}}><span style={{color:"#087f83"}}>● {t("Download")}</span>　<span style={{color:"#7c3aed"}}>● {t("Upload")}</span></div></div>
        <div style={{overflowX:"auto"}}><svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={t("Demo traffic line chart")} style={{width:"100%",minWidth:540,height:"auto",marginTop:10}}>{[0,1,2,3].map(i=><g key={i}><line x1={pad} x2={w-pad} y1={pad+i*(h-2*pad)/3} y2={pad+i*(h-2*pad)/3} stroke="#e7edf2"/><text x="2" y={pad+i*(h-2*pad)/3+4} fontSize="10" fill="#718096">{Math.round(peak*(1-i/3))}</text></g>)}{traffic!=="Upload"&&<path d={line("download")} fill="none" stroke="#087f83" strokeWidth="3"/>}{traffic!=="Download"&&<path d={line("upload")} fill="none" stroke="#7c3aed" strokeWidth="3"/>}{points.map((_,i)=><text key={i} x={pad+i*(w-2*pad)/(points.length-1)} y={h-5} textAnchor="middle" fontSize="9" fill="#718096">{i+1}</text>)}</svg></div>
      </section>
      <section className="traffic-detail-grid" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(260px,1fr))",gap:12}}>
        <article style={card}><h2 style={h2}>{t("Download / Upload Ratio")}</h2><div style={{display:"flex",alignItems:"center",gap:18,marginTop:16}}><div style={{width:120,height:120,borderRadius:"50%",background:`conic-gradient(#087f83 0 ${totalDown/(totalDown+totalUp)*100}%,#7c3aed 0)`,display:"grid",placeItems:"center",flexShrink:0}}><div style={{width:72,height:72,borderRadius:"50%",background:"white"}}/></div><div style={{fontSize:13,lineHeight:2}}><div style={{color:"#087f83"}}>● {t("Download")} {Math.round(totalDown/(totalDown+totalUp)*100)}%</div><div style={{color:"#7c3aed"}}>● {t("Upload")} {Math.round(totalUp/(totalDown+totalUp)*100)}%</div></div></div></article>
        <article style={card}><h2 style={h2}>{t("Top 10 Data Usage Customers")}</h2><div style={{display:"grid",gap:9,marginTop:12}}>{customers.map((c,i)=><div key={c[0]}><div style={{display:"flex",justifyContent:"space-between",fontSize:12}}><span>{i+1}. {c[0]}</span><b>{c[2]} GB</b></div><div style={barTrack}><div style={{...barFill,width:`${c[2]/90*100}%`}}/></div></div>)}</div></article>
      </section>
    </>}
    {view==="customers"&&<section style={card}><h2 style={h2}>{t("Customer Usage (GB)")}</h2><DataTable headers={[t("Customer ID"),t("Customer"),t("Download (GB)"),t("Upload (GB)"),t("Total (GB)")]} rows={customers.map((c,i)=>[c[0],c[1],(c[2]*.78).toFixed(1),(c[2]*.22).toFixed(1),c[2].toFixed(1)])}/></section>}
    {view==="routers"&&<section style={card}><h2 style={h2}>{t("Router-wise Traffic")}</h2><DataTable headers={[t("Router"),t("Download (Mbps)"),t("Upload (Mbps)"),t("Total (Mbps)")]} rows={routers.map(r=>[r[0],String(r[1]),String(r[2]),String(r[1]+r[2])])}/></section>}
    {view==="zones"&&<section style={card}><h2 style={h2}>{t("Zone-wise Traffic")}</h2><DataTable headers={[t("Zone"),t("Download (Mbps)"),t("Upload (Mbps)"),t("Total (Mbps)")]} rows={zones.map(r=>[r[0],String(r[1]),String(r[2]),String(r[1]+r[2])])}/></section>}
    {view==="history"&&<section style={card}><h2 style={h2}>{t("Historical Traffic Reports")}</h2><p style={sub}>{t("Historical report views: second, minute, hour, day, month and year. Current table is illustrative until the accounting collector is connected.")}</p><DataTable headers={[t("Period"),t("Download"),t("Upload"),t("Status")]} rows={(["Second","Minute","Hour","Day","Month","Year"] as Period[]).map(p=>[t(p),t("Demo data"),t("Demo data"),t("Not live")])}/></section>}
    <footer style={{fontSize:12,color:"#718096"}}>{t("Selected period:")} {t(period)} · {t("Router:")} {t(router)} · {t("Zone:")} {t(zone)} · {t("Customer:")} {t(customer)} · {t("Refresh preference:")} {t(refresh==="off"?"Off":refresh==="60"?"1 min":refresh+" sec")}. {t("Automatic refresh and live filtering activate after the telemetry API is configured.")}</footer>
  </main>;
}
function Metric({title,value,unit,detail}:{title:string,value:string,unit:string,detail:string}){return <article style={card}><div style={{fontSize:12,color:"#64748b"}}>{title}</div><strong style={{display:"block",fontSize:24,margin:"7px 0"}}>{value} <small style={{fontSize:12,fontWeight:500}}>{unit}</small></strong><div style={{fontSize:11,color:"#8795a3"}}>{detail}</div></article>}
function DataTable({headers,rows}:{headers:string[],rows:string[][]}){return <div className="traffic-table-wrap" style={{overflowX:"auto",marginTop:12}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr>{headers.map(h=><th key={h} style={{textAlign:"left",padding:10,background:"#f3f7fa",borderBottom:"1px solid #dce5ed"}}>{h}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j} style={{padding:10,borderBottom:"1px solid #edf1f4"}}>{v}</td>)}</tr>)}</tbody></table></div>}
const card:React.CSSProperties={background:"#fff",border:"1px solid #dce5ed",borderRadius:12,padding:16};
const input:React.CSSProperties={display:"block",width:"100%",boxSizing:"border-box",marginTop:5,height:39,padding:"0 9px",border:"1px solid #d4dee7",borderRadius:8,background:"#fff"};
const label:React.CSSProperties={display:"block",fontSize:12,fontWeight:700};
const button:React.CSSProperties={border:0,borderRadius:8,padding:"10px 14px",background:"#087f83",color:"#fff",fontWeight:700,cursor:"pointer"};
const tabButton:React.CSSProperties={border:"1px solid #d7e1e9",borderRadius:8,padding:"9px 13px",fontSize:12,fontWeight:700,cursor:"pointer"};
const h2:React.CSSProperties={fontSize:16,margin:0};
const sub:React.CSSProperties={fontSize:12,color:"#718096",margin:"5px 0 0"};
const barTrack:React.CSSProperties={height:6,background:"#edf2f6",borderRadius:8,marginTop:4,overflow:"hidden"};
const barFill:React.CSSProperties={display:"block",height:"100%",background:"#087f83",borderRadius:8};
