import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Image, StyleSheet, Text, type ImageStyle, type StyleProp } from 'react-native';
import { ERP_ORIGIN, readMobileBrand, type MobileBrand } from '@/lib/api';

type BrandState = { brand: MobileBrand | null; ready: boolean };
const BrandContext = createContext<BrandState>({ brand: null, ready: false });
export function MobileBrandProvider({ children }: PropsWithChildren) {
  const [state, setState] = useState<BrandState>({ brand: null, ready: false });
  useEffect(() => {
    let active = true, sequence = 0;
    const refresh = async () => {
      const id = ++sequence;
      let brand: MobileBrand | null = null;
      try { brand = await readMobileBrand(); } catch { /* Neutral fallback before verified configuration. */ }
      if (active && id === sequence) setState(previous => ({ brand: brand ?? previous.brand, ready: true }));
    };
    void refresh();
    const subscription = AppState.addEventListener('change', value => { if (value === 'active') void refresh(); });
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, 60_000);
    return () => { active = false; subscription.remove(); clearInterval(timer); };
  }, []);
  return <BrandContext.Provider value={state}>{children}</BrandContext.Provider>;
}
export function useMobileBrand() { return useContext(BrandContext); }
export function BrandLogo({ style }: { style?: StyleProp<ImageStyle> }) {
  const { brand } = useMobileBrand();
  if (brand?.logoHidden) return null;
  if (!brand?.logoPath) return <Text accessibilityLabel={brand?.companyName || 'ISP ERP'} style={styles.wordmark}>{brand?.companyName || 'ISP ERP'}</Text>;
  // The legacy approved artwork is used only when the same tenant's published
  // configuration explicitly selects the original built-in logo.
  const source = brand.logoPath === '/jupiter-logo.png' ? require('../../assets/images/brand-logo.jpg') : { uri: ERP_ORIGIN + brand.logoPath };
  return <Image source={source} resizeMode="contain" accessibilityLabel={brand.companyName} style={[styles.logo, style]} />;
}
const styles = StyleSheet.create({ logo: { width: 210, height: 160 }, wordmark: { fontSize: 19, fontWeight: '700', color: '#1E293B', textAlign: 'center' } });
