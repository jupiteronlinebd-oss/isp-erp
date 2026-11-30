import { invoiceNoticeDetails, monthlyInvoicePortalUrl, type InvoiceNoticeFinance } from "./invoice-delivery";
export interface InvoiceEmailInput {
  to: string;
  customerName: string;
  invoiceNumber: string;
  amount: number;
  dueDate: string | null;
  invoiceUrl: string;
}

type EmailEnv = Env & {
  RESEND_API_KEY?: string;
  INVOICE_FROM_EMAIL?: string;
  INVOICE_FROM_NAME?: string;
  PUBLIC_APP_URL?: string;
};

/** Send a transactional invoice email through Resend. Secrets are Worker bindings, never D1 settings. */
export async function sendInvoiceEmail(
  env: EmailEnv,
  input: InvoiceEmailInput
): Promise<{ success: boolean; error?: string }> {
  const apiKey = env.RESEND_API_KEY?.trim();
  const fromEmail = env.INVOICE_FROM_EMAIL?.trim();
  const fromName = (env.INVOICE_FROM_NAME || "Jupiter Online Services").trim();
  if (!apiKey || !fromEmail) {
    return { success: false, error: "Email provider not configured (RESEND_API_KEY / INVOICE_FROM_EMAIL)" };
  }
  const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]
  );
  const safeName = escapeHtml(input.customerName);
  const safeInvoice = escapeHtml(input.invoiceNumber);
  const safeDue = escapeHtml(input.dueDate || "Please check your invoice");
  const safeUrl = escapeHtml(input.invoiceUrl);
  const amount = new Intl.NumberFormat("en-BD", { style: "currency", currency: "BDT" }).format(input.amount);
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#172033;line-height:1.6"><div style="max-width:600px;margin:auto;padding:24px"><h2 style="color:#087e9e">JUPITER ONLINE SERVICES</h2><p>Dear ${safeName},</p><p>Your internet service invoice has been generated.</p><p><b>Invoice:</b> ${safeInvoice}<br><b>Amount:</b> ${escapeHtml(amount)}<br><b>Due date:</b> ${safeDue}</p><p><a href="${safeUrl}" style="display:inline-block;padding:12px 18px;background:#164e63;color:white;text-decoration:none;border-radius:6px">View / Print Invoice</a></p><p>You can open the invoice link to print or save it as PDF. For payment, visit https://portal.jupiterbd.net.</p><p style="color:#64748b;font-size:12px">This is a private invoice link. Please do not share it.</p></div></body></html>`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: fromName ? `${fromName} <${fromEmail}>` : fromEmail,
        to: [input.to],
        subject: `JupiterBD invoice ${input.invoiceNumber}`,
        html,
        text: `Dear ${input.customerName}, invoice ${input.invoiceNumber} for BDT ${input.amount.toFixed(2)} is ready. Due: ${input.dueDate || "Please check invoice"}. View/print: ${input.invoiceUrl}`
      })
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      return { success: false, error: `Email provider HTTP ${response.status}: ${detail}` };
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Email request failed" };
  }
}

/** Send a monthly billing notice without exposing a bearer invoice token in the queue. */
export async function sendMonthlyBillingEmail(
  env: EmailEnv,
  input: Pick<InvoiceEmailInput, "to"|"customerName"|"invoiceNumber"> & InvoiceNoticeFinance
): Promise<{ success: boolean; error?: string; rateLimited?: boolean; acceptedId?: string }> {
  const apiKey = env.RESEND_API_KEY?.trim();
  const fromEmail = env.INVOICE_FROM_EMAIL?.trim();
  const fromName = (env.INVOICE_FROM_NAME || "Jupiter Online Services").trim();
  if (!apiKey || !fromEmail) return { success: false, error: "Email provider not configured (RESEND_API_KEY / INVOICE_FROM_EMAIL)" };
  const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]
  );
  const safeName = escapeHtml(input.customerName);
  const safeInvoice = escapeHtml(input.invoiceNumber);
  const details = invoiceNoticeDetails(input);
  const paid = details.status === "Paid";
  const portalUrl = monthlyInvoicePortalUrl(env.PUBLIC_APP_URL);
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#172033;line-height:1.6"><div style="max-width:600px;margin:auto;padding:24px"><h2 style="color:#087e9e">JUPITER ONLINE SERVICES</h2><p>Dear ${safeName},</p><p>${paid ? "Your paid internet service invoice is ready to view." : "Your monthly internet service invoice is ready to view."}</p><p><b>Invoice:</b> ${safeInvoice}<br>${details.lines.map(escapeHtml).join("<br>")}</p><p>Sign in to the customer self-care portal to ${paid ? "view your invoice" : "review your billing details and payment options"}: <a href="${portalUrl}">${portalUrl}</a></p><p style="color:#64748b;font-size:12px">If this message reached you in error, contact Jupiter Online Services.</p></div></body></html>`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: fromName ? `${fromName} <${fromEmail}>` : fromEmail,
        to: [input.to],
        subject: `JupiterBD ${paid ? "paid invoice" : "monthly invoice"} ${input.invoiceNumber}`,
        html,
        text: `Dear ${input.customerName}, invoice ${input.invoiceNumber} is ready.\n${details.lines.join("\n")}\nSign in: ${portalUrl}`
      })
    });
    // Only a documented refusal is safe to retry without storing/replaying
    // the original recipient and message. Network and receipt loss are unknown.
    if (response.status === 429) {
      const e = await response.json().catch(() => null) as {name?:string}|null;
      if (e?.name === "rate_limit_exceeded")
        return {success:false,rateLimited:true,error:"Email provider rate limit"};
    }
    if (response.status >= 500 || response.status === 408)
      return {success:false,error:"Email delivery uncertain; do not retry"};
    if (!response.ok) return { success: false, error: `Email provider HTTP ${response.status}` };
    const receipt = await response.json().catch(() => null) as {id?:string}|null;
    if (typeof receipt?.id!=="string" || !/^[A-Za-z0-9-]{1,100}$/.test(receipt.id))
      return {success:false,error:"Email delivery uncertain; do not retry"};
    return { success: true, acceptedId: receipt.id };
  } catch {
    return { success: false, error: "Email delivery uncertain; do not retry" };
  }
}
