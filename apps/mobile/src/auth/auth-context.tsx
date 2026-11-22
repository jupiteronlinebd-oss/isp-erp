import * as Location from 'expo-location';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { apiRequest, clearMobileSession, saveMobileSession, storedActorKind, type ActorKind, type MobileIdentity } from '@/lib/api';
import { shouldEndStaffSession } from './staff-session-policy';

// A temporary API/GPS/transport outage is not evidence of token revocation.
class SessionVerificationError extends Error {
  readonly revoked: boolean;
  readonly status: number;
  constructor(message: string, revoked: boolean, status: number) {
    super(message);
    this.name = 'SessionVerificationError';
    this.revoked = revoked;
    this.status = status;
  }
}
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
  if (!response.ok || body?.success !== true) {
    throw new SessionVerificationError(
      typeof body?.error === 'string' ? body.error : 'Could not verify saved session.',
      shouldEndStaffSession(response.status, body),
      response.status,
    );
  }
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
        catch (error) {
          // Only an absent staff session permits discovery of a customer cookie.
          // An outage, permission failure or explicit staff revocation must not
          // silently switch actors or become a false revocation from client401.
          if (!(error instanceof SessionVerificationError && error.status === 401)) throw error;
          try { setIdentity(await loadIdentity('client')); }
          catch (clientError) {
            // No staff cookie and no customer cookie is a normal signed-out
            // browser visit, not an expired saved native session or outage.
            if (!(clientError instanceof SessionVerificationError && clientError.status === 401)) throw clientError;
            setIdentity(null);
          }
        }
      }
    } catch (error) {
      // Keep the encrypted token during transient network, server or permission
      // failures. Do not grant access until the backend verifies it on a future
      // app launch. Only an authenticated 401 or explicit revocation clears it.
      if (error instanceof SessionVerificationError && error.revoked) {
        await clearMobileSession();
        setError(error.message);
      } else {
        setError('Unable to verify saved session. Reopen the app when connected to retry.');
      }
      setIdentity(null);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { const timer=setTimeout(()=>void restore(),0); return ()=>clearTimeout(timer); }, [restore]);
  useEffect(() => {
    if (identity?.kind !== 'staff' || Platform.OS === 'web') return;
    let cancelled = false;
    let checkpointInFlight = false;
    const endSession = async (message: string) => {
      if (cancelled) return;
      await clearMobileSession();
      if (cancelled) return;
      setError(message);
      setIdentity(null);
    };
    const rejectExpiredSession = async (response: Response) => {
      if (response.status !== 401 && response.status !== 403) return false;
      const body = await asJson(response);
      // Only a 401 or the server's explicit geofence/block revocation ends a
      // native session. An unrelated 403 is not authentication expiry.
      if (!shouldEndStaffSession(response.status, body)) return false;
      await endSession(typeof body?.error === 'string' ? body.error : 'Staff session expired. Please sign in again.');
      return true;
    };
    const checkpoint = async () => {
      // Foreground only: no background location collection or geofence bypass.
      if (cancelled || checkpointInFlight || AppState.currentState !== 'active') return;
      checkpointInFlight = true;
      try {
        const status = await apiRequest('/api/session-location');
        if (cancelled || await rejectExpiredSession(status)) return;
        if (!status.ok) return; // Network/server errors must not extend the session.
        const body = await asJson(status);
        if (cancelled || body.success !== true || body.required !== true) return;
        const permission = await Location.getForegroundPermissionsAsync();
        if (cancelled) return;
        if (!permission.granted) {
          try { await apiRequest('/api/logout', { method: 'POST' }); } catch { /* best effort server revocation */ }
          await endSession('Location permission is required for this staff session.');
          return;
        }
        const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (cancelled || AppState.currentState !== 'active') return;
        // Preserve the GPS fix timestamp; stale cached fixes must not become fresh proof.
        const capturedAt = Number(position.timestamp);
        if (!Number.isFinite(capturedAt) || Math.abs(Date.now() - capturedAt) > 30_000) return;
        const response = await apiRequest('/api/session-location', {
          method: 'POST',
          body: JSON.stringify({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy: position.coords.accuracy,
            captured_at: capturedAt,
          }),
        });
        await rejectExpiredSession(response);
      } catch { /* A missed GPS fix cannot refresh the server's 60-second location TTL. */ }
      finally { checkpointInFlight = false; }
    };
    // Server location proof expires after 60 s; checkpoint every 25 s while foregrounded.
    void checkpoint();
    const timer = setInterval(() => { void checkpoint(); }, 25_000);
    // Retain the existing activity heartbeat; GPS checks are not a replacement.
    const heartbeat = async () => {
      if (cancelled || AppState.currentState !== 'active') return;
      try {
        const response = await apiRequest('/api/session-heartbeat', { method: 'POST' });
        if (!cancelled) await rejectExpiredSession(response);
      } catch { /* Transient connectivity loss does not erase the local session. */ }
    };
    const heartbeatTimer = setInterval(() => { void heartbeat(); }, 4 * 60 * 1000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void checkpoint();
    });
    return () => { cancelled = true; clearInterval(timer); clearInterval(heartbeatTimer); subscription.remove(); };
  }, [identity?.kind, identity?.staffId]);
  const login = useCallback(async ({ identifier, password }: LoginInput) => {
    setError('');
    const location = await locationPayload();
    // A new sign-in attempt must not inherit an earlier pending actor/token.
    // Keep transient restore failures recoverable until the user signs in again.
    setIdentity(null);
    await clearMobileSession();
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
      // A successful login response grants no access until verification. Retain
      // its token on transient failure for same-actor restore, not after revocation.
      if (error instanceof SessionVerificationError && error.revoked) {
        await clearMobileSession();
      }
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

