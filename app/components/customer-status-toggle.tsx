import { useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate, useRevalidator } from "react-router";

export function CustomerStatusToggle({ id, status, allowed, face, title, style }: { id: number; status: string; allowed: boolean; face?:ReactNode; title?:string; style?:CSSProperties }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const navigate=useNavigate();
  const revalidator = useRevalidator();
  if (!allowed || !["active", "inactive"].includes(status)) return null;
  const active = status === "active";
  const toggle = async () => {
    if (busy) return;
    // This is a billing/customer lifecycle change, NOT the PPPoE ON/OFF switch.
    // Require explicit operator confirmation before changing invoice eligibility.
    if (!window.confirm(active
      ? "Set this customer to Inactive? This affects future invoice eligibility; it does not switch off the MikroTik connection."
      : "Set this customer to Active? This affects future invoice eligibility; it does not switch on the MikroTik connection.")) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/customers/bulk", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-status", ids: [id], status: active ? "inactive" : "active" })
      });
      const result = await response.json() as { success?: boolean; message?: string; code?:string };
      if(!active&&response.status===409&&result.code==="ACTIVATION_REVIEW_REQUIRED"){
        navigate("/customers/"+id+"/edit");
        return;
      }
      if (!response.ok || !result.success) throw new Error(result.message || "Status update failed");
      revalidator.revalidate();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Status update failed");
    } finally { setBusy(false); }
  };
  return <span style={{display:"inline-flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
    <button type="button" title={title} disabled={busy} onClick={() => void toggle()} aria-label={active ? "Set customer billing lifecycle to Inactive (not Internet OFF)" : "Set customer billing lifecycle to Active (not Internet ON)"}
      style={{border:"1px solid",borderColor:active?"#16a34a":"#dc2626",borderRadius:20,borderWidth:2,padding:"10px 17px",minHeight:42,fontSize:14,fontWeight:800,cursor:busy?"wait":"pointer",background:active?"#dcfce7":"#fee2e2",color:active?"#166534":"#991b1b",...style}}>
      {busy ? "Saving…" : face || <span style={{display:"inline-flex",alignItems:"center",gap:6}}>Customer: {active ? "Active" : "Inactive"}</span>}
    </button>
    {message && <small role="alert" style={{color:"#b91c1c"}}>{message}</small>}
  </span>;
}
