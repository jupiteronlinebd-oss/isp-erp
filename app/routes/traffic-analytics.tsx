import { useMemo, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

type Period = "Second" | "Minute" | "Hour" | "Day" | "Month" | "Year";
type Unit = "Mbps" | "Gbps" | "MB" | "GB";

const demo = [42, 55, 48, 72, 68, 91, 83, 105, 98, 126, 112, 142, 130, 160, 148, 176];

export default function TrafficAnalyticsPage() {
  const { t } = useUiLanguage();
  const [period, setPeriod] = useState<Period>("Minute");
  const [traffic, setTraffic] = useState("Both");
  const [unit, setUnit] = useState<Unit>("Mbps");
  const [range, setRange] = useState("last-15");
  const [refresh, setRefresh] = useState("off");
  const [scope, setScope] = useState("All Routers");
  const periodSeconds: Record<Period, number> = { Second: 1, Minute: 60, Hour: 3600, Day: 86400, Month: 2592000, Year: 31536000 };
  const scale = unit === "Gbps" ? 1000 : unit === "MB" ? 8 / periodSeconds[period] : unit === "GB" ? 8000 / periodSeconds[period] : 1;
  const points = useMemo(() => demo.map((v, i) => ({ download: v / scale, upload: Math.round(v * (.26 + (i % 4) * .035) / scale) })), [scale]);
  const max = Math.max(1, ...points.map((x) => traffic === "Upload" ? x.upload : traffic === "Download" ? x.download : x.download + x.upload));
  const width = 800, height = 260, pad = 28;
  const xy = (value: number, index: number) => `${pad + index * (width - 2 * pad) / (points.length - 1)},${height - pad - value / max * (height - 2 * pad)}`;
  const line = (key: "download" | "upload") => points.map((p, i) => `${i ? "L" : "M"}${xy(p[key], i)}`).join(" ");
  const exportCsv = () => {
    const rows = [[t("Time"), t("Download"), t("Upload"), t("Unit")], ...points.map((p, i) => [String(i + 1), p.download.toFixed(2), p.upload.toFixed(2), unit])];
    const blob = new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob), a = document.createElement("a"); a.href = url; a.download = "traffic-analytics-demo.csv"; a.click(); URL.revokeObjectURL(url);
  };
  return <main style={{ maxWidth: 1250, margin: "0 auto", display: "grid", gap: 16, color: "#173047" }}>
    <header style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 12, alignItems: "center" }}><div><div style={{ color: "#64748b", fontSize: 12 }}>JupiterBD ERP / {t("Network")}</div><h1 style={{ margin: "6px 0", fontSize: 26 }}>{t("Network Traffic Analytics")}</h1><span style={{ color: "#64748b", fontSize: 13 }}>{t("Demo Preview")}</span></div><button type="button" onClick={exportCsv} style={button}>{t("Export CSV")}</button></header>
    <div role="note" style={{ border: "1px solid #f4d28a", borderRadius: 9, background: "#fffbeb", padding: 12, color: "#855800", fontSize: 13 }}>{t("Illustrative demo data only. Live traffic requires a configured MikroTik/RADIUS telemetry API.")}</div>
    <section style={{ ...card, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(145px,1fr))", gap: 12 }}>
      <label style={label}>{t("Time Period")}<select style={input} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>{(["Second", "Minute", "Hour", "Day", "Month", "Year"] as Period[]).map((x) => <option key={x}>{t(x)}</option>)}</select></label>
      <label style={label}>{t("Traffic Type")}<select style={input} value={traffic} onChange={(e) => setTraffic(e.target.value)}>{["Both", "Download", "Upload"].map((x) => <option key={x}>{t(x)}</option>)}</select></label>
      <label style={label}>{t("Display Unit")}<select style={input} value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>{(["Mbps", "Gbps", "MB", "GB"] as Unit[]).map((x) => <option key={x}>{x}</option>)}</select></label>
      <label style={label}>{t("Date Range")}<select style={input} value={range} onChange={(e) => setRange(e.target.value)}><option value="last-15">{t("Last 15 intervals")}</option><option value="today">{t("Today")}</option><option value="custom">{t("Custom range")}</option></select></label>
      {range === "custom" && <><label style={label}>{t("From")}<input style={input} type="date" /></label><label style={label}>{t("To")}<input style={input} type="date" /></label></>}
      <label style={label}>{t("Router / Zone / Customer")}<select style={input} value={scope} onChange={(e) => setScope(e.target.value)}>{["All Routers", "All Zones", "All Customers"].map((x) => <option key={x}>{t(x)}</option>)}</select></label>
      <label style={label}>{t("Auto Refresh")}<select style={input} value={refresh} onChange={(e) => setRefresh(e.target.value)}>{[["off", "Off"], ["5", "5 sec"], ["10", "10 sec"], ["30", "30 sec"], ["60", "1 min"]].map(([v, x]) => <option value={v} key={v}>{t(x)}</option>)}</select></label>
    </section>
    <section style={card}><div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}><div><h2 style={{ margin: 0, fontSize: 17 }}>{t(period)} {t("Traffic Graph")}</h2><p style={{ margin: "5px 0 0", color: "#64748b", fontSize: 12 }}>{t("Demo data; live data will appear after network integration.")}</p></div><div style={{ display: "flex", gap: 12, fontSize: 12 }}><span style={{ color: "#087f83" }}>● {t("Download")}</span><span style={{ color: "#7c3aed" }}>● {t("Upload")}</span></div></div>
      <div style={{ width: "100%", overflowX: "auto", marginTop: 14 }}><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t("Illustrative traffic graph")} style={{ width: "100%", minWidth: 520, height: "auto"}}>{[0,1,2,3].map((i) => <g key={i}><line x1={pad} x2={width-pad} y1={pad+i*(height-2*pad)/3} y2={pad+i*(height-2*pad)/3} stroke="#e8edf2"/><text x="2" y={pad+i*(height-2*pad)/3+4} fill="#718096" fontSize="10">{Math.round(max*(1-i/3))} {unit}</text></g>)}{traffic !== "Upload" && <path d={line("download")} fill="none" stroke="#087f83" strokeWidth="3" strokeLinejoin="round"/>}{traffic !== "Download" && <path d={line("upload")} fill="none" stroke="#7c3aed" strokeWidth="3" strokeLinejoin="round"/>}{points.map((_,i)=><text key={i} x={pad+i*(width-2*pad)/(points.length-1)} y={height-5} textAnchor="middle" fill="#718096" fontSize="9">{i+1}</text>)}</svg></div>
    </section>
    <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 12 }}>{[["Download", "download"], ["Upload", "upload"]].map(([name,key]) => { const sum = points.reduce((a,p)=>a+p[key as "download"|"upload"],0); return <article key={name} style={card}><small style={{ color: "#64748b" }}>{t(name)} · {t("Illustrative total")}</small><strong style={{ display: "block", fontSize: 22, marginTop: 5 }}>{sum.toFixed(1)} {unit}</strong></article>; })}</section>
    <p style={{ margin: 0, color: "#718096", fontSize: 12 }}>{t("Period selected:")} {t(period)} · {t("Scope:")} {t(scope)} · {t("Refresh:")} {t(refresh === "off" ? "Off" : refresh === "60" ? "1 min" : `${refresh} sec`)}. {t("Selected filters affect demo presentation only until live telemetry is connected.")}</p>
  </main>;
}

const card: React.CSSProperties = { background: "white", border: "1px solid #dce5ed", borderRadius: 12, padding: 16 };
const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", marginTop: 5, height: 40, padding: "0 10px", border: "1px solid #d4dee7", borderRadius: 8, background: "white" };
const label: React.CSSProperties = { display: "block", fontSize: 12, fontWeight: 700 };
const button: React.CSSProperties = { border: 0, borderRadius: 8, padding: "10px 14px", background: "#087f83", color: "white", fontWeight: 700, cursor: "pointer" };
