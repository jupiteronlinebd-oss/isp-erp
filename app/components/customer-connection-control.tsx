import { useEffect, useState } from "react";

type Control = { desired_state: "on" | "off"; sync_state: "pending" | "synced" | "failed"; version: number };
/** Desired state is a queued request, not proof of an applied MikroTik action. */
export function CustomerConnectionControl({ customerId }: { customerId: number }) {
  const [control, setControl] = useState<Control | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    setReady(false);
    setError("");
    fetch("/api/customer-connection-control?customer_id=" + encodeURIComponent(customerId), { credentials: "same-origin" })
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Connection status unavailable");
        return result;
      })
      .then(result => { if (active) { setControl(result.data); setReady(true); } })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : "Connection status unavailable"); });
    return () => { active = false; };
  }, [customerId]);
  async function requestState(state: "on" | "off") {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/customer-connection-control", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customer_id: customerId, desired_state: state, expected_version: control?.version ?? 0 })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Request failed");
      setControl({ desired_state: state, sync_state: "pending", version: result.version });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally { setBusy(false); }
  }
  return <div aria-label="MikroTik connection control" style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
    <div style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
      <button type="button" disabled={!ready || busy || control?.desired_state === "on"} onClick={() => requestState("on")}>ON</button>
      <button type="button" disabled={!ready || busy || control?.desired_state === "off"} onClick={() => requestState("off")}>OFF</button>
      <small aria-live="polite">{!ready ? "Loading connection control…" : !control ? "Not configured" : control.sync_state === "synced" ? "Synced" : control.sync_state === "failed" ? "Sync failed" : "Pending MikroTik sync"}</small>
    </div>
    {error && <small role="alert" style={{ color: "crimson" }}>{error}</small>}
  </div>;
}
