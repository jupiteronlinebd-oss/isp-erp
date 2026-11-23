import { useLayoutEffect, useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { apiRequest } from '../lib/api';

type Props = { customerId: number; remoteIp: string | null; ipState: string; authorized: boolean; t?: (label:string)=>string };
export function CustomerRouterManagementLink({ customerId, remoteIp, ipState, authorized, t = label => label }: Props) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = Platform.OS !== 'web' && authorized && Number.isSafeInteger(customerId) && customerId > 0 && ipState === 'live' && !!remoteIp;
  const current = useRef({ customerId, remoteIp, valid });
  const serial = useRef(0);
  const running = useRef(false);
  useLayoutEffect(() => {
    current.current = { customerId, remoteIp, valid };
    return () => { ++serial.current; running.current = false; };
  }, [customerId, remoteIp, valid]);
  async function open() {
    if (!valid || !remoteIp || running.current) return;
    const currentAttempt = ++serial.current;
    const stillCurrent = () => currentAttempt === serial.current &&
      current.current.customerId === customerId && current.current.remoteIp === remoteIp && current.current.valid;
    running.current = true; setBusy(true); setMessage('');
    try {
      // The ERP request goes to the authenticated origin. The external browser
      // gets only the returned HTTPS URL. No token, query, referrer or embedded webview.
      const r = await apiRequest('/api/mobile/customer-router-management/' + customerId, { headers: { 'X-Jupiter-Observed-IP': remoteIp } });
      if (!stillCurrent()) return;
      if (!r.ok) { setMessage(t('No configured router link for this live session.')); return; }
      const value: unknown = (await r.json()).url;
      if (typeof value !== 'string' || !/^https:\/\/[a-z0-9.-]+(?::[1-9][0-9]{0,4})?\/[A-Za-z0-9_./~-]*$/.test(value)) throw new Error('Invalid destination');
      const url = new URL(value);
      if (url.username || url.password || url.search || url.hash || url.href !== value) throw new Error('Invalid destination');
      if (stillCurrent()) await WebBrowser.openBrowserAsync(url.href);
    } catch {
      if (stillCurrent()) setMessage(t('Could not open the router login. Check your network access.'));
    } finally {
      if (stillCurrent()) { running.current = false; setBusy(false); }
    }
  }
  if (!remoteIp) return <Text>{t('Router link unavailable')}</Text>;
  if (!valid) return <Text>{remoteIp}</Text>;
  return <View>
    <Pressable accessibilityRole="link" accessibilityLabel={t('Open known router login for') + ' ' + remoteIp}
      accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => void open()} style={{ minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: '#71328b', fontWeight: '700' }}>{busy ? t('Checking router link…') : remoteIp + ' ↗'}</Text>
    </Pressable>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
  </View>;
}
