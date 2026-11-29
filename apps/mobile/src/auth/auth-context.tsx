import * as Location from 'expo-location';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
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
  const existing = await Location.getForegroundPermissionsAsync();
  const permission = existing.granted || existing.canAskAgain === false ? existing : await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) throw new Error('Location permission is required to sign in to JupiterBD ERP.');
  const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  return { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy };
}
function verifiedIdentity(kind: ActorKind, body: any): MobileIdentity {
  // A successful status is not enough: reject malformed identity documents
  // before their fields can reach role checks or native navigation.
  const invalid = () => new Error('ERP returned an invalid account identity.');
  if (kind === 'staff') {
    const user = body?.user;
    if (!user || typeof user.name !== 'string' || typeof user.role !== 'string' || !user.role.trim() ||
        !Number.isSafeInteger(user.staffId) || user.staffId <= 0 ||
        !Array.isArray(body.permissions) || !body.permissions.every((permission: unknown) => typeof permission === 'string' && permission.trim().length > 0)) {
      throw invalid();
    }
    return { kind, name: user.name, role: user.role, staffId: user.staffId, permissions: [...body.permissions] };
  }
  const customer = body?.customer;
  if (!customer || typeof customer.name !== 'string' || typeof customer.customerCode !== 'string' || !customer.customerCode.trim()) {
    throw invalid();
  }
  return { kind, name: customer.name, role: 'client', customerCode: customer.customerCode, permissions: ['client.portal.self'] };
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
  return verifiedIdentity(kind, body);
}
export function AuthProvider({ children }: React.PropsWithChildren) {
  const [identity, setIdentity] = useState<MobileIdentity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Only retry a saved native session after a transient failure; never grant
  // access before a fresh successful server identity check.
  const [retryOnForeground, setRetryOnForeground] = useState(false);
  // Invalidate older restore requests when the user starts a new login/logout.
  const sessionRevision = useRef(0);
  // Foreground recovery is passive: a GPS permission prompt may emit an
  // AppState active event during an explicit login. It must not supersede it.
  const manualTransition = useRef<number | null>(null);
  const restore = useCallback(async () => {
    if (manualTransition.current !== null) return;
    const revision = ++sessionRevision.current;
    try {
      const kind = await storedActorKind();
      if (revision !== sessionRevision.current) return;
      if (kind) {
        const verified = await loadIdentity(kind);
        if (revision !== sessionRevision.current) return;
        setIdentity(verified);
        setRetryOnForeground(false);
        setError('');
      } else if (Platform.OS === 'web') {
        try {
          const verified = await loadIdentity('staff');
          if (revision !== sessionRevision.current) return;
          setIdentity(verified);
        } catch (error) {
          // Only an absent staff session permits discovery of a customer cookie.
          // An outage or explicit staff revocation must not switch actors.
          if (!(error instanceof SessionVerificationError && error.status === 401)) throw error;
          try {
            const verified = await loadIdentity('client');
            if (revision !== sessionRevision.current) return;
            setIdentity(verified);
          } catch (clientError) {
            if (!(clientError instanceof SessionVerificationError && clientError.status === 401)) throw clientError;
            if (revision !== sessionRevision.current) return;
            setIdentity(null);
          }
        }
      } else {
        setRetryOnForeground(false);
      }
    } catch (error) {
      if (revision !== sessionRevision.current) return;
      if (error instanceof SessionVerificationError && error.revoked) {
        setRetryOnForeground(false);
        setIdentity(null);
        setError(error.message);
        try {
          await clearMobileSession();
        } catch {
          if (revision === sessionRevision.current) {
            setError(error.message + ' Secure storage could not be cleared.');
          }
        }
        if (revision !== sessionRevision.current) return;
      } else {
        // Preserve the encrypted token through network/503/permission failures.
        // A later foreground transition will attempt server verification again.
        const savedKind = Platform.OS !== 'web' ? await storedActorKind().catch(() => null) : null;
        if (revision !== sessionRevision.current) return;
        setRetryOnForeground(Boolean(savedKind));
        setError('Unable to verify saved session. Reopen the app when connected to retry.');
      }
      setIdentity(null);
    } finally {
      if (revision === sessionRevision.current) setLoading(false);
    }
  }, []);
  useEffect(() => { const timer=setTimeout(()=>void restore(),0); return ()=>clearTimeout(timer); }, [restore]);
  useEffect(() => {
    if (Platform.OS === 'web' || !retryOnForeground || identity) return;
    let inFlight = false;
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active' || inFlight) return;
      inFlight = true;
      void restore().finally(() => { inFlight = false; });
    });
    return () => subscription.remove();
  }, [retryOnForeground, identity, restore]);
  useEffect(() => {
    if (!identity) return;
    const kind = identity.kind;
    let cancelled = false;
    // An old location/heartbeat response must never revoke a newer login.
    // Both a fresh login and explicit logout advance this generation.
    const activeSessionRevision = sessionRevision.current;
    let endingSession = false;
    const isCurrentSession = () => !cancelled && !endingSession && activeSessionRevision === sessionRevision.current;
    let checkpointInFlight = false;
    const endSession = async (message: string) => {
      if (!isCurrentSession()) return;
      // Server-confirmed revocation must retire the actor even if local
      // secure storage is unavailable. Fence duplicate in-flight revocations.
      endingSession = true;
      setRetryOnForeground(false);
      setError(message);
      setIdentity(null);
      try {
        await clearMobileSession();
      } catch {
        // The identity effect may already have cleaned up after sign-out;
        // only a newer auth transition should suppress this storage warning.
        if (activeSessionRevision === sessionRevision.current) {
          setError(message + ' Secure storage could not be cleared.');
        }
      }
    };
    const rejectExpiredSession = async (response: Response) => {
      if (!isCurrentSession() || (response.status !== 401 && response.status !== 403)) return false;
      const body = await asJson(response);
      if (!isCurrentSession()) return false;
      // Only a 401 or the server's explicit geofence/block revocation ends a
      // native session. An unrelated 403 is not authentication expiry.
      if (!shouldEndStaffSession(response.status, body)) return false;
      await endSession(typeof body?.error === 'string' ? body.error : 'Staff session expired. Please sign in again.');
      return true;
    };
    const checkpoint = async () => {
      // Foreground only: no background location collection or geofence bypass.
      if (kind !== 'staff' || Platform.OS === 'web' || !isCurrentSession() || checkpointInFlight || AppState.currentState !== 'active') return;
      checkpointInFlight = true;
      try {
        const status = await apiRequest('/api/session-location');
        if (!isCurrentSession() || await rejectExpiredSession(status)) return;
        if (!status.ok) return; // Network/server errors must not extend the session.
        const body = await asJson(status);
        if (!isCurrentSession() || body?.success !== true || body?.required !== true) return;
        const permission = await Location.getForegroundPermissionsAsync();
        if (!isCurrentSession()) return;
        if (!permission.granted) {
          // Advisory/alert-only GPS must not trigger a client-side logout.
          // Only the server's explicit block-mode policy authorizes local
          // sign-out here; its normal 401/should_logout revocation still wins.
          if (isCurrentSession() && body.mode === 'block' && body.timeout_enforced === true) {
            try { await apiRequest('/api/logout', { method: 'POST' }); } catch { /* best effort server revocation */ }
            if (isCurrentSession()) await endSession('Location permission is required for this staff session.');
          }
          return;
        }
        const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (!isCurrentSession() || AppState.currentState !== 'active') return;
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
      if (!isCurrentSession() || AppState.currentState !== 'active') return;
      try {
        const path = kind === 'client' ? '/api/client/session-heartbeat' : '/api/session-heartbeat';
        const response = await apiRequest(path, { method: 'POST' });
        if (isCurrentSession()) await rejectExpiredSession(response);
      } catch { /* Transient connectivity loss does not erase the local session. */ }
    };
    void heartbeat();
    const heartbeatTimer = setInterval(() => { void heartbeat(); }, 4 * 60 * 1000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active' && isCurrentSession()) { void heartbeat(); void checkpoint(); }
    });
    return () => { cancelled = true; clearInterval(timer); clearInterval(heartbeatTimer); subscription.remove(); };
  }, [identity]);
  const login = useCallback(async ({ identifier, password }: LoginInput) => {
    // Invalidate any older sign-in, restore or logout before asynchronous GPS
    // and server work. The last initiated auth transition wins.
    const revision = ++sessionRevision.current;
    manualTransition.current = revision;
    setError('');
    try {
      // Explicit account selection retires the previous local actor before
      // GPS can fail or background/foreground the app. A cancelled GPS fix
      // must not cause a retained older actor to restore on the next launch.
      setRetryOnForeground(false);
      setIdentity(null);
      await clearMobileSession();
      if (revision !== sessionRevision.current) return;
      const location = await locationPayload();
      if (revision !== sessionRevision.current) return;
      const response = await apiRequest('/api/mobile/unified-login', {
        method: 'POST',
        body: JSON.stringify({ identifier: identifier.trim(), password, ...location }),
      });
      if (revision !== sessionRevision.current) return;
      const body = await asJson(response);
      if (revision !== sessionRevision.current) return;
      if (!response.ok || body?.success !== true) throw new Error(body?.error || 'Sign in failed.');
      if (body.kind !== 'staff' && body.kind !== 'client') throw new Error('ERP returned an invalid account type.');
      const kind: ActorKind = body.kind;
      // A newer login may begin while SecureStore completes this queued write.
      await saveMobileSession(kind, body.mobileToken);
      if (revision !== sessionRevision.current) return;
      try {
        const verifiedIdentity = await loadIdentity(kind);
        if (revision !== sessionRevision.current) return;
        setIdentity(verifiedIdentity);
      } catch (error) {
        if (revision !== sessionRevision.current) return;
        // Do not grant access until the identity endpoint verifies this token.
        if (error instanceof SessionVerificationError && error.revoked) {
          await clearMobileSession();
          if (revision !== sessionRevision.current) return;
        } else {
          setRetryOnForeground(Platform.OS !== 'web');
        }
        setIdentity(null);
        throw error;
      }
    } catch (error) {
      // Neither an obsolete failed request nor its UI error may overwrite a
      // newer, successfully verified staff or customer session.
      if (revision !== sessionRevision.current) return;
      setError(error instanceof Error ? error.message : 'Sign in failed.');
      throw error;
    } finally {
      if (manualTransition.current === revision) {
        manualTransition.current = null;
        setLoading(false);
      }
    }
  }, []);
  const logout = useCallback(async () => {
    const revision = ++sessionRevision.current;
    manualTransition.current = revision;
    setRetryOnForeground(false);
    const kind = identity?.kind;
    // Start old-token revocation before queueing the local SecureStore clear.
    // apiRequest snapshots the bearer in the serialized storage read; a later
    // login cannot make this logout revoke its new token.
    const revoke = kind
      ? apiRequest(kind === 'staff' ? '/api/logout' : '/api/client/logout', { method: 'POST' }).catch(() => null)
      : null;
    // Retire the visible actor even when Android SecureStore cannot delete
    // the token. Never leave the old dashboard active with its checks disabled.
    setIdentity(null);
    // Local logout must not wait for an unreliable network. A newer login's
    // clear/save are queued *after* this deletion, never erased by it.
    try {
      await clearMobileSession();
    } catch {
      if (revision === sessionRevision.current) {
        setError('Signed out locally. Secure storage could not be cleared; do not assume the saved session was removed. Sign in again when storage is available.');
      }
    } finally {
      // Local logout must complete even when the remote revocation is delayed.
      if (manualTransition.current === revision) {
        manualTransition.current = null;
        setLoading(false);
      }
    }
    if (revoke) await revoke;
  }, [identity]);
  const value = useMemo(() => ({ identity, loading, error, login, logout }), [identity, loading, error, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
export function useAuth() { const value = useContext(AuthContext); if (!value) throw new Error('AuthProvider missing'); return value; }

