import { createContext, useContext, useMemo, useState, type PropsWithChildren } from 'react';

type Language = 'en' | 'bn';
const Context = createContext<{ language: Language; setLanguage(language: Language): void } | null>(null);
export function MobileLanguageProvider({ children }: PropsWithChildren) {
  const [language, setLanguage] = useState<Language>('en');
  const value = useMemo(() => ({ language, setLanguage }), [language]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useMobileLanguage() {
  const value = useContext(Context);
  if (!value) throw new Error('MobileLanguageProvider missing');
  return value;
}
