import { useEffect, useRef, useState, type FormEvent } from "react";
import { useFetcher } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import "../styles/billing-status-action.css";

export type BillingStatusActionProps = {
  customerId: number;
  customerCode: string;
  customerName: string;
  phone?: string;
  due?: number;
  received?: number;
  expiry?: string;
  period?: string;
  status: "paid" | "partial" | "unpaid" | "no-invoice";
  allowed: boolean;
  canViewPayments?: boolean;
  canEditPayment?: boolean;
  receiptPaymentId?: number | null;
  onUpdated?: () => void;
};

const money = (value: number) => "৳" + value.toLocaleString("en-BD", { maximumFractionDigits: 2 });
const collectionUrl = (customerId: number) => "/billing/collections?customer_id=" + encodeURIComponent(String(customerId));

/** The bill status is the collection action; settlement still belongs to the existing payment API. */
export function BillingStatusAction(props: BillingStatusActionProps) {
  const { t, language } = useUiLanguage();
  const bn = language === "bn";
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => { if (props.status === "paid") setPending(false); }, [props.status]);
  const amount = typeof props.due === "number" && Number.isFinite(props.due) ? " " + money(Math.max(0, props.due)) : "";
  const label = props.status === "paid" ? "✓ " + t("Paid") : props.status === "partial"
    ? t("Partial") + amount : props.status === "no-invoice" ? (bn ? "ইনভয়েস নেই" : "No invoice") : t("Due") + amount;
  const ledgerUrl = "/billing/collections?period=custom&q=" + encodeURIComponent(props.customerCode);
  const hasReceipt = props.canViewPayments && Number.isSafeInteger(props.receiptPaymentId) && Number(props.receiptPaymentId) > 0;

  return <div className="billing-status-action" data-menu-key="billing-status">
    {props.status === "paid" ? <details className="billing-status-menu">
      <summary className="billing-status-button paid" aria-label={`${label}: ${props.customerName}`}>
        {label}<span aria-hidden="true">⌄</span>
      </summary>
      <div className="billing-status-options">
        {hasReceipt ? <a href={`/billing/payment-receipt?payment_id=${props.receiptPaymentId}`} target="_blank" rel="noopener noreferrer">{bn ? "রসিদ দেখুন / প্রিন্ট" : "View / Print Receipt"}</a>
          : <span className="billing-unavailable">{bn ? "অনুমোদিত রসিদ পাওয়া যায়নি" : "Approved receipt unavailable"}</span>}
        {props.canViewPayments && <a href={ledgerUrl}>{bn ? "আদায়ের ইতিহাস" : "Payment History"}</a>}
        {props.canViewPayments && props.canEditPayment && <a href={ledgerUrl}>{bn ? "আদায়ের মন্তব্য সম্পাদনা" : "Edit Payment Notes"}</a>}
        <button type="button" disabled>{bn ? "WhatsApp / SMS রসিদ পাঠানো অনুপলব্ধ" : "WhatsApp / SMS receipt unavailable"}</button>
        <button type="button" disabled>{bn ? "রিফান্ড অনুপলব্ধ" : "Refund unavailable"}</button>
      </div>
    </details> : <button type="button" className={`billing-status-button ${props.status}`}
      data-menu-key="receive-bill" disabled={!props.allowed || props.status === "no-invoice"}
      title={props.allowed ? (bn ? "দ্রুত বিল আদায়" : "Pay Now — Quick Collect") : (bn ? "বিল আদায়ের অনুমতি প্রয়োজন" : "Payment collection permission required")}
      aria-label={`${label}: ${props.customerName}; ${bn ? "দ্রুত বিল আদায়" : "Quick Collect"}`}
      onClick={() => setOpen(true)}><span aria-hidden="true">{props.status === "no-invoice" ? "—" : "▣"}</span>{label}</button>}
    {pending && <small className="billing-pending-note" role="status">{bn ? "আদায় জমা হয়েছে · অনুমোদন বাকি" : "Payment submitted · approval pending"}</small>}
    {open && <QuickCollectDialog key={`${props.customerId}:${props.period || "all"}`} {...props}
      onClose={() => setOpen(false)} onSubmitted={() => { setPending(true); props.onUpdated?.(); }} />}
  </div>;
}

type Invoice = { id: number; customer_id: number; invoice_number: string; amount: number; received: number; status: string; billing_period?: string | null };
type CollectionEntryData = {
  initialCustomer?: { id: number; client_code: string; name: string; phone?: string; expire_date?: string };
  invoices?: Invoice[];
  canCreate?: boolean;
  canDiscount?: boolean;
  canBackdate?: boolean;
  staffId?: number;
};
type Submission = { receipt_id: string | number; applied?: number; advance?: number; due?: number };

/** Reuses the existing scoped collection loader and audited manual-payment endpoint. */
export function QuickCollectDialog(props: BillingStatusActionProps & { onClose: () => void; onSubmitted: () => void }) {
  const { t, language } = useUiLanguage();
  const bn = language === "bn";
  const fetcher = useFetcher<CollectionEntryData>();
  const dialog = useRef<HTMLDialogElement>(null);
  const initialized = useRef(false);
  const posting = useRef(false);
  const mounted = useRef(true);
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [discount, setDiscount] = useState("");
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
  const [paymentDate, setPaymentDate] = useState(today);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const data = fetcher.data;
  const matchedCustomer = Number(data?.initialCustomer?.id) === props.customerId ? data?.initialCustomer : undefined;
  const ready = fetcher.state === "idle" && Boolean(matchedCustomer);
  const invoices = ready ? (data?.invoices || []).filter(invoice => Number(invoice.customer_id) === props.customerId && invoice.status !== "cancelled" &&
    (!props.period || invoice.billing_period === props.period)) : [];
  const selected = invoices.find(invoice => String(invoice.id) === invoiceId);
  const invoiceDue = selected ? Math.max(0, Number(selected.amount) - Number(selected.received || 0)) : 0;

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    void fetcher.load(collectionUrl(props.customerId));
    return () => { mounted.current = false; previous?.focus(); };
  }, [props.customerId]);
  useEffect(() => {
    if (!ready || initialized.current) return;
    initialized.current = true;
    const invoice = invoices.find(item => Number(item.amount) > Number(item.received || 0));
    if (invoice) { setInvoiceId(String(invoice.id)); setAmount(Math.max(0, Number(invoice.amount) - Number(invoice.received || 0)).toFixed(2)); }
  }, [ready, data]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (posting.current || uncertain || submission || !props.allowed || !data?.canCreate || !matchedCustomer || !selected) return;
    const cash = Number(amount), reduction = data.canDiscount ? Number(discount || 0) : 0;
    if (!Number.isFinite(cash) || cash <= 0 || cash > 100000000 || !Number.isFinite(reduction) || reduction < 0 || reduction > invoiceDue || cash + reduction > invoiceDue + 0.00001) {
      setError(bn ? "আদায় ও ছাড়ের পরিমাণ যাচাই করুন।" : "Check the payment amount and discount."); return;
    }
    if (Math.abs(cash * 100 - Math.round(cash * 100)) > 0.00001 || Math.abs(reduction * 100 - Math.round(reduction * 100)) > 0.00001) {
      setError(bn ? "সর্বোচ্চ দুই ঘর দশমিক ব্যবহার করুন।" : "Use at most two decimal places."); return;
    }
    if (reference.trim() && !/^[A-Za-z0-9._/-]{3,100}$/.test(reference.trim())) {
      setError(bn ? "রেফারেন্সে ৩–১০০টি ইংরেজি অক্ষর, সংখ্যা অথবা . _ / - ব্যবহার করুন।" : "Reference must contain 3–100 letters, numbers or . _ / -."); return;
    }
    posting.current = true;
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/payments", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ linked_customer_id: props.customerId, invoice_id: Number(selected.id),
          customer_code: matchedCustomer.client_code, payer_name: matchedCustomer.name, payer_phone: matchedCustomer.phone || props.phone || "",
          amount: cash, discount_amount: reduction, payment_method: method, reference: reference.trim(), notes: notes.trim(),
          payment_date: paymentDate, received_by: data.staffId || null })
      });
      const result = await response.json() as Submission & { success?: boolean; error?: string; unmatched?: boolean };
      if (!mounted.current) return;
      if (!response.ok || !result.success || !result.receipt_id || result.unmatched) {
        // A server error can occur after a write. Do not blindly resubmit an uncertain financial request.
        if (response.status >= 500 || result.unmatched || (response.ok && !result.receipt_id)) setUncertain(true);
        setError(result.error ? t(result.error) : (bn ? "আদায়ের ফল নিশ্চিত করা যায়নি। আদায়ের ইতিহাস দেখুন।" : "Payment outcome could not be confirmed. Check payment history."));
        return;
      }
      setSubmission(result);
      props.onSubmitted();
    } catch {
      if (!mounted.current) return;
      setUncertain(true);
      setError(bn ? "আদায় নিশ্চিত করা যায়নি। আবার জমা দেওয়ার আগে আদায়ের ইতিহাস দেখুন।" : "Could not confirm the payment. Check payment history before submitting again.");
    } finally {
      posting.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  return <dialog ref={dialog} className="quick-collect-dialog" aria-labelledby={`quick-collect-title-${props.customerId}`}
    onCancel={event => { if (posting.current) event.preventDefault(); else props.onClose(); }}
    onClose={() => { if (!posting.current) props.onClose(); }}>
    <div className="quick-collect-content" data-menu-key="quick-collect">
      <header><div><small>{props.period || t("Billing")}</small><h2 id={`quick-collect-title-${props.customerId}`}>{bn ? "দ্রুত বিল আদায়" : "Quick Collect"}</h2></div>
        <button type="button" className="quick-collect-close" disabled={saving} aria-label={t("Close")} onClick={props.onClose}>×</button></header>
      <section className="quick-collect-customer"><div><strong>{props.customerName}</strong><small>{props.customerCode}{props.phone ? " · " + props.phone : ""}</small></div>
        {props.due !== undefined && <div><small>{bn ? "নির্বাচিত মাসের বকেয়া" : "Selected month due"}</small><strong>{money(Math.max(0, props.due))}</strong></div>}</section>
      {submission ? <section className="quick-collect-result" role="status">
        <h3>{bn ? "আদায় জমা হয়েছে" : "Payment submitted"}</h3>
        <p>{bn ? "অনুমোদন বাকি। অনুমোদিত হওয়ার পর Paid স্ট্যাটাস ও রসিদ পাওয়া যাবে।" : "Approval pending. Paid status and the approved receipt become available after approval."}</p>
        <dl><div><dt>{t("Reference")}</dt><dd>{submission.receipt_id}</dd></div>
          {submission.applied !== undefined && <div><dt>{bn ? "বিলে জমা (অনুমোদন বাকি)" : "Applied to invoice (pending)"}</dt><dd>{money(submission.applied)}</dd></div>}
          {Number(submission.advance || 0) > 0 && <div><dt>{t("Advance")}</dt><dd>{money(Number(submission.advance))}</dd></div>}</dl>
        <div className="quick-collect-footer"><a href={"/billing/collections?period=custom&q=" + encodeURIComponent(String(submission.receipt_id))}>{bn ? "আদায়ের তথ্য দেখুন" : "View Payment Entry"}</a>
          <button type="button" onClick={props.onClose}>{t("Done")}</button></div>
      </section> : <>
        {!ready && <p role="status">{bn ? "ইনভয়েসের তথ্য আসছে…" : "Loading invoice details…"}</p>}
        {ready && !data?.canCreate && <p role="alert">{bn ? "বিল আদায়ের অনুমতি প্রয়োজন।" : "Payment collection permission required."}</p>}
        {ready && !invoices.some(invoice => Number(invoice.amount) > Number(invoice.received || 0)) && <p role="status">{bn ? "এই মাসের আদায়যোগ্য বকেয়া নেই। কোনো আদায়ের অনুমোদন বাকি থাকতে পারে।" : "No collectable balance for this month. A payment may already be awaiting approval."}</p>}
        {ready && data?.canCreate && invoices.length > 0 && <form onSubmit={submit}>
          <fieldset disabled={saving || uncertain}>
            <label>{t("Invoice")}<select required value={invoiceId} onChange={event => {
              const invoice = invoices.find(item => String(item.id) === event.target.value);
              setInvoiceId(event.target.value); setDiscount("");
              setAmount(invoice ? Math.max(0, Number(invoice.amount) - Number(invoice.received || 0)).toFixed(2) : "");
            }}><option value="">{t("Select invoice")}</option>{invoices.filter(invoice => Number(invoice.amount) > Number(invoice.received || 0)).map(invoice => <option key={invoice.id} value={invoice.id}>{invoice.invoice_number} · {money(Math.max(0, Number(invoice.amount) - Number(invoice.received || 0)))}</option>)}</select></label>
            <div className="quick-collect-grid">
              <label>{bn ? "আদায়ের পরিমাণ (৳)" : "Amount to collect (৳)"}<input type="number" min="0.01" max={Math.max(0, invoiceDue - Number(discount || 0))} step="0.01" required value={amount} onChange={event => setAmount(event.target.value)} /></label>
              <label>{t("Payment Method")}<select value={method} onChange={event => setMethod(event.target.value)}>{[["cash", "Cash"], ["bkash", "bKash"], ["nagad", "Nagad"], ["rocket", "Rocket"], ["bank", "Bank"], ["bank_transfer", "Bank Transfer"], ["manual_send_money", "Manual Send Money"], ["other", "Other"]].map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>
              <label>{bn ? "ট্রানজেকশন / রেফারেন্স" : "Transaction / Reference"}<input value={reference} onChange={event => setReference(event.target.value)} maxLength={100} minLength={3} /></label>
              <label>{t("Payment Date")}<input type="date" required value={paymentDate} max={today} min={data.canBackdate ? undefined : today} onChange={event => setPaymentDate(event.target.value)} /></label>
              {data.canDiscount && <label>{bn ? "ছাড় (৳)" : "Discount (৳)"}<input type="number" min="0" max={invoiceDue} step="0.01" value={discount} onChange={event => { setDiscount(event.target.value); setAmount(Math.min(Number(amount || 0), Math.max(0, invoiceDue - Number(event.target.value || 0))).toFixed(2)); }} /></label>}
            </div>
            <label>{t("Note / Remarks")}<textarea rows={2} maxLength={500} value={notes} onChange={event => setNotes(event.target.value)} /></label>
            <div className="quick-collect-options">
              <label><input type="checkbox" disabled checked={false} readOnly />{bn ? "স্বয়ংক্রিয় MikroTik আনব্লক" : "Auto-Unblock MikroTik PPPoE"}</label>
              <small>{bn ? "এই আদায় পদ্ধতিতে স্বয়ংক্রিয় আনব্লক চালু নেই।" : "Automatic service restoration is unavailable for this payment flow."}</small>
              <label><input type="checkbox" disabled checked={false} readOnly />{bn ? "SMS রসিদ পাঠান" : "Send SMS Receipt"}</label>
              <small>{bn ? "এই আদায় পদ্ধতিতে SMS রসিদ পাঠানো চালু নেই।" : "SMS receipts are unavailable for this payment flow."}</small>
            </div>
            <p className="quick-collect-approval">{bn ? "এটি ম্যানুয়াল আদায়। স্বতন্ত্র অনুমোদনের পর বিল পরিশোধিত হবে।" : "Manual collection requires independent approval before the invoice is marked Paid."}</p>
            <footer className="quick-collect-footer"><button type="button" className="quick-collect-secondary" onClick={props.onClose}>{t("Cancel")}</button>
              <button type="submit" disabled={!selected || !amount || saving || uncertain}>{saving ? t("Saving…") : (bn ? "আদায় জমা দিন" : "Submit Collection")}</button></footer>
          </fieldset>
        </form>}
        {error && <p className="quick-collect-error" role="alert">{error}</p>}
        {(uncertain || (ready && !selected)) && <a href={collectionUrl(props.customerId)}>{bn ? "সম্পূর্ণ আদায় পেজ খুলুন" : "Open full collection page"}</a>}
      </>}
    </div>
  </dialog>;
}
