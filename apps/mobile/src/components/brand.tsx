import { Image, StyleSheet, type ImageStyle, type StyleProp } from 'react-native';

/** The user's supplied Jupiter Online Services artwork, kept intact. */
export function BrandLogo({ style }: { style?: StyleProp<ImageStyle> }) {
  return <Image source={require('../../assets/images/brand-logo.jpg')} resizeMode="contain"
    accessibilityLabel="Jupiter Online Services — Your Digital Dream" style={[styles.logo, style]} />;
}
const styles = StyleSheet.create({ logo: { width: 210, height: 160 } });
