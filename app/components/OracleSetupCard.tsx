import { useEffect, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import buildOracleHostInstaller from "../lib/oracle-host-installer";

type OracleHostStatus = { registered: boolean; host: { connected: boolean; last_seen_at: string | null; version: string | null } };

export default function OracleSetupCard() {
  const { t } = useUiLanguage();
  const [status, setStatus] = useState<OracleHostStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [plainPolicy, setPlainPolicy] = useState<"keep"|"enable"|"disable">("keep");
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
        body: JSON.stringify({ operation: "oracle_sync_status" }),
      });
      const payload = await response.json();
      if (!active.current || current !== sequence.current) return;
      if (!response.ok || payload.success !== true || typeof payload.registered !== "boolean" ||
          !payload.host || typeof payload.host.connected !== "boolean") throw new Error("status_unavailable");
      setStatus({ registered: payload.registered, host: {
        connected: payload.host.connected,
        last_seen_at: typeof payload.host.last_seen_at === "string" ? payload.host.last_seen_at : null,
        version: typeof payload.host.version === "string" ? payload.host.version : null,
      } });
      setNotice(currentNotice => currentNotice === "Could not check the Network Collector connection. Try again." ? "" : currentNotice);
    } catch {
      if (!active.current || current !== sequence.current || controller.signal.aborted) return;
      setStatus(null);
      setNotice("Could not check the Network Collector connection. Try again.");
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
      payload = await response.json();
      if (!active.current || current !== sequence.current) return;
      if (!response.ok || payload.success !== true || !payload.installer || typeof payload.installer !== "object") throw new Error("installer_unavailable");
      generated = await buildOracleHostInstaller({ origin: window.location.origin, payload: payload.installer,
        ...(plainPolicy === "keep" ? {} : { allow_public_plain_api: plainPolicy === "enable" }) });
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
      setNotice("Collector setup script downloaded. Run it once on the collector Ubuntu host.");
    } catch {
      if (active.current && current === sequence.current && !controller.signal.aborted) setNotice("Could not prepare Collector setup. Please try again.");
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
  const lastSeenLabel = lastSeenDate && !Number.isNaN(lastSeenDate.getTime()) ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short" }).format(lastSeenDate) : null;
  const button: React.CSSProperties = { padding: "9px 14px", border: 0, borderRadius: 8, background: "#1e415c", color: "#fff", fontWeight: 700, cursor: "pointer" };

  return <section id="mikrotik-oracle-setup" data-section-key="mikrotik-oracle-setup" style={{ display: "grid", gap: 9, padding: 14, border: "1px solid #cbd5e1", borderRadius: 10, scrollMarginTop: 20 }}>
    <h2 style={{ margin: 0, fontSize: 17 }}>{t("Collector setup (one time)")}</h2>
    <p style={{ margin: 0, fontSize: 13 }}>{t("Run one setup script on the collector Ubuntu host for this ERP. Afterwards, saved router connections and IP or port changes sync automatically.")}</p>
    <div role="status" style={{ fontSize: 13 }}><strong>{t(status === null ? notice ? "Network Collector status unavailable" : "Checking Network Collector connection…" : !status.registered ? "Collector setup not started" : status.host.connected ? "Network Collector config sync connected" : "Waiting for Network Collector config sync")}</strong>{lastSeenLabel && <div>{t("Last Network Collector config sync")}: {lastSeenLabel}</div>}</div>
    <label style={{display:"grid",gap:5,fontSize:13}}>{t("Network Collector local public plain API policy")}
      <select name="oracle-public-plain-api-policy" value={plainPolicy} disabled={busy} onChange={e=>setPlainPolicy(e.target.value as "keep"|"enable"|"disable")}>
        <option value="keep">{t("Keep current policy (disabled for a new host)")}</option>
        <option value="enable">{t("Allow source-restricted public plain API tests")}</option>
        <option value="disable">{t("Disable public plain API tests")}</option>
      </select>
      <small>{t("Public plain API is unencrypted. An authorized collector administrator must run the private setup once to approve this policy; router-by-router installs are not needed. Existing keys are reused.")}</small>
    </label>
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <button name="oracle-setup-download" type="button" disabled={busy} style={button} onClick={() => void downloadInstaller()}>{t(busy ? "Preparing setup…" : "Download Collector setup")}</button>
      <button name="oracle-setup-status" type="button" disabled={busy} onClick={() => void readStatus()}>{t("Refresh status")}</button>
    </div>
    <small>{t("Run once on the collector Ubuntu host. No separate Network Collector install is needed for each router.")}</small>
    {notice && <p role="status" style={{ margin: 0, fontSize: 13 }}>{t(notice)}</p>}
  </section>;
}

