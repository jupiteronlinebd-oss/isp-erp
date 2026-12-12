import { useEffect, useId, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { publishCustomerUpdate } from "../lib/customer-updates";
import { useUiLanguage } from "../lib/use-ui-language";

type Receipt = {
  customerId: number; customerName: string; invoiceId: number; paymentId: number;
  amount: number; discount: number; snapshot: string;
};

export function ReceiveCancel({ customerId, customerName, invoiceId, paymentId, amount, discount, snapshot }: Receipt) {
  const { language, t } = useUiLanguage(), bn = language === "bn";
  const revalidator = useRevalidator();
  const dialog = useRef<HTMLDialogElement>(null), lock = useRef(false);
  const titleId = useId();
  const [opened, setOpened] = useState(false);
  const [review, setReview] = useState(false);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (opened) dialog.current?.showModal();
  }, [opened]);
  useEffect(() => {
    if (opened) {
      if (review) reviewHeading.current?.focus();
      else reasonField.current?.focus();
    }
  }, [opened, review]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const unknown = bn ? "বাতিল নিশ্চিত হয়নি। পুনরায় চেষ্টা করার আগে আদায়ের ইতিহাস ও নগদ হিসাব মিলিয়ে নিন।" : "Unable to confirm. Check payment history and the cash ledger before retrying.";
  const label = bn ? "আদায় বাতিল" : "Receive Cancel";
  const danger = "var(--jos-danger, #c53043)";
  const button = { background: "transparent", color: "inherit", border: "1px solid currentColor", borderRadius: 6, padding: "7px 12px", cursor: "pointer" };
  function open() {
    if (lock.current) return;
    setReview(false);
    setReason("");
    setOpened(true);
  }
  async function confirm() {
    if (lock.current || !review || !reason.trim()) return;
    lock.current = true;
    setBusy(true);
    try {
      const response = await fetch("/api/payments/cancel", {
        method:"POST", credentials:"same-origin",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({payment_id:paymentId, invoice_id:invoiceId, customer_id:customerId,
          reason:reason.trim(), confirm:true, expected_snapshot:snapshot})
      });
      const data = await response.json() as {success?:boolean; payment_id?:number};
      if (!response.ok || !data.success || data.payment_id !== paymentId) {
        setError(response.status === 409 || response.status === 403
          ? (bn ? "এই রসিদ এখন বাতিল করা যাবে না। পেজ রিফ্রেশ করুন।" : "Receipt no longer eligible. Refresh and review the entry.")
          : unknown);
        return;
      }
      dialog.current?.close();
      publishCustomerUpdate(customerId, "payment");
      void revalidator.revalidate();
    } catch {
      setError(unknown);
    } finally {
      // Keep this exact confirmation locked until fresh loader data replaces it.
      setBusy(false);
    }
  }
  return <>
    <button type="button" title={label} aria-label={label+" #"+paymentId} disabled={busy || !!error}
      data-menu-key="profile-receive-cancel" onClick={open} style={{ ...button, padding:5, color:danger }}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>
      </svg>
    </button>
    {opened && <dialog ref={dialog} onClose={()=>setOpened(false)} aria-labelledby={titleId} data-erp-style="item:profile-receive-cancel"
      onCancel={event=>{if(busy)event.preventDefault();}}
      style={{ width:"min(410px, 90vw)", maxHeight:"88dvh", overflow:"auto", boxSizing:"border-box", borderRadius:12,
        padding:14, border:"1px solid var(--jos-line,#dbe4ef)", color:"var(--jos-ink, #1e293b)", background:"var(--jos-paper,#fff)",
        textAlign:"start", fontSize:14, lineHeight:1.5, whiteSpace:"normal", overflowWrap:"anywhere", boxShadow:"0 14px 65px #10233f55" }}>
      <form onSubmit={event=>{
        event.preventDefault();
        if (!reason.trim()) return;
        if (review) void confirm();
        else setReview(true);
      }}>
        <h2 id={titleId} ref={reviewHeading} tabIndex={-1} style={{ margin:"0 0 8px", fontSize:16 }}>
          {review ? (bn ? "রসিদ বাতিল নিশ্চিত করবেন?" : "Cancel this receipt?") : label}
        </h2>
        <strong>{customerName} · {t("Receipt")} #{paymentId}</strong>
        <p style={{marginBlock:"4px 10px"}}>{bn ? "বকেয়া বাড়বে" : "Balance due will increase by"} <b>৳{(amount+discount).toFixed(2)}</b></p>
        {review ? <p>{bn ? "বাতিলের কারণ" : "Cancellation reason"} · {reason.trim()}</p> : <label>{bn ? "বাতিলের কারণ" : "Cancellation reason"}
          <textarea ref={reasonField} name="receipt_cancel_reason" required maxLength={500} rows={2}
            style={{ display:"block", width:"100%", boxSizing:"border-box", resize:"vertical", padding:8,
              color:"inherit", background:"transparent", border:"1px solid var(--jos-line,#94a3b8)", borderRadius:6 }}
            value={reason} onChange={event=>setReason(event.currentTarget.value)} />
        </label>}
        {error && <p role="alert">{error}</p>}
        <div style={{ display:"flex", flexWrap:"wrap", gap:8, justifyContent:"end", marginTop:12 }}>
          <button type="button" style={button} disabled={busy} onClick={()=>dialog.current?.close()}>{t("Close")}</button>
          {review && !error && <button type="button" style={button} disabled={busy} onClick={()=>setReview(false)}>{t("Back")}</button>}
          <button key={review ? "confirm" : "next"} type="submit" data-menu-key={review ? "profile-receive-cancel-confirm" : undefined}
            style={{ ...button, background:review?danger:"var(--jos-action,#0088cc)", color:"#fff" }} disabled={busy || !!error || !reason.trim()}>
            {busy ? "…" : !review ? t("Next") : bn ? "বাতিল নিশ্চিত করুন" : "Confirm cancellation"}
          </button>
        </div>
      </form>
    </dialog>}
  </>;
}
