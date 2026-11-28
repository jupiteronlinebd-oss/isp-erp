import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';
import { AuthProvider } from '@/auth/auth-context';
import { MobileMenuProvider } from '@/components/mobile-menu-provider';
import { MobileLanguageProvider } from '@/lib/mobile-language';
import { StartupScreen } from '@/components/startup-screen';
import { MobileBrandProvider } from '@/components/brand';

if (Platform.OS !== 'web') {
  void SplashScreen.preventAutoHideAsync().catch(() => undefined);
  SplashScreen.setOptions({ duration: 0, fade: false });
}

function PwaRegistration() {
  useEffect(() => {
    if (Platform.OS === 'web' && 'serviceWorker' in navigator && location.protocol === 'https:') {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
    }
  }, []);
  return null;
}
export default function RootLayout() {
  const [starting, setStarting] = useState(true);
  const finishStartup = useCallback(() => setStarting(false), []);
  const webStartupGuard = Platform.OS === 'web' ? { inert: starting || undefined } : {};
  return <MobileLanguageProvider><MobileBrandProvider><AuthProvider><MobileMenuProvider><PwaRegistration/><StatusBar style="dark"/>
    <View style={{ flex: 1, backgroundColor: '#F5F2FF' }}>
      <View {...webStartupGuard} style={{ flex: 1 }} pointerEvents={starting ? 'none' : 'auto'} aria-hidden={starting} accessibilityElementsHidden={starting} importantForAccessibility={starting ? 'no-hide-descendants' : 'auto'}>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#f7f8fc' } }} />
      </View>
      {starting && <StartupScreen onFinished={finishStartup}/>}
    </View>
  </MobileMenuProvider></AuthProvider></MobileBrandProvider></MobileLanguageProvider>;
}
