const ipv4Pattern = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const domainPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Normalize a custom RouterOS ping destination without accepting zones or URL syntax. */
export function normalizePingTargetAddress(value: unknown): string | null {
  const address = String(value ?? "").trim().toLowerCase();
  if (ipv4Pattern.test(address) || domainPattern.test(address)) return address;
  if (!address.includes(":") || address.includes("%") || address.startsWith("[") || address.endsWith("]")) return null;
  try {
    const hostname = new URL(`http://[${address}]/`).hostname;
    return hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1).toLowerCase()
      : null;
  } catch {
    return null;
  }
}
