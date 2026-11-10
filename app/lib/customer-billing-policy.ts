import { billingDate, isValidBillingDate } from "./billing-calendar";

export type CustomerBillingPolicy = {
  billingDay: number;
  generateDayBefore: boolean;
  graceDays: number;
  vip: boolean;
};

export function calculateCustomerBillingCycle(
  year: number,
  month: number,
  policy: CustomerBillingPolicy
) {
  if (!Number.isInteger(policy.graceDays) || policy.graceDays < 0 || policy.graceDays > 90) {
    throw new RangeError("Grace period must be 0–90 days");
  }
  const billingOn = billingDate(year, month, policy.billingDay);
  // Invoice creation must never precede the configured customer billing date.
  // Keep generateDayBefore in the type for legacy stored settings compatibility.
  const generateOn = billingOn;
  const expiresAt = new Date(Date.parse(`${billingOn}T00:00:00.000Z`) + policy.graceDays * 86_400_000)
    .toISOString().slice(0, 10);
  return { billingOn, generateOn, expiresAt, exemptFromExpiry: policy.vip };
}

export function nextCycleAfterLatePayment(
  paymentDate: string,
  graceDays: number,
  previousExpiryDate: string
): string {
  if (!isValidBillingDate(paymentDate) || !isValidBillingDate(previousExpiryDate)) {
    throw new RangeError("Invalid payment or expiry date");
  }
  if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 90) {
    throw new RangeError("Invalid grace period");
  }
  // With no grace, late payment resets the next cycle anchor to the payment date.
  // With grace, preserve the original cycle anchor.
  return graceDays === 0 && paymentDate > previousExpiryDate ? paymentDate : previousExpiryDate;
}
