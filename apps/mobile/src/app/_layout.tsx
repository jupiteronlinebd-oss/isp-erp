import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { AuthProvider } from '@/auth/auth-context';
import { MobileLanguageProvider } from '@/lib/mobile-language';

function PwaRegistration() {
  useEffect(() => {
    if (Platform.OS === 'web' && 'serviceWorker' in navigator && location.protocol === 'https:') {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
    }
  }, []);
  return null;
}
export default function RootLayout() {
  return <MobileLanguageProvider><AuthProvider><PwaRegistration/><StatusBar style="dark"/><Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#f7f8fc' } }} /></AuthProvider></MobileLanguageProvider>;
}
