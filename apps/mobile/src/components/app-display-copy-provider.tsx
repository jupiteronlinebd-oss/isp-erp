import { AppState } from 'react-native';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { apiRequest } from '../lib/api';
import { displayLabel, EMPTY_PUBLISHED, readPublished, type CopyKey, type CopySnapshot, type DisplayLocale } from '../lib/app-display-copy';

export const COPY_PATH = '/api/mobile/display-copy';
type Context = { snapshot: CopySnapshot; refresh: () => Promise<void>; replace: (next: CopySnapshot) => void };
const AppCopy = createContext<Context>({ snapshot: EMPTY_PUBLISHED, refresh: async () => {}, replace: () => {} });

export function AppDisplayCopyProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState(EMPTY_PUBLISHED);
  const generation = useRef(0);
  const replace = useCallback((next: CopySnapshot) => {
    ++generation.current;
    setSnapshot(next);
  }, []);
  const refresh = useCallback(async () => {
    const attempt = ++generation.current;
    try {
      const response = await apiRequest(COPY_PATH);
      if (!response.ok) return;
      const payload = await response.json();
      const next = readPublished(payload.published);
      if (attempt === generation.current) setSnapshot(next);
    } catch { /* Embedded labels remain usable offline. */ }
  }, []);
  const invalidate = useCallback(() => { ++generation.current; }, []);
  useEffect(() => {
    const first = setTimeout(() => { void refresh(); }, 0);
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') void refresh(); });
    return () => { clearTimeout(first); invalidate(); sub.remove(); };
  }, [refresh, invalidate]);
  return <AppCopy.Provider value={{ snapshot, refresh, replace }}>{children}</AppCopy.Provider>;
}
export const useAppDisplayCopy = () => useContext(AppCopy);
export function useDisplayLabel(key: CopyKey, locale: DisplayLocale) {
  return displayLabel(useAppDisplayCopy().snapshot.copy, key, locale);
}
