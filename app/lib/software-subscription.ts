export const subscriptionKey = "software_subscription_v1";
export type SoftwareSubscription = { enabled: boolean; portalUrl: string; dueDate: string };
export const emptySubscription: SoftwareSubscription = { enabled: false, portalUrl: "", dueDate: "" };

export function validSubscription(value: unknown): value is SoftwareSubscription {
  if (!value || typeof value !== "object") return false;
  const { enabled, portalUrl, dueDate } = value as Partial<SoftwareSubscription>;
  if (typeof enabled !== "boolean" || typeof portalUrl !== "string" || typeof dueDate !== "string") return false;
  if (dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
    !Number.isFinite(Date.parse(dueDate)) || new Date(dueDate).toISOString().slice(0, 10) !== dueDate)) return false;
  if (!portalUrl) return !enabled;
  if (portalUrl.length > 2048) return false;
  try {
    const url = new URL(portalUrl);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function readSoftwareSubscription(db: D1Database): Promise<SoftwareSubscription> {
  const row = await db.prepare("SELECT value FROM settings WHERE key=?").bind(subscriptionKey).first<{ value: string }>();
  try {
    const value: unknown = row && JSON.parse(row.value);
    return validSubscription(value) ? value : emptySubscription;
  } catch {
    return emptySubscription;
  }
}
