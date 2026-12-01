import { useEffect, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import buildOracleHostInstaller from "../lib/oracle-host-installer";

type HostHealth = { at: string; metrics: Partial<Record<"cpu_percent" | "ram_percent" | "disk_percent" | "uptime_seconds", number>> };
type OracleHostStatus = { activePolling:number|null; assignedPolling:number|null; registered: boolean; host: { connected: boolean; last_seen_at: string | null; version: string | null; health?: HostHealth } };

export default function OracleSetupCard({managed=false}:{managed?:boolean}={}) {
  const { t } = useUiLanguage();
  const [status, setStatus] = useState<OracleHostStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef(false);
  const sequence = useRef(0);
  const downloading = useRef(false);
  const requestController = useRef<AbortController | null>(null);

  const readStatus = async () => {
    if (!active.current || downloading.current) return;
    const current = ++sequence.current;
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    try {
      const response = await fetch("/api/nms", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ operation: "oracle_sync_status",include_poll_count:true }),
      });
      const payload = await response.json() as Record<string, any>;
      if (!active.current || current !== sequence.current) return;
      if (!response.ok || payload.success !== true || typeof payload.registered !== "boolean" ||
          !payload.host || typeof payload.host.connected !== "boolean") throw new Error("status_unavailable");
      setStatus({ assignedPolling:Number.isSafeInteger(payload.assigned_polling)?payload.assigned_polling:null,activePolling:Number.isSafeInteger(payload.active_polling)?payload.active_polling:null, registered: payload.registered, host: {
        connected: payload.host.connected,
        last_seen_at: typeof payload.host.last_seen_at === "string" ? payload.host.last_seen_at : null,
        version: typeof payload.host.version === "string" ? payload.host.version : null,
        health: payload.host.connected && typeof payload.host.health?.at === "string" && Number.isFinite(Date.parse(payload.host.health.at)) && payload.host.health.metrics ? payload.host.health : undefined,
      } });
      setNotice(currentNotice => currentNotice === "Could not check the Oracle connection. Try again." ? "" : currentNotice);
    } catch {
      if (!active.current || current !== sequence.current || controller.signal.aborted) return;
      setStatus(null);
      setNotice("Could not check the Oracle connection. Try again.");
    }
  };

  useEffect(() => {
    active.current = true;
    void readStatus();
    const timer = window.setInterval(() => void readStatus(), 15000);
    return () => {
      active.current = false;
      ++sequence.current;
      requestController.current?.abort();
      window.clearInterval(timer);
    };
  }, []);

  const downloadInstaller = async () => {
    if (!active.current || downloading.current) return;
    downloading.current = true;
    const current = ++sequence.current;
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    setBusy(true);
    setNotice("");
    let payload: any = null;
    let generated: { filename: string; script: string } | null = null;
    let downloadUrl: string | null = null;
    let downloaded = false;
    try {
      const response = await fetch("/api/nms", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ operation: "oracle_sync_installer" }),
      });
      payload = await response.json() as Record<string, any>;
      if (!active.current || current !== sequence.current) return;
      if (!response.ok || payload.success !== true || !payload.installer || typeof payload.installer !== "object") throw new Error("installer_unavailable");
      generated = await buildOracleHostInstaller({ origin: window.location.origin, payload: payload.installer });
      payload.installer.oracle_key = null;
      if (!active.current || current !== sequence.current) return;
      const file = new Blob([generated.script], { type: "text/x-shellscript;charset=utf-8" });
      generated.script = "";
      downloadUrl = URL.createObjectURL(file);
      const anchor = document.createElement("a");
      anchor.href = downloadUrl;
      anchor.download = generated.filename;
      anchor.click();
      const completedUrl = downloadUrl;
      window.setTimeout(() => URL.revokeObjectURL(completedUrl), 1000);
      downloadUrl = null;
      downloaded = true;
      setNotice("Oracle setup script downloaded. Run it once on Oracle Ubuntu.");
    } catch {
      if (active.current && current === sequence.current && !controller.signal.aborted) setNotice("Could not prepare Oracle setup. Please try again.");
    } finally {
      if (payload?.installer && typeof payload.installer === "object") payload.installer.oracle_key = null;
      if (generated) generated.script = "";
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      downloading.current = false;
      if (active.current && current === sequence.current) {
        setBusy(false);
        if (downloaded) void readStatus();
      }
    }
  };

  const lastSeen = status?.host.last_seen_at;
  const lastSeenDate = lastSeen ? new Date(/Z$|[+-]\d{2}:\d{2}$/.test(lastSeen) ? lastSeen : lastSeen.replace(" ", "T") + "Z") : null;
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const lastSeenLabel = lastSeenDate && !Number.isNaN(lastSeenDate.getTime()) ? dateFormat.format(lastSeenDate) : null;
  const health = status?.host.health;
  const percent = new Intl.NumberFormat(undefined, {style:"percent",maximumFractionDigits:1});
  const button: React.CSSProperties = { padding: "9px 14px", border: 0, borderRadius: 8, background: "#1e415c", color: "#fff", fontWeight: 700, cursor: "pointer" };

  return <section id="mikrotik-oracle-setup" data-section-key="mikrotik-oracle-setup" style={{ display: "grid", gap: 9, padding: 14, border: "1px solid #cbd5e1", borderRadius: 10, scrollMarginTop: 20 }}>
    <h2 style={{ margin: 0, fontSize: 17 }}>{t(managed?"Collector node":"Oracle setup (one time)")}</h2>
    {!managed&&<p style={{ margin: 0, fontSize: 13 }}>{t("Run one setup script on Oracle Ubuntu for this ERP. Afterwards, saved router connections and IP or port changes sync automatically.")}</p>}
    <div role="status" style={{ fontSize: 13 }}><strong>{t(status === null ? notice ? "Oracle status unavailable" : "Checking Oracle connection…" : !status.registered ? "Oracle setup not started" : status.host.connected ? "Oracle config sync connected" : "Waiting for Oracle config sync")}</strong>{lastSeenLabel && <div>{t("Last Oracle config sync")}: {lastSeenLabel}</div>}</div>
    {status&&<dl data-section-key="collector-live-status">
      <dt>{t("Collector node")}</dt><dd>{t(status.host.connected?"Online":status.registered?"Offline":"Not enrolled")}</dd>
      <dt>{t("Last heartbeat")}</dt><dd>{lastSeenLabel??"—"}</dd>
      <dt>{t("Active SNMP polling")}</dt><dd>{status.activePolling??"—"}</dd>
      <dt>{t("Assigned SNMP polling devices")}</dt><dd>{status.assignedPolling??"—"}</dd>
      <dt>{t("Collector version")}</dt><dd><code title={status.host.version??undefined}>{status.host.version?.slice(0,12)??"—"}</code></dd>
    </dl>}
    {health && <div aria-label={t("Host health")}>
      <strong>{t("Host health")}</strong> <time dateTime={health.at}>{dateFormat.format(new Date(health.at))}</time>
      <dl style={{display:"flex",gap:16,flexWrap:"wrap"}}>
        {([["CPU","cpu_percent"],["RAM","ram_percent"],["Root disk","disk_percent"]] as const).map(([label,key])=>
          <div key={key}><dt>{t(label)}</dt><dd>{typeof health.metrics[key] === "number" ? percent.format(health.metrics[key] / 100) : t("Unavailable")}</dd></div>)}
        <div><dt>{t("Uptime")}</dt><dd>{typeof health.metrics.uptime_seconds === "number" ? new Intl.NumberFormat(undefined,{style:"unit",unit:"minute"}).format(Math.floor(health.metrics.uptime_seconds / 60)) : t("Unavailable")}</dd></div>
      </dl></div>}
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {!managed&&<button name="oracle-setup-download" type="button" disabled={busy} style={button} onClick={() => void downloadInstaller()}>{t(busy ? "Preparing setup…" : "Download Oracle setup")}</button>}
      <button name="oracle-setup-status" type="button" disabled={busy} onClick={() => void readStatus()}>{t("Refresh status")}</button>
    </div>
    {managed?<details><summary>{t("Manual recovery installer")}</summary><button type="button" disabled={busy} onClick={()=>void downloadInstaller()}>{t("Download Oracle setup")}</button></details>:<small>{t("Run once on Oracle Ubuntu. No separate Oracle install is needed for each router.")}</small>}
    {notice && <p role="status" style={{ margin: 0, fontSize: 13 }}>{t(notice)}</p>}
  </section>;
}

