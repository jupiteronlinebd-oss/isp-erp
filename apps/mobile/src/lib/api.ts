import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { stopMfsNative } from '@/lib/mfs-native';

export const ERP_ORIGIN = (process.env.EXPO_PUBLIC_ERP_ORIGIN || 'https://erp.jupiterbd.net').replace(/\/$/, '');
const SESSION_KEY = 'jupiter-mobile-session-v1';
export type ActorKind = 'staff' | 'client';
export type MobileIdentity = { kind: ActorKind; name: string; role: string; permissions: string[]; customerCode?: string; staffId?: number };
type StoredSession = { kind: ActorKind; token: string };
async function readSession(): Promise<StoredSession | null> {
  if (Platform.OS === 'web') return null;
  const raw = await SecureStore.getItemAsync(SESSION_KEY);
  if (!raw) return null;
  try { const value=JSON.parse(raw) as StoredSession; if ((value?.kind === 'staff' || value?.kind === 'client') && typeof value.token === 'string' && /^[0-9a-f]{64}$/i.test(value.token)) return value; await SecureStore.deleteItemAsync(SESSION_KEY); return null; }
  catch { await SecureStore.deleteItemAsync(SESSION_KEY); return null; }
}
// Dedicated installation credential. Never store listener or receiver keys in
// AsyncStorage, logs, app configuration, or a customer's session.
const MFS_ENROLLMENT_KEY = 'mfs-listener-enrollment-v1';
export const ENABLE_MFS_SMS_LISTENER = process.env.EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER === 'true';
// The existing API client is reused, but this opt-in feature refuses the
// legacy fallback ERP domain: an explicit installation origin is mandatory.
export function canEnrollMfsDevice(identity: MobileIdentity | null) {
  const configured=(process.env.EXPO_PUBLIC_ERP_ORIGIN||'').replace(/\/$/,'');
  let secure=false;try{const u=new URL(configured);secure=u.protocol==='https:'&&u.origin===configured&&configured===ERP_ORIGIN;}catch{}
  return ENABLE_MFS_SMS_LISTENER&&Platform.OS==='android'&&secure&&identity?.kind==='staff'&&['admin','super_admin'].includes(identity.role)&&Number.isSafeInteger(identity.staffId)&&(identity.permissions.includes('*')||(identity.permissions.includes('payment.configure')&&identity.permissions.includes('payments.settlement.settings')));
}
type MfsEnrollment={origin:string;staffId:number;deviceUuid:string;deviceToken:string};
const validMfsEnrollment=(x:unknown):x is MfsEnrollment=>{
  if(!x||typeof x!=='object')return false;
  const v=x as MfsEnrollment;
  return v.origin===ERP_ORIGIN&&Number.isSafeInteger(v.staffId)&&v.staffId>0&&typeof v.deviceUuid==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v.deviceUuid)&&typeof v.deviceToken==='string'&&/^[0-9a-f]{64}$/.test(v.deviceToken);
};
export async function readMfsEnrollment(identity:MobileIdentity){
  if(!canEnrollMfsDevice(identity))return null;
  const raw=await SecureStore.getItemAsync(MFS_ENROLLMENT_KEY);
  if(!raw)return null;
  try{const v:unknown=JSON.parse(raw);if(validMfsEnrollment(v)&&v.staffId===identity.staffId)return v;}catch{}
  await clearMfsEnrollment();
  return null;
}
export async function saveMfsEnrollment(identity:MobileIdentity,deviceUuid:unknown,deviceToken:unknown){
  if(!canEnrollMfsDevice(identity))throw Error('Listener enrollment is unavailable');
  const v={origin:ERP_ORIGIN,staffId:identity.staffId,deviceUuid,deviceToken};
  if(!validMfsEnrollment(v))throw Error('Invalid enrollment response');
  await SecureStore.setItemAsync(MFS_ENROLLMENT_KEY,JSON.stringify(v));
  return v;
}
export async function clearMfsEnrollment(){if(Platform.OS==='android'){try{await stopMfsNative();}finally{await SecureStore.deleteItemAsync(MFS_ENROLLMENT_KEY);}}}
export async function clearMobileSession() { if (Platform.OS !== 'web') { try { await clearMfsEnrollment(); } finally { await SecureStore.deleteItemAsync(SESSION_KEY); } } }
export async function apiRequest(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (Platform.OS !== 'web') {
    headers.set('Origin', ERP_ORIGIN);
    headers.set('X-Jupiter-Mobile', '1');
    const session=await readSession();
    if (session) headers.set('Authorization', `Bearer ${session.token}`);
  }
  return fetch(`${ERP_ORIGIN}${path}`, { ...init, headers, credentials: 'include', cache: 'no-store' });
}
export async function saveMobileSession(kind: ActorKind, token: unknown) {
  if (Platform.OS === 'web') return;
  if (kind !== 'staff' && kind !== 'client') throw new Error('ERP returned an invalid account type.');
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/i.test(token)) throw new Error('ERP did not establish a secure mobile session.');
  await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify({ kind, token } satisfies StoredSession));
}
export async function storedActorKind(): Promise<ActorKind | null> { return (await readSession())?.kind || null; }
