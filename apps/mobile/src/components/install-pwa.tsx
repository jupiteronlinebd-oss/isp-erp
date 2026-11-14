import { useEffect, useState } from 'react';
import { Platform, Pressable, Text } from 'react-native';

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

export function InstallPwaButton() {
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const standalone = window.matchMedia('(display-mode: standalone)').matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    const timer = setTimeout(() => setInstalled(standalone), 0);
    const onPrompt = (event: Event) => { event.preventDefault(); setInstallEvent(event as InstallEvent); };
    const onInstalled = () => { setInstalled(true); setInstallEvent(null); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => { clearTimeout(timer); window.removeEventListener('beforeinstallprompt', onPrompt); window.removeEventListener('appinstalled', onInstalled); };
  }, []);
  if (Platform.OS !== 'web' || installed) return null;
  const install = async () => {
    if (installEvent) {
      await installEvent.prompt();
      const choice = await installEvent.userChoice;
      if (choice.outcome === 'accepted') setInstalled(true);
      setInstallEvent(null);
      return;
    }
    if (typeof window !== 'undefined') {
      const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
      window.alert(ios
        ? 'Safari-তে Share চাপুন, তারপর Add to Home Screen নির্বাচন করুন।'
        : 'Chrome menu (⋮) খুলে Install app অথবা Add to Home screen নির্বাচন করুন।');
    }
  };
  return <Pressable accessibilityRole="button" onPress={() => void install()} style={{alignSelf:'center',marginTop:12,paddingVertical:10,paddingHorizontal:15,borderRadius:9,borderWidth:1,borderColor:'#0789b5'}}><Text style={{color:'#0789b5',fontWeight:'800'}}>Install JupiterBD Mobile App</Text></Pressable>;
}
