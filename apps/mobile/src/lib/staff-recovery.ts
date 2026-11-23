/** Staff-only recovery; no session bearer, cookies, or response details cross this boundary. */
export async function requestStaffRecovery(
  email: string,
  { origin, isWeb, signal, send = fetch }: {
    origin: string; isWeb: boolean; signal?: AbortSignal; send?: typeof fetch;
  },
): Promise<'instructions' | 'invalid'> {
  const identity = email.trim();
  if (identity.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(identity)) return 'invalid';
  try {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (!isWeb) headers.set('Origin', origin);
    await send(new URL('/api/password-reset/request', origin).href, {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', headers, signal,
      body: JSON.stringify({ channel: 'email', identity }),
    });
  } catch {
    // Delivery, lookup, connection, and throttling must not disclose identity outcomes.
  }
  return 'instructions';
}
