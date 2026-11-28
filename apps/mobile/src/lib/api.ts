import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// Hosted web uses its actual tenant origin. Native installations must receive
// their verified ERP origin from installation/build configuration; never fall
// back to a different ISP or attach a stored token to an unconfigured host.
const webOrigin = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : '';
export const ERP_ORIGIN = (webOrigin || process.env.EXPO_PUBLIC_ERP_ORIGIN || '').replace(/\/$/, '');
const SESSION_KEY = 'jupiter-mobile-session-v1';
export type ActorKind = 'staff' | 'client';
export type MobileIdentity = { kind: ActorKind; name: string; role: string; permissions: string[]; customerCode?: string; staffId?: number };
type StoredSession = { kind: ActorKind; token: string; origin: string };

/** Serialize native secure-storage operations. A delayed clear from an old
 * session must not erase a newer login token saved in the meantime. */
let secureStoreTail: Promise<void> = Promise.resolve();
function secureStoreOperation<T>(operation: () => Promise<T>): Promise<T> {
  const current = secureStoreTail.then(operation, operation);
  secureStoreTail = current.then(() => undefined, () => undefined);
  return current;
}
async function readSession(): Promise<StoredSession | null> {
  if (Platform.OS === 'web') return null;
  // A new build may point at a different authorized installation. Never
  // infer the origin of an old unbound token or send it to that installation.
  apiTarget('/api/mobile/session');
  return secureStoreOperation(async () => {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as StoredSession;
      if (value?.origin === ERP_ORIGIN && (value?.kind === 'staff' || value?.kind === 'client') && typeof value.token === 'string' && /^[0-9a-f]{64}$/i.test(value.token)) return value;
      await SecureStore.deleteItemAsync(SESSION_KEY); return null;
    } catch { await SecureStore.deleteItemAsync(SESSION_KEY); return null; }
  });
}
export async function clearMobileSession() {
  if (Platform.OS !== 'web') await secureStoreOperation(() => SecureStore.deleteItemAsync(SESSION_KEY));
}
/** Only the build-configured ERP origin is trusted here. Tenant registration
 * must separately authorize any future runtime origin before storing sessions.
 * Validate before reading SecureStore or sending credentials. */
function apiTarget(path: string): string {
  if (typeof path !== 'string' || !/^\/api\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\?.*)?$/.test(path) || /[\u0000-\u001f\u007f\\#]/.test(path)) {
    throw new Error('Invalid ERP API path.');
  }
  // React Native's built-in URL implementation does not expose every WHATWG
  // property on all supported versions. Validate the authority without relying
  // on those getters; the transport still validates the actual host and TLS.
  const origin = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]*:[0-9a-f:.]+\])(?::([0-9]{1,5}))?$/i.exec(ERP_ORIGIN);
  if (!origin || origin[0] !== ERP_ORIGIN || (origin[1] && (Number(origin[1]) < 1 || Number(origin[1]) > 65535))) {
    throw new Error('ERP API requires a configured HTTPS origin.');
  }
  return `${ERP_ORIGIN}${path}`;
}
export async function apiRequest(path: string, init: RequestInit = {}) {
  const target = apiTarget(path);
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const native = Platform.OS !== 'web';
  if (native) {
    // Native identity comes only from the origin-bound SecureStore session.
    // Do not fall back to a stale caller bearer or a prior actor's cookie jar.
    headers.delete('Authorization');
    headers.delete('Cookie');
    headers.set('Origin', ERP_ORIGIN);
    headers.set('X-Jupiter-Mobile', '1');
    const session=await readSession();
    if (session) headers.set('Authorization', `Bearer ${session.token}`);
  }
  // Require direct responses; actual native redirect handling also needs device QA.
  return fetch(target, { ...init, headers, credentials: native ? 'omit' : 'include', redirect: 'error', cache: 'no-store' });
}
export async function saveMobileSession(kind: ActorKind, token: unknown) {
  if (Platform.OS === 'web') return;
  if (kind !== 'staff' && kind !== 'client') throw new Error('ERP returned an invalid account type.');
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/i.test(token)) throw new Error('ERP did not establish a secure mobile session.');
  apiTarget('/api/mobile/session');
  await secureStoreOperation(() => SecureStore.setItemAsync(SESSION_KEY, JSON.stringify({ kind, token, origin: ERP_ORIGIN } satisfies StoredSession)));
}
export async function storedActorKind(): Promise<ActorKind | null> { return (await readSession())?.kind || null; }

export type MobileBrand = { companyName: string; tagline: { en: string; bn: string }; logoPath: string | null; logoHidden: boolean };
/** Public, presentation-only lookup at the same validated tenant origin. No session or cookies. */
export async function readMobileBrand(): Promise<MobileBrand | null> {
  const response = await fetch(apiTarget('/api/mobile/unified-login?view=branding'), {
    method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return null;
  const value = await response.json();
  const validText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
  if (!value || value.success !== true || !validText(value.companyName, 160) || !value.companyName.trim() ||
      !validText(value.tagline?.en, 200) || !validText(value.tagline?.bn, 200) ||
      typeof value.logoHidden !== 'boolean' ||
      !(value.logoPath === null || (typeof value.logoPath === 'string' && /^(?:\/jupiter-logo\.png|\/ui-assets\/a[a-f0-9-]{36})$/.test(value.logoPath)))) return null;
  return { companyName: value.companyName, tagline: { en: value.tagline.en, bn: value.tagline.bn },
    logoPath: value.logoPath, logoHidden: value.logoHidden };
}
