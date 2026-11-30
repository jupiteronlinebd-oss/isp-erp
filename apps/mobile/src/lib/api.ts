import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// The bundled web/PWA shell may be served by a different authorized ERP installation.
// Never send browser logins or recovery requests to the native build's configured host.
// SSR and insecure browser origins cannot initiate authenticated API traffic.
export const ERP_ORIGIN = Platform.OS === 'web'
  ? (typeof window !== 'undefined' && window.location.protocol === 'https:' ? window.location.origin : '')
  : (process.env.EXPO_PUBLIC_ERP_ORIGIN || '').replace(/\/$/, '');
const SESSION_KEY = 'jupiter-mobile-session-v1';
export type ActorKind = 'staff' | 'client';
export type MobileIdentity = { kind: ActorKind; name: string; role: string; permissions: string[]; customerCode?: string; staffId?: number };
type StoredSession = { kind: ActorKind; token: string; origin: string };

/** Serialize native secure-storage operations. A delayed clear from an old
 * session must not erase a newer login token saved in the meantime. */
let secureStoreTail: Promise<void> = Promise.resolve();
// Invalidate responses begun before a logout, replacement login or device revoke.
let enrollmentGeneration = 0;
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
// Dedicated installation credential. Never store listener or receiver keys in
// AsyncStorage, logs, app configuration, or a customer's session.
const MFS_ENROLLMENT_KEY = 'mfs-listener-enrollment-v1';
export const ENABLE_MFS_SMS_LISTENER = process.env.EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER === 'true';
// The existing API client is reused, but this opt-in feature refuses the
// legacy fallback ERP domain: an explicit installation origin is mandatory.
export function canEnrollMfsDevice(identity: MobileIdentity | null) {
  const configured=(process.env.EXPO_PUBLIC_ERP_ORIGIN||'').replace(/\/$/,'');
  let secure=false;try{apiTarget('/api/mobile/session');secure=configured===ERP_ORIGIN;}catch{}
  return ENABLE_MFS_SMS_LISTENER&&Platform.OS==='android'&&secure&&identity?.kind==='staff'&&['admin','super_admin'].includes(identity.role)&&Number.isSafeInteger(identity.staffId)&&(identity.permissions.includes('*')||(identity.permissions.includes('payment.configure')&&identity.permissions.includes('payments.settlement.settings')));
}
type MfsEnrollment={origin:string;staffId:number;deviceUuid:string;deviceToken:string};
const validMfsEnrollment=(x:unknown):x is MfsEnrollment=>{
  if(!x||typeof x!=='object')return false;
  const v=x as MfsEnrollment;
  return v.origin===ERP_ORIGIN&&Number.isSafeInteger(v.staffId)&&v.staffId>0&&typeof v.deviceUuid==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v.deviceUuid)&&typeof v.deviceToken==='string'&&/^[0-9a-f]{64}$/.test(v.deviceToken);
};
export function beginMfsEnrollment(identity: MobileIdentity): number {
  if (!canEnrollMfsDevice(identity)) throw Error('Listener enrollment is unavailable');
  return enrollmentGeneration;
}
export async function readMfsEnrollment(identity:MobileIdentity){
  if(!canEnrollMfsDevice(identity))return null;
  const expected=enrollmentGeneration;
  const session=await readSession();
  if(session?.kind!=='staff'||expected!==enrollmentGeneration)return null;
  return secureStoreOperation(async()=>{
    if(expected!==enrollmentGeneration)return null;
    const raw=await SecureStore.getItemAsync(MFS_ENROLLMENT_KEY);
    if(!raw||expected!==enrollmentGeneration)return null;
    try{
      const v:unknown=JSON.parse(raw);
      if(validMfsEnrollment(v))return v.staffId===identity.staffId?v:null;
    }catch{}
    await SecureStore.deleteItemAsync(MFS_ENROLLMENT_KEY);
    return null;
  });
}
export async function saveMfsEnrollment(identity:MobileIdentity,deviceUuid:unknown,deviceToken:unknown,expected:number){
  if(!canEnrollMfsDevice(identity))throw Error('Listener enrollment is unavailable');
  const v={origin:ERP_ORIGIN,staffId:identity.staffId,deviceUuid,deviceToken};
  if(!validMfsEnrollment(v))throw Error('Invalid enrollment response');
  const session=await readSession();
  return secureStoreOperation(async()=>{
    if(session?.kind!=='staff'||expected!==enrollmentGeneration)throw Error('Enrollment session changed');
    await SecureStore.setItemAsync(MFS_ENROLLMENT_KEY,JSON.stringify(v));
    // A queued session clear will delete this credential before the next session.
    if(expected!==enrollmentGeneration)throw Error('Enrollment session changed');
    return v;
  });
}
export async function clearMfsEnrollment(expected:number){
  if(Platform.OS!=='android')return;
  if(expected!==enrollmentGeneration)throw Error('Enrollment session changed');
  const revokeGeneration=++enrollmentGeneration;
  await secureStoreOperation(async()=>{
    if(revokeGeneration!==enrollmentGeneration)throw Error('Enrollment session changed');
    await SecureStore.deleteItemAsync(MFS_ENROLLMENT_KEY);
  });
}
export async function clearMobileSession() {
  if (Platform.OS !== 'web') {
    ++enrollmentGeneration;
    await secureStoreOperation(async () => {
      try { if(Platform.OS==='android')await SecureStore.deleteItemAsync(MFS_ENROLLMENT_KEY); }
      finally { await SecureStore.deleteItemAsync(SESSION_KEY); }
    });
  }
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
  ++enrollmentGeneration;
  await secureStoreOperation(async () => {
    // A replacement login (including a same-staff login after process restart)
    // must not inherit a listener credential from the prior local session.
    // Session restoration does not call this function and preserves enrollment.
    if (Platform.OS === 'android') await SecureStore.deleteItemAsync(MFS_ENROLLMENT_KEY);
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify({ kind, token, origin: ERP_ORIGIN } satisfies StoredSession));
  });
}
export async function storedActorKind(): Promise<ActorKind | null> { return (await readSession())?.kind || null; }
