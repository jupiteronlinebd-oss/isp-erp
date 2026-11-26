/** Only explicit server revocation (or an unauthenticated response) ends a native staff session.
 * A permission/policy 403 without should_logout is not proof that a token expired.
 * Keep the current hard block-mode geofence revocation contract intact.
 */
export function shouldEndStaffSession(status: number, body: unknown): boolean {
  if (status === 401) return true;
  if (status !== 403 || !body || typeof body !== 'object') return false;
  return (body as { should_logout?: unknown }).should_logout === true;
}
