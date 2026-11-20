import * as Location from 'expo-location';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { apiRequest, clearMobileSession, saveMobileSession, storedActorKind, type ActorKind, type MobileIdentity } from '@/lib/api';

type LoginInput = { identifier: string; password: string };
type AuthValue = { identity: MobileIdentity | null; loading: boolean; error: string; login(input: LoginInput): Promise<void>; logout(): Promise<void> };
const AuthContext = createContext<AuthValue | null>(null);
const asJson = async (response: Response) => response.json().catch(() => ({})) as Promise<any>;
async function locationPayload() {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) throw new Error('Location permission is required to sign in to JupiterBD ERP.');
  const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  return { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy };
}
async function loadIdentity(kind: ActorKind): Promise<MobileIdentity> {
  const response = await apiRequest(kind === 'staff' ? '/api/mobile/session' : '/api/client/me');
  const body = await asJson(response);
  if (!response.ok || !body.success) throw new Error(body.error || 'Session expired. Please sign in again.');
  if (kind === 'staff') return { kind, name: body.user.name, role: body.user.role, staffId: body.user.staffId, permissions: body.permissions || [] };
  return { kind, name: body.customer.name, role: 'client', customerCode: body.customer.customerCode, permissions: ['client.portal.self'] };
}
export function AuthProvider({ children }: React.PropsWithChildren) {
  const [identity, setIdentity] = useState<MobileIdentity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const restore = useCallback(async () => {
    try {
      const kind = await storedActorKind();
      if (kind) setIdentity(await loadIdentity(kind));
      else if (Platform.OS === 'web') {
        try { setIdentity(await loadIdentity('staff')); }
        catch { setIdentity(await loadIdentity('client')); }
      }
    } catch { await clearMobileSession(); setIdentity(null); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { const timer=setTimeout(()=>void restore(),0); return ()=>clearTimeout(timer); }, [restore]);
  useEffect(() => {
    if (identity?.kind !== 'staff' || Platform.OS === 'web') return;
    const heartbeat = async () => {
      if (AppState.currentState !== 'active') return;
      try {
        const response=await apiRequest('/api/session-heartbeat',{method:'POST'});
        if (response.status === 401 || response.status === 403) { await clearMobileSession(); setIdentity(null); }
      } catch { /* transient connectivity loss does not erase the local session */ }
    };
    const timer=setInterval(()=>void heartbeat(),4*60*1000);
    return ()=>clearInterval(timer);
  },[identity?.kind]);
  const login = useCallback(async ({ identifier, password }: LoginInput) => {
    setError('');
    const location = await locationPayload();
    const response = await apiRequest('/api/mobile/unified-login', {
      method: 'POST',
      body: JSON.stringify({ identifier: identifier.trim(), password, ...location }),
    });
    const body = await asJson(response);
    if (!response.ok || !body.success) throw new Error(body.error || 'Sign in failed.');
    if (body.kind !== 'staff' && body.kind !== 'client') throw new Error('ERP returned an invalid account type.');
    const kind: ActorKind = body.kind;
    await saveMobileSession(kind, body.mobileToken);
    try {
      const verifiedIdentity = await loadIdentity(kind);
      setIdentity(verifiedIdentity);
    } catch (error) {
      // A successful login response is not enough: never retain an unusable
      // token if the follow-up authenticated identity check fails.
      await clearMobileSession();
      setIdentity(null);
      throw error;
    }
  }, []);
  const logout = useCallback(async () => {
    const kind = identity?.kind;
    if (kind) {
      try { await apiRequest(kind === 'staff' ? '/api/logout' : '/api/client/logout', { method: 'POST' }); } catch { /* local sign-out must still complete */ }
    }
    await clearMobileSession();
    setIdentity(null);
  }, [identity]);
  const value = useMemo(() => ({ identity, loading, error, login: async (input: LoginInput) => { try { await login(input); } catch (e) { const message = e instanceof Error ? e.message : 'Sign in failed.'; setError(message); throw e; } }, logout }), [identity, loading, error, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
export function useAuth() { const value = useContext(AuthContext); if (!value) throw new Error('AuthProvider missing'); return value; }
