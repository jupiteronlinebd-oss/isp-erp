const FINANCIAL_SECTIONS = new Set(["funding", "payments", "settlement"]);

/**
 * Shared route policy for POP access. Database row scopes remain enforced by
 * the route's scoped queries and write predicates; this gate handles identity
 * and module permissions before any POP data is read or changed.
 */
export function canAccessPopSection(session, section) {
  if (!session || !Array.isArray(session.permissions)) return false;

  const isAdmin = session.role === "admin" || session.role === "super_admin";
  const has = permission => session.permissions.includes("*") || session.permissions.includes(permission);
  if (!isAdmin && !has("branches.manage")) return false;

  if (FINANCIAL_SECTIONS.has(section) && !isAdmin &&
      !has("billing.manage") && !has("payments.manage")) return false;

  return true;
}
