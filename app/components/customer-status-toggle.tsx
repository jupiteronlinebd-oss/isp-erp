import { useState } from "react";
import { useRevalidator } from "react-router";

export function CustomerStatusToggle({ id, status, allowed }: { id: number; status: string; allowed: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const revalidator = useRevalidator();
  if (!allowed || !["active", "inactive"].includes(status)) return null;
  const active = status === "active";
  const toggle = async () => {
    if (busy) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/customers/bulk", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-status", ids: [id], status: active ? "inactive" : "active" })
      });
      const result = await response.json() as { success?: boolean; message?: string };
      if (!response.ok || !result.success) throw new Error(result.message || "Status update failed");
      revalidator.revalidate();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Status update failed");
    } finally { setBusy(false); }
  };
  return <span style={{display:"inline-flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
    <button type="button" disabled={busy} onClick={() => void toggle()} aria-label={active ? "Set customer profile inactive (stops future invoices)" : "Set customer profile active (resumes future billing)"}
      style={{border:"1px solid",borderColor:active?"#16a34a":"#dc2626",borderRadius:20,padding:"7px 12px",fontWeight:700,cursor:busy?"wait":"pointer",background:active?"#dcfce7":"#fee2e2",color:active?"#166534":"#991b1b"}}>
      {busy ? "Saving…" : active ? "Customer: Active" : "Customer: Inactive"}
    </button>
    {message && <small role="alert" style={{color:"#b91c1c"}}>{message}</small>}
  </span>;
}
