import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Platform, StyleSheet, View, type ImageResizeMode } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { BrandLogo, useMobileBrand } from './brand';

// This is the original portrait preview approved by the owner, without edits.
const artwork = require('../../assets/images/startup-screen.png');
const ART_WIDTH = 852;
const ART_HEIGHT = 1846;
const MIN_DISPLAY_MS = 900;
const MAX_STARTUP_MS = 4000;

function resizeModeFor(width: number, height: number): ImageResizeMode {
  if (!width || !height) return 'cover';
  const scale = Math.max(width / ART_WIDTH, height / ART_HEIGHT);
  const cropX = (ART_WIDTH - width / scale) / 2;
  const cropY = (ART_HEIGHT - height / scale) / 2;
  // The protected region includes the entire wordmark, tagline and three dots.
  // Very narrow or landscape windows may use contain; never stretch the logo.
  return cropX <= 110 && ART_WIDTH - cropX >= 750 && cropY <= 530 && ART_HEIGHT - cropY >= 1200
    ? 'cover' : 'contain';
}

async function releaseNativeSplash() {
  if (Platform.OS !== 'web') await SplashScreen.hideAsync().catch(() => undefined);
}

export function StartupScreen({ onFinished }: { onFinished: () => void }) {
  const {brand,ready}=useMobileBrand();
  const approvedArtwork=brand?.logoPath === '/jupiter-logo.png' && !brand.logoHidden;
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [imageSettled, setImageSettled] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const finished = useRef(false);
  const laidOut = viewport.width > 0 && viewport.height > 0;
  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    void releaseNativeSplash();
    onFinished();
  }, [onFinished]);

  useEffect(() => {
    // Neither a missing image nor a slow authenticated request can hold the
    // launch overlay indefinitely. Authentication continues in the mounted app.
    const watchdog = setTimeout(finish, MAX_STARTUP_MS);
    return () => clearTimeout(watchdog);
  }, [finish]);

  useEffect(() => {
    if (!laidOut || !ready || (approvedArtwork && !imageSettled)) return;
    // Release the OS splash only after the artwork is decoded and laid out.
    void releaseNativeSplash();
    const timer = setTimeout(finish, MIN_DISPLAY_MS);
    return () => clearTimeout(timer);
  }, [laidOut, imageSettled, finish, approvedArtwork, ready]);

  return <View
    style={styles.screen}
    accessible
    accessibilityRole="progressbar"
    accessibilityLabel={brand?.companyName || "ISP ERP"}
    accessibilityState={{ busy: true }}
    onLayout={({ nativeEvent: { layout } }) => setViewport({ width: layout.width, height: layout.height })}
  >
    <StatusBar hidden animated={false}/>
    {!approvedArtwork || imageFailed ? <BrandLogo/> : <Image
      source={artwork}
      style={styles.artwork}
      resizeMode={resizeModeFor(viewport.width, viewport.height)}
      fadeDuration={0}
      accessible={false}
      onLoad={() => setImageSettled(true)}
      onError={() => { setImageFailed(true); setImageSettled(true); }}
    />}
  </View>;
}

const styles = StyleSheet.create({
  screen: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 100, backgroundColor: '#F5F2FF', alignItems: 'center', justifyContent: 'center' },
  artwork: { width: '100%', height: '100%' },
});
