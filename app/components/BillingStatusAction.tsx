import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { useFetcher } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { ListActionDisclosure } from "./ListColumns";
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
  status: "paid" | "partial" | "unpaid" | "overdue" | "no-invoice";
  allowed: boolean;
  canViewPayments?: boolean;
  canEditPayment?: boolean;
  receiptPaymentId?: number | null;
  style?: CSSProperties;
  onUpdated?: () => void;
};

const money = (value: number) => "৳" + value.toLocaleString("en-BD", { maximumFractionDigits: 2 });
const collectionUrl = (customerId: number) => "/billing/collections?customer_id=" + encodeURIComponent(String(customerId));
const collectionEntryUrl = (customerId: number, period?: string) => collectionUrl(customerId) + (period ? "&billing_period=" + encodeURIComponent(period) : "");
const ledgerKey = (props: BillingStatusActionProps) => JSON.stringify([props.customerId, props.period || null,
  props.status, props.due ?? null, props.received ?? null, props.receiptPaymentId ?? null]);

type ApprovedReceiptData = { customer_id: number; billing_period: string | null; receipt_payment_id: number | null };
function ApprovedReceiptLink({ customerId, period }: { customerId: number; period?: string }) {
  const { language } = useUiLanguage();
  const bn = language === "bn";
  const fetcher = useFetcher<ApprovedReceiptData>();
  useEffect(() => {
    void fetcher.load(collectionUrl(customerId) + "&view=approved-receipt" + (period ? "&billing_period=" + encodeURIComponent(period) : ""));
  }, [customerId, period]);
  const data = fetcher.data;
  const ready = fetcher.state === "idle" && data?.customer_id === customerId && data?.billing_period === (period || null);
  if (!ready) return <span className="billing-unavailable" role="status">{bn ? "অনুমোদিত রসিদ খোঁজা হচ্ছে…" : "Checking approved receipt…"}</span>;
  if (!Number.isSafeInteger(data.receipt_payment_id) || Number(data.receipt_payment_id) < 1)
    return <span className="billing-unavailable">{bn ? "অনুমোদিত রসিদ পাওয়া যায়নি" : "Approved receipt unavailable"}</span>;
  return <a href={`/billing/payment-receipt?payment_id=${data.receipt_payment_id}`} target="_blank" rel="noopener noreferrer">
    {period ? (bn ? "রসিদ দেখুন / প্রিন্ট" : "View / Print Receipt") : (bn ? "সর্বশেষ অনুমোদিত রসিদ" : "Latest Approved Receipt")}
  </a>;
}

/** The bill status is the collection action; settlement still belongs to the existing payment API. */
export function BillingStatusAction(props: BillingStatusActionProps) {
  const { t, language } = useUiLanguage();
  const bn = language === "bn";
  const identity = `${props.customerId}:${props.period || "all"}:${props.status}`;
  const currentLedger = ledgerKey(props);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [receiptOpenFor, setReceiptOpenFor] = useState<string | null>(null);
  const [submittedFor, setSubmittedFor] = useState<string | null>(null);
  const open = openFor === identity && props.allowed;
  const submitted = submittedFor === currentLedger && props.status !== "paid" && props.canViewPayments;
  // A local submission notice cannot assert the approval state after the ledger
  // changes, including a partial approval that leaves the status "partial".
  useEffect(() => { setSubmittedFor(null); }, [currentLedger]);
  useEffect(() => { setOpenFor(null); setReceiptOpenFor(null); }, [identity, props.allowed]);
  const amount = typeof props.due === "number" && Number.isFinite(props.due) ? " " + money(Math.max(0, props.due)) : "";
  const label = props.status === "paid" ? "✓ " + t("Paid") : props.status === "partial"
    ? t("Partial") + amount : props.status === "no-invoice" ? (bn ? "ইনভয়েস নেই" : "No invoice") : t(props.status === "overdue" ? "Overdue" : "Due") + amount;
  const ledgerUrl = "/billing/collections?period=custom&q=" + encodeURIComponent(props.customerCode);
  const hasReceipt = props.canViewPayments && Number.isSafeInteger(props.receiptPaymentId) && Number(props.receiptPaymentId) > 0;
  const actionLabel = props.status === "paid" ? t("Collect Advance") : props.status === "partial" ? (bn ? "বাকি টাকা দিন" : "Pay Remaining") : (bn ? "এখন বিল দিন" : "Pay Now");
  const buttonStyle = { ...props.style, "--billing-status-custom-background": props.style?.background || props.style?.backgroundColor,
    "--billing-status-custom-color": props.style?.color } as CSSProperties;
  const paidSummaryProps = {className:"billing-status-button paid", style:buttonStyle, "data-menu-key":"billing-status-paid", "aria-label":`${label}: ${props.customerName}`};

  return <div className="billing-status-action" data-menu-key="billing-status">
    {props.status === "paid" && !props.allowed && props.canViewPayments ? <ListActionDisclosure key={identity} className="billing-status-menu" panelClassName="billing-status-options"
      summaryProps={paidSummaryProps}
      summary={<><span>{label}</span><span aria-hidden="true">⌄</span></>}
      onToggle={isOpen => setReceiptOpenFor(isOpen ? identity : null)}>
        {hasReceipt ? <a href={`/billing/payment-receipt?payment_id=${props.receiptPaymentId}`} target="_blank" rel="noopener noreferrer">{bn ? "রসিদ দেখুন / প্রিন্ট" : "View / Print Receipt"}</a>
          : props.canViewPayments && receiptOpenFor === identity ? <ApprovedReceiptLink key={identity} customerId={props.customerId} period={props.period} />
          : <span className="billing-unavailable">{bn ? "অনুমোদিত রসিদ পাওয়া যায়নি" : "Approved receipt unavailable"}</span>}
        {props.canViewPayments && <a href={ledgerUrl}>{bn ? "আদায়ের ইতিহাস" : "Payment History"}</a>}
        {props.canViewPayments && props.canEditPayment && <a href={ledgerUrl}>{bn ? "আদায়ের মন্তব্য সম্পাদনা" : "Edit Payment Notes"}</a>}
        <button type="button" disabled>{bn ? "WhatsApp / SMS রসিদ পাঠানো অনুপলব্ধ" : "WhatsApp / SMS receipt unavailable"}</button>
        <button type="button" disabled>{bn ? "রিফান্ড অনুপলব্ধ" : "Refund unavailable"}</button>
    </ListActionDisclosure> : <button type="button" className={`billing-status-button ${props.status}`} style={buttonStyle}
      data-menu-key={props.status === "paid" ? "billing-status-paid" : "receive-bill"} disabled={!props.allowed || props.status === "no-invoice"}
      title={props.allowed ? actionLabel : (bn ? "বিল আদায়ের অনুমতি প্রয়োজন" : "Payment collection permission required")}
      aria-label={`${label}: ${props.customerName}${props.allowed && props.status !== "no-invoice" ? "; " + actionLabel : ""}`}
      onClick={() => setOpenFor(identity)}><span className="billing-status-label" aria-hidden="true"><span>{props.status === "no-invoice" ? "—" : props.status === "paid" ? "" : "▣"}</span>{label}</span>
      {props.allowed && props.status !== "no-invoice" && <span className="billing-status-hover" aria-hidden="true">{actionLabel}</span>}</button>}
    {submitted && <small className="billing-pending-note" role="status">{bn ? "আদায় জমা হয়েছে · অনুমোদনের অবস্থা দেখুন" : "Payment submitted · Check approval"}</small>}
    {open && <QuickCollectDialog key={identity} {...props}
      onClose={() => setOpenFor(null)} onSubmitted={() => { setSubmittedFor(currentLedger); props.onUpdated?.(); }} />}
  </div>;
}

type Invoice = { id: number; customer_id: number; invoice_number: string; amount: number; received: number; status: string; billing_period?: string | null };
type CollectionEntryData = {
  initialCustomer?: { id: number; client_code: string; name: string; phone?: string; expire_date?: string };
  invoices?: Invoice[];
  entry_period?: string | null;
  entry_request?: string | null;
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
  const initialized = useRef<string | null>(null);
  const nextRequest = useRef(0);
  const [monthRequest, setMonthRequest] = useState({period: props.period || null, token: null as string | null});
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
  const [showReceipt, setShowReceipt] = useState(false);
  const data = fetcher.data;
  const matchedCustomer = Number(data?.initialCustomer?.id) === props.customerId ? data?.initialCustomer : undefined;
  const inputReady = fetcher.state === "idle" && Boolean(matchedCustomer) &&
    data?.entry_period === monthRequest.period && data?.entry_request === monthRequest.token;
  const remaining = (invoice: Invoice) => Math.max(0, Number(invoice.amount) - Number(invoice.received || 0));
  const isAdvance = (invoice: Invoice) => invoice.status === "paid" && Math.round(remaining(invoice) * 100) === 0;
  const isOutstanding = (invoice: Invoice) => ["unpaid", "partial", "overdue"].includes(invoice.status) && Math.round(remaining(invoice) * 100) > 0;
  const invoices = inputReady ? (data?.invoices || []).filter(invoice => Number(invoice.customer_id) === props.customerId &&
    typeof invoice.billing_period === "string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(invoice.billing_period) &&
    (!monthRequest.period || invoice.billing_period === monthRequest.period)) : [];
  const rowInvoices = invoices.filter(props.status === "paid" ? isAdvance : isOutstanding);
  const preferred = rowInvoices.find(item => props.status === "overdue" && item.status === "overdue") || rowInvoices[0];
  const billMonth = monthRequest.period || preferred?.billing_period || "";
  const eligibleInvoices = (monthRequest.token !== null ? invoices.filter(item => isOutstanding(item) || isAdvance(item)) : rowInvoices)
    .filter(invoice => invoice.billing_period === billMonth);
  const selected = eligibleInvoices.find(invoice => String(invoice.id) === invoiceId);
  const canAdvance = Boolean(selected && isAdvance(selected));
  const invoiceDue = selected ? remaining(selected) : 0;
  const monthDue = invoices.filter(item => item.billing_period === billMonth && isOutstanding(item)).reduce((total, item) => total + remaining(item), 0);

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    void fetcher.load(collectionEntryUrl(props.customerId, props.period));
    return () => { mounted.current = false; previous?.focus(); };
  }, [props.customerId, props.period]);
  useEffect(() => {
    if (!inputReady) return;
    const key = monthRequest.token || "initial";
    if (initialized.current === key) return;
    initialized.current = key;
    const invoice = monthRequest.token !== null
      ? eligibleInvoices.find(isOutstanding) || eligibleInvoices[0]
      : eligibleInvoices.find(item => item.id === preferred?.id) || eligibleInvoices[0];
    if (invoice) { setInvoiceId(String(invoice.id)); setAmount(isAdvance(invoice) ? "" : remaining(invoice).toFixed(2)); }
  }, [inputReady, data, monthRequest.token]);
  const chooseMonth = (value: string) => {
    if (posting.current || uncertain || submission || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value) || value === billMonth) return;
    const token = String(++nextRequest.current);
    setMonthRequest({period:value,token}); setInvoiceId(""); setAmount(""); setDiscount(""); setShowReceipt(false); setError("");
    void fetcher.load(collectionEntryUrl(props.customerId, value) + "&collection_request=" + token);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (posting.current || uncertain || submission || !props.allowed || !data?.canCreate || !inputReady || !matchedCustomer || !selected) return;
    const cash = Number(amount), reduction = !canAdvance && data.canDiscount ? Number(discount || 0) : 0;
    if (!Number.isFinite(cash) || cash <= 0 || cash > 100000000 || !Number.isFinite(reduction) || reduction < 0 || reduction > invoiceDue || (!canAdvance && cash + reduction > invoiceDue + 0.00001)) {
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
          expected_remaining_paisa: Math.round(invoiceDue * 100), amount: cash, discount_amount: reduction, payment_method: method, reference: reference.trim(), notes: notes.trim(),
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
      <header><div><small>{t("Billing")}</small><h2 id={`quick-collect-title-${props.customerId}`}>{t("Receive Bill")}</h2></div>
        <button type="button" className="quick-collect-close" disabled={saving} aria-label={t("Close")} onClick={props.onClose}>×</button></header>
      <section className="quick-collect-customer"><div><strong>{matchedCustomer?.name || props.customerName}</strong><small>{matchedCustomer?.client_code || props.customerCode}{matchedCustomer?.phone || props.phone ? " · " + (matchedCustomer?.phone || props.phone) : ""}</small></div>
        {billMonth && inputReady && <div><small>{bn ? "নির্বাচিত মাসের বকেয়া" : "Selected month due"}</small><strong>{money(monthDue)}</strong></div>}</section>
      {!submission && props.canViewPayments && inputReady && matchedCustomer && (props.status === "paid" || canAdvance) && <details className="quick-collect-history">
        <summary>{bn ? "রসিদ ও আদায়ের ইতিহাস" : "Receipt and payment history"}</summary>
        <a href={"/billing/collections?period=custom&q=" + encodeURIComponent(matchedCustomer.client_code)}>{bn ? "আদায়ের ইতিহাস" : "Payment History"}</a>
        {Boolean(billMonth) && props.period === billMonth && Number.isSafeInteger(props.receiptPaymentId) && Number(props.receiptPaymentId) > 0
          ? <a href={`/billing/payment-receipt?payment_id=${props.receiptPaymentId}`} target="_blank" rel="noopener noreferrer">{bn ? "রসিদ দেখুন / প্রিন্ট" : "View / Print Receipt"}</a>
          : <button type="button" onClick={() => setShowReceipt(true)}>{bn ? "অনুমোদিত রসিদ খুঁজুন" : "Find approved receipt"}</button>}
        {showReceipt && <ApprovedReceiptLink key={billMonth} customerId={props.customerId} period={billMonth || undefined} />}
      </details>}
      {submission ? <section className="quick-collect-result" role="status">
        <h3>{bn ? "আদায় জমা হয়েছে" : "Payment submitted"}</h3>
        <p>{bn ? "অনুমোদনের জন্য জমা হয়েছে। বর্তমান অবস্থা আদায়ের ইতিহাসে দেখুন।" : "Submitted for approval. Check payment history for current status."}</p>
        <dl><div><dt>{t("Reference")}</dt><dd>{submission.receipt_id}</dd></div>
          {submission.applied !== undefined && <div><dt>{bn ? "বিলে জমা দেওয়া পরিমাণ" : "Submitted toward invoice"}</dt><dd>{money(submission.applied)}</dd></div>}
          {Number(submission.advance || 0) > 0 && <div><dt>{t("Advance")}</dt><dd>{money(Number(submission.advance))}</dd></div>}</dl>
        <div className="quick-collect-footer"><a href={"/billing/collections?period=custom&q=" + encodeURIComponent(String(submission.receipt_id))}>{bn ? "আদায়ের তথ্য দেখুন" : "View Payment Entry"}</a>
          <button type="button" onClick={props.onClose}>{t("Done")}</button></div>
      </section> : <>
        <label className="quick-collect-month">{bn ? "বিলের মাস" : "Bill Month"}
          <input type="month" value={billMonth} disabled={saving || uncertain} onChange={event => chooseMonth(event.target.value)} />
        </label>
        {!inputReady && <p role="status">{bn ? "ইনভয়েসের তথ্য আসছে…" : "Loading invoice details…"}</p>}
        {inputReady && !data?.canCreate && <p role="alert">{bn ? "বিল আদায়ের অনুমতি প্রয়োজন।" : "Payment collection permission required."}</p>}
        {inputReady && eligibleInvoices.length === 0 && <p role="status">{monthRequest.token === null && props.status === "paid"
          ? (bn ? "অগ্রিম আদায়ের জন্য কোনো পরিশোধিত ইনভয়েস নেই।" : "No eligible paid invoice for an advance.")
          : (bn ? "এই মাসে আদায়যোগ্য ইনভয়েস নেই।" : "No eligible invoice for the selected month.")}</p>}
        {inputReady && data?.canCreate && eligibleInvoices.length > 0 && <form onSubmit={submit}>
          <fieldset disabled={saving || uncertain}>
            <label>{t("Invoice")}<select required value={invoiceId} onChange={event => {
              const invoice = eligibleInvoices.find(item => String(item.id) === event.target.value);
              setInvoiceId(event.target.value); setDiscount("");
              setAmount(invoice && !isAdvance(invoice) ? remaining(invoice).toFixed(2) : "");
            }}><option value="">{t("Select invoice")}</option>{eligibleInvoices.map(invoice => <option key={invoice.id} value={invoice.id}>{invoice.invoice_number} · {money(Math.max(0, Number(invoice.amount) - Number(invoice.received || 0)))}</option>)}</select></label>
            <div className="quick-collect-grid">
              <label>{bn ? "আদায়ের পরিমাণ (৳)" : "Amount to collect (৳)"}<input type="number" min="0.01" max={canAdvance ? 100000000 : Math.max(0, invoiceDue - Number(discount || 0))} step="0.01" required value={amount} onChange={event => setAmount(event.target.value)} /></label>
              <label>{t("Payment Method")}<select value={method} onChange={event => setMethod(event.target.value)}>{[["cash", "Cash"], ["bkash", "bKash"], ["nagad", "Nagad"], ["rocket", "Rocket"], ["bank", "Bank"], ["bank_transfer", "Bank Transfer"], ["manual_send_money", "Manual Send Money"], ["other", "Other"]].map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>
              <label>{bn ? "ট্রানজেকশন / রেফারেন্স" : "Transaction / Reference"}<input value={reference} onChange={event => setReference(event.target.value)} maxLength={100} minLength={3} /></label>
              <label>{t("Payment Date")}<input type="date" required value={paymentDate} max={today} min={data.canBackdate ? undefined : today} onChange={event => setPaymentDate(event.target.value)} /></label>
              {!canAdvance && data.canDiscount && <label>{bn ? "ছাড় (৳)" : "Discount (৳)"}<input type="number" min="0" max={invoiceDue} step="0.01" value={discount} onChange={event => { setDiscount(event.target.value); setAmount(Math.min(Number(amount || 0), Math.max(0, invoiceDue - Number(event.target.value || 0))).toFixed(2)); }} /></label>}
            </div>
            <details className="quick-collect-extra">
              <summary>{bn ? "মন্তব্য (ঐচ্ছিক)" : "Remarks (optional)"}</summary>
              <label>{t("Note / Remarks")}<textarea rows={2} maxLength={500} value={notes} onChange={event => setNotes(event.target.value)} /></label>
            </details>
            <p className="quick-collect-options">{bn ? "স্বয়ংক্রিয় MikroTik আনব্লক ও SMS রসিদ এই ফর্মে চালু নেই।" : "Auto-unblock MikroTik PPPoE and SMS receipts are unavailable in this form."}</p>
            {canAdvance && <p role="status" className="quick-collect-approval">{bn ? "এই আদায় অগ্রিম হিসেবে অনুমোদনের জন্য জমা হবে।" : "This collection will be submitted as an advance for approval."}</p>}
            {!canAdvance && <p className="quick-collect-approval">{bn ? "বিল পরিশোধিত হিসেবে চিহ্নিত হওয়ার আগে স্বতন্ত্র অনুমোদন লাগবে।" : "Manual collection requires independent approval before the invoice is marked Paid."}</p>}
          </fieldset>
          <footer className="quick-collect-footer quick-collect-sticky"><button type="button" className="quick-collect-secondary" disabled={saving} onClick={props.onClose}>{t("Cancel")}</button>
            <button type="submit" disabled={!selected || !amount || saving || uncertain}>{saving ? t("Saving…") : (bn ? "আদায় জমা দিন" : "Submit Collection")}</button></footer>
        </form>}
        {error && <p className="quick-collect-error" role="alert">{error}</p>}
        {uncertain && <a href={collectionUrl(props.customerId)}>{bn ? "সম্পূর্ণ আদায় পেজ খুলুন" : "Open full collection page"}</a>}
      </>}
    </div>
  </dialog>;
}
