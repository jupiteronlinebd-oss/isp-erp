import { ImageBackground, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';

/**
 * The approved original portrait splash (never the rejected 1:1 crop).
 * Drawn after Android's OS-controlled splash, which cannot display a full-bleed
 * illustration on Android 12+. No timer delays authentication or navigation.
 */
export function ApprovedStartupScreen() {
  return (
    <ImageBackground
      source={require('../../assets/images/approved-portrait-splash.webp')}
      resizeMode="cover"
      accessibilityLabel="Jupiter Online Services — Your Digital Dream. Opening your account."
      style={styles.fullscreen}
    >
      <StatusBar hidden />
    </ImageBackground>
  );
}

const styles = StyleSheet.create({
  fullscreen: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#f4f2ff',
  },
});
