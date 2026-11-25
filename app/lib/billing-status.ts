/** Shared billing-status presentation and validation. Existing database values are not migrated. */
export const BILLING_STATUSES = ["left", "free", "personal", "inactive", "active"] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];

export const BILLING_STATUS_DETAILS: Record<BillingStatus, {label:string; labelBn:string; descriptionBn:string; color:string}> = {
  left: {label:"Left",labelBn:"সংযোগ ছেড়েছেন",descriptionBn:"গ্রাহক সংযোগ ছেড়ে দিয়েছেন। পুনরায় সংযোগ না দেওয়া পর্যন্ত নতুন বিলিং বন্ধ।",color:"red"},
  free: {label:"Free",labelBn:"বিনামূল্যে",descriptionBn:"বিনামূল্যের সংযোগ; নিয়মিত মাসিক বিল প্রযোজ্য নয়।",color:"purple"},
  personal: {label:"Personal",labelBn:"ব্যক্তিগত",descriptionBn:"ব্যক্তিগত ব্যবহার; প্রযোজ্য প্যাকেজ ও বিদ্যমান বিলিং নিয়ম অনুসরণ করবে।",color:"blue"},
  inactive: {label:"Inactive",labelBn:"নিষ্ক্রিয়",descriptionBn:"সাময়িক নিষ্ক্রিয়; নতুন বিলিংয়ের সিদ্ধান্ত বিদ্যমান নিয়ম অনুযায়ী হবে।",color:"amber"},
  active: {label:"Active",labelBn:"সক্রিয়",descriptionBn:"নিয়মিত বিলিংয়ের আওতাভুক্ত সক্রিয় গ্রাহক।",color:"green"}
};

export function normalizeBillingStatus(value: unknown): BillingStatus | null {
  const normalized = String(value ?? "").trim().toLowerCase();
  return (BILLING_STATUSES as readonly string[]).includes(normalized) ? normalized as BillingStatus : null;
}
export function billingStatusLabel(value: unknown, bangla = false): string {
  const status = normalizeBillingStatus(value);
  if (!status) return String(value ?? "—");
  return bangla ? BILLING_STATUS_DETAILS[status].labelBn : BILLING_STATUS_DETAILS[status].label;
}
export function isNonBillableStatus(value: unknown): boolean {
  const status = normalizeBillingStatus(value);
  return status === "free" || status === "left";
}

// Shared by the recurring preview and generation queries (customer alias c).
// Do not treat other or historical billing statuses as Free.
export const RECURRING_MONTHLY_CHARGE_SQL = "round(coalesce(c.monthly_bill, 0), 2) > 0 AND lower(trim(coalesce(c.billing_status, ''))) <> 'free'";
