import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/auth/auth-context';
import { apiRequest, type MobileIdentity } from '@/lib/api';
import { parseNativeMenu, type NativeMenuConfig } from '@/lib/mobile-menu';

type MenuContextValue = { config:NativeMenuConfig|null; refresh():Promise<void> };
const Context=createContext<MenuContextValue|null>(null);

/** A published ERP Customizer revision is read on sign-in, on foreground
 * resume and periodically while active. Presentation failures preserve the
 * last valid menu for this exact login only, never another actor's settings.
 * Server authorization is mandatory for every actual business API/action.
 */
export function MobileMenuProvider({children}:PropsWithChildren) {
  const {identity}=useAuth();
  const [snapshot,setSnapshot]=useState<{owner:MobileIdentity;config:NativeMenuConfig}|null>(null);
  // Gate during render, not just in an effect: a newly signed-in actor must
  // never receive the preceding actor's published labels, even for one frame.
  // Reset on an identity transition during render, so even a reused identity
  // object after sign-out cannot resurrect a previously published menu.
  if(snapshot && snapshot.owner!==identity)setSnapshot(null);
  const config=snapshot && snapshot.owner===identity ? snapshot.config : null;
  const activeOwner=useRef<MobileIdentity|null>(null);
  const generation=useRef(0);
  const requestSequence=useRef(0);
  const refresh=useCallback(async()=>{
    // A completed dashboard request can invoke an old refresh closure after
    // another login. Do not let it consume the new login's request sequence.
    if(identity?.kind!=='staff' || activeOwner.current!==identity)return;
    const mine=generation.current;
    const requestId=++requestSequence.current;
    try {
      const response=await apiRequest('/api/mobile/menu');
      // An explicit authentication/authorization rejection is not an
      // offline outage. Revoke only the current login's latest snapshot.
      if(response.status===401 || response.status===403){
        if(mine===generation.current && requestId===requestSequence.current)setSnapshot(null);
        return;
      }
      if(!response.ok)return;
      const next=parseNativeMenu(await response.json());
      if(next && mine===generation.current && requestId===requestSequence.current)setSnapshot({owner:identity,config:next});
    } catch { /* Offline: retain this login's last verified menu only. */ }
  },[identity]);
  useEffect(()=>{
    const startGeneration=++generation.current;
    const startSequence=++requestSequence.current;
    activeOwner.current=identity?.kind==='staff' ? identity : null;
    if(identity?.kind!=='staff')return;
    // Schedule the initial request outside effect setup. A cancelled setup or
    // a newer explicit refresh must not start another request from this task.
    void Promise.resolve().then(()=>{
      if(generation.current===startGeneration && requestSequence.current===startSequence)return refresh();
    });
    const subscription=AppState.addEventListener('change',state=>{
      if(state==='active')void refresh();
    });
    const timer=setInterval(()=>{
      if(AppState.currentState==='active')void refresh();
    },60_000);
    return ()=>{activeOwner.current=null;generation.current++;requestSequence.current++;subscription.remove();clearInterval(timer);};
  },[identity,refresh]);
  return <Context.Provider value={{config,refresh}}>{children}</Context.Provider>;
}
export function useMobileMenu(){
  const value=useContext(Context);
  if(!value)throw new Error('MobileMenuProvider missing');
  return value;
}
