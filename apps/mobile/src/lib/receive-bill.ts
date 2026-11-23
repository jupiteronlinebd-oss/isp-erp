export type InvoiceChoice = { id: number; customer_id: number; client_code: string; invoice_number: string; status: string; remaining_paisa: number };
type CollectionOptions = { customerId: number; invoice: InvoiceChoice; amount: string; method: string; reference: string };
type Send = (path: string, options?: RequestInit) => Promise<Response>;
export const RECEIVE_METHODS = ['cash', 'bank_transfer', 'bkash', 'nagad', 'rocket', 'other'] as const;
const row = (x: unknown): Record<string, unknown> => x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
export function scopedInvoiceChoices(body: unknown, customerId: number): InvoiceChoice[] {
  const x = row(body);
  return Array.isArray(x.data) ? x.data.map(row).filter((i): i is InvoiceChoice =>
    Number.isSafeInteger(i.id) && Number(i.id) > 0 && i.customer_id === customerId &&
    typeof i.client_code === 'string' && !!i.client_code.trim() && i.client_code.length <= 80 &&
    typeof i.invoice_number === 'string' && typeof i.status === 'string' &&
    ['paid','unpaid','due','partial','overdue'].includes(i.status) &&
    Number.isSafeInteger(i.remaining_paisa) && Number(i.remaining_paisa) >= 0 &&
    // Do not label a legacy status paid while money would be applied as due.
    (i.status !== 'paid' || i.remaining_paisa === 0)
  ) : [];
}
export function receiveStatus(status: unknown): 'Paid'|'Due'|'Partial'|null {
  if (status === 'paid') return 'Paid';
  if (status === 'partial') return 'Partial';
  return status === 'due' || status === 'unpaid' || status === 'overdue' ? 'Due' : null;
}
export function receiveBillTarget(module: string, tab: string, item: Record<string,unknown>, authorized: boolean) {
  if (!authorized || !(module === 'customers' || module === 'onlineClients' || module === 'billing' && tab === 'invoices')) return null;
  const customerId = Number(module === 'billing' ? item.customer_id : item.id);
  const preferredInvoiceId = module === 'billing' ? Number(item.id) : undefined;
  if (!Number.isSafeInteger(customerId) || customerId <= 0 || preferredInvoiceId !== undefined &&
     (!Number.isSafeInteger(preferredInvoiceId) || preferredInvoiceId <= 0 || !receiveStatus(item.status))) return null;
  return {customerId,preferredInvoiceId};
}
export async function sendReceiptForApproval(send: Send, canReceive: boolean, {customerId, invoice, amount, method, reference}: CollectionOptions) {
  const trimmed = reference.trim(); const gross = Number(amount);
  if (!canReceive || !scopedInvoiceChoices({data:[invoice]}, customerId).length || !/^[0-9]{1,9}(?:\.[0-9]{1,2})?$/.test(amount) || gross <= 0 || gross > 100000000 ||
    !(RECEIVE_METHODS as readonly string[]).includes(method) || !/^[A-Za-z0-9._/-]{3,100}$/.test(trimmed)) return 'invalid' as const;
  try {
    const response = await send('/api/payments', {method:'POST',body:JSON.stringify({
      linked_customer_id:customerId, customer_code:invoice.client_code, invoice_id:invoice.id,
      expected_remaining_paisa:invoice.remaining_paisa, amount:gross, payment_method:method, reference:trimmed,
    })});
    const data = row(await response.json().catch(() => null));
    if (response.status === 201 && data.success === true && typeof data.receipt_id === 'string' && data.receipt_id) return 'pending' as const;
    if (response.status === 409) return 'review' as const;
    return response.status >= 500 || response.ok ? 'uncertain' as const : 'rejected' as const;
  } catch { return 'uncertain' as const; }
}
