// The writer and its preview must agree. Customer type is checked separately from billing status.
export const ACTIVE_BILLING_CUSTOMER_SQL = `c.archived_at IS NULL
  AND lower(trim(coalesce(c.status,'')))='active'
  AND lower(trim(coalesce(c.billing_status,'')))='active'
  AND lower(trim(coalesce(c.client_type,''))) NOT IN ('free','personal')`;

// Automatic-only does not become manual mode when the recurring schedule is paused.
export function manualInvoicesDisabled(): boolean { return true; }
export const MANUAL_INVOICE_MESSAGE = "Invoices are created automatically. Manual invoice generation is disabled.";
