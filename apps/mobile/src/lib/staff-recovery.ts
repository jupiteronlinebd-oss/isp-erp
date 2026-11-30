/** Staff-only recovery; no session bearer, cookies, or response details cross this boundary. */
export async function requestStaffRecovery(
  email: string,
  { origin, isWeb, signal, send = fetch }: {
    origin: string; isWeb: boolean; signal?: AbortSignal; send?: typeof fetch;
  },
): Promise<'instructions' | 'invalid'> {
  const identity = email.trim();
  if (identity.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(identity)) return 'invalid';
  if (signal?.aborted) return 'instructions';
  const request = new AbortController();
  let finish!: () => void;
  const cancelled = new Promise<void>(resolve => { finish = resolve; });
  const cancel = () => { finish(); request.abort(); };
  signal?.addEventListener('abort', cancel, { once: true });
  // Bound the UI wait even if a platform's fetch ignores cancellation.
  const timer = setTimeout(cancel, 15_000);
  try {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (!isWeb) headers.set('Origin', origin);
    await Promise.race([send(new URL('/api/password-reset/request', origin).href, {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', headers, signal: request.signal,
      body: JSON.stringify({ channel: 'email', identity }),
    }), cancelled]);
  } catch {
    // Delivery, lookup, connection, and throttling must not disclose identity outcomes.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  return 'instructions';
}
