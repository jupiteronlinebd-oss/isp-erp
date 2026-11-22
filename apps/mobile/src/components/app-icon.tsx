import { SymbolView, type SymbolViewProps } from 'expo-symbols';

const names = {
  home: { ios: 'square.grid.2x2', android: 'dashboard', web: 'dashboard' },
  customers: { ios: 'person.2', android: 'group', web: 'group' },
  billing: { ios: 'doc.text', android: 'receipt_long', web: 'receipt_long' },
  collection: { ios: 'banknote', android: 'payments', web: 'payments' },
  support: { ios: 'ticket', android: 'confirmation_number', web: 'confirmation_number' },
  network: { ios: 'wifi', android: 'router', web: 'router' },
  hrm: { ios: 'clock', android: 'schedule', web: 'schedule' },
  branches: { ios: 'building.2', android: 'apartment', web: 'apartment' },
  reports: { ios: 'chart.bar', android: 'bar_chart', web: 'bar_chart' },
  btrc: { ios: 'doc.text.magnifyingglass', android: 'description', web: 'description' },
  olt: { ios: 'antenna.radiowaves.left.and.right', android: 'settings_input_antenna', web: 'settings_input_antenna' },
  accounting: { ios: 'chart.xyaxis.line', android: 'monitoring', web: 'monitoring' },
  paymentSettings: { ios: 'gearshape', android: 'settings', web: 'settings' },
  menu: { ios: 'line.3.horizontal', android: 'menu', web: 'menu' },
  search: { ios: 'magnifyingglass', android: 'search', web: 'search' },
  refresh: { ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' },
  person: { ios: 'person.crop.circle', android: 'account_circle', web: 'account_circle' },
  logout: { ios: 'rectangle.portrait.and.arrow.right', android: 'logout', web: 'logout' },
  close: { ios: 'xmark', android: 'close', web: 'close' },
  back: { ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' },
  eye: { ios: 'eye', android: 'visibility', web: 'visibility' },
  eyeOff: { ios: 'eye.slash', android: 'visibility_off', web: 'visibility_off' },
  arrow: { ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' },
  lock: { ios: 'lock.shield', android: 'verified_user', web: 'verified_user' },
} satisfies Record<string, SymbolViewProps['name']>;
export type AppIconName = keyof typeof names;
export function AppIcon({ name, color = '#496f9d', size = 24 }: { name: AppIconName; color?: string; size?: number }) {
  return <SymbolView name={names[name]} size={size} tintColor={color} style={{ width: size, height: size }} />;
}
