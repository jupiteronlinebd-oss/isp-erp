import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../auth/auth-context';
import { apiRequest } from '../lib/api';
import { COPY_KEYS, DISPLAY_DEFAULTS, DISPLAY_LOCALES, displayLabel, readDraft, readPublished, verifyDisplayCopy,
  type CopyDraft, type CopyKey, type CopyOverrides, type CopySnapshot, type DisplayLocale } from '../lib/app-display-copy';
import { COPY_PATH, useAppDisplayCopy } from '../components/app-display-copy-provider';

const areas = [
  ['Home', 'homeTitle', 'homeSubtitle'], ['Client List', 'clientsTitle', 'clientsSubtitle'],
  ['Billing List', 'billingTitle', 'billingSubtitle'], ['Monitoring', 'monitoringTitle', 'monitoringSubtitle'],
  ['Login', 'loginTitle', 'loginSubtitle'], ['Recovery', 'recoveryTitle', 'recoverySubtitle'],
] as const;
export default function AppTextSettings() {
  const { identity, loading } = useAuth();
  const canEdit = identity?.kind === 'staff' && ['admin', 'super_admin'].includes(identity.role) &&
    (identity.permissions.includes('*') || identity.permissions.includes('ui.customize'));
  const actorId = canEdit ? identity?.staffId : undefined;
  return canEdit && actorId !== undefined ? <Editor key={actorId} /> :
    <View style={s.denied}>{loading ? <ActivityIndicator accessibilityLabel="Loading" /> :
      <><Text style={s.heading}>App text settings</Text><Text>Authorized administrators only.</Text>
      <Button label="Go back" onPress={() => router.back()} /></>}</View>;
}
function Editor() {
  const { replace } = useAppDisplayCopy();
  const safe = useSafeAreaInsets();
  const [pub, setPub] = useState<CopySnapshot>();
  const [draft, setDraft] = useState<CopyDraft | null>(null);
  const [copy, setCopy] = useState<CopyOverrides>({});
  const [locale, setLocale] = useState<DisplayLocale>('en');
  const [view, setView] = useState<'draft' | 'preview'>('draft');
  const [canPublish, setCanPublish] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [message, setMessage] = useState('');
  const active = useRef(true), inFlight = useRef(false);
  useEffect(() => { active.current = true; void load(); return () => { active.current = false; }; }, []);
  async function load() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setMessage('');
    try {
      const result = await apiRequest(COPY_PATH + '?view=admin');
      if (!result.ok) throw new Error('Cannot load app text settings.');
      const body = await result.json();
      const next = readPublished(body.published), saved = readDraft(body.draft);
      if (!active.current) return;
      setPub(next); setDraft(saved); setCopy(saved?.baseRevision === next.revision ? saved.copy : next.copy);
      setCanPublish(body.canPublish === true); setDirty(false); setStale(false); setConfirm(false);
      if (saved && saved.baseRevision !== next.revision) setMessage('Published text changed. Create a new draft from the current version.');
    } catch {
      if (active.current) setMessage('Cannot load app text settings. Try again.');
    } finally { inFlight.current = false; if (active.current) setBusy(false); }
  }
  async function submit(operation: 'draft' | 'publish') {
    if (inFlight.current || !pub || stale || (operation === 'publish' && (!canPublish || dirty || !draft || draft.baseRevision !== pub.revision))) return;
    inFlight.current = true; setBusy(true); setMessage('');
    try {
      const result = await apiRequest(COPY_PATH, { method: 'POST', body: JSON.stringify({
        operation, baseRevision: pub.revision, draftRevision: draft?.revision || '',
        ...(operation === 'draft' ? { copy: verifyDisplayCopy(copy) } : {}),
      }) });
      if (result.status === 409) {
        if (active.current) { setStale(true); setMessage('Another edit changed app text. Reload and review before publishing.'); }
        return;
      }
      if (!result.ok) throw new Error('Operation unavailable');
      const body = await result.json();
      const next = readPublished(body.published), saved = readDraft(body.draft);
      if (!active.current) return;
      setPub(next); setDraft(saved); setCopy(operation === 'publish' ? next.copy : saved?.copy || next.copy);
      setDirty(false); setConfirm(false);
      if (operation === 'publish') { replace(next); setMessage('App text published.'); }
      else setMessage('Draft saved. It is not visible in the app yet.');
    } catch {
      if (active.current) setMessage('Could not save app text. Use plain text and check the length limits.');
    } finally { inFlight.current = false; if (active.current) setBusy(false); }
  }
  const preview = (key: CopyKey) => displayLabel(copy, key, locale);
  return <ScrollView style={s.page} contentContainerStyle={{ padding: 18, paddingTop: safe.top + 13, paddingBottom: safe.bottom + 25 }}>
    <Button label="Back" onPress={() => router.back()} />
    <Text style={s.heading} accessibilityRole="header">App Text Settings</Text>
    <Text style={s.caption}>Edit public app labels only. Do not enter personal information or credentials. JupiterBD branding and payment actions stay unchanged.</Text>
    <View style={s.buttons}>
      {DISPLAY_LOCALES.map(lang => <Button key={lang} label={lang === 'en' ? 'English' : 'বাংলা'}
        selected={locale === lang} onPress={() => setLocale(lang)} />)}
      <Button label="Draft" selected={view === 'draft'} onPress={() => { setConfirm(false); setView('draft'); }} />
      <Button label="Preview" selected={view === 'preview'} onPress={() => setView('preview')} />
    </View>
    {!!message && <Text accessibilityLiveRegion="polite" style={s.caption}>{message}</Text>}
    {busy && <ActivityIndicator accessibilityLabel="Loading app text" />}
    {(!pub || stale) && <Button label="Reload current text" disabled={busy} onPress={() => void load()} />}
    {pub && view === 'draft' && COPY_KEYS.map(key => <View key={key} style={s.card}>
      <Text style={s.label}>{DISPLAY_DEFAULTS[key].en}</Text>
      <TextInput style={s.input} accessibilityLabel={DISPLAY_DEFAULTS[key].en} editable={!busy && !stale}
        placeholder={DISPLAY_DEFAULTS[key][locale]} value={copy[key]?.[locale] || ''}
        maxLength={key.endsWith('Title') ? 36 : 96}
        onChangeText={value => { setCopy(old => ({ ...old, [key]: { ...old[key], [locale]: value } })); setDirty(true); setConfirm(false); }} />
    </View>)}
    {pub && view === 'preview' && areas.map(([title, main, detail]) => <View key={title} style={s.card}>
      <Text style={s.label}>{title}</Text><Text style={s.preview}>{preview(main)}</Text>
      <Text style={s.caption}>{preview(detail)}</Text>
    </View>)}
    {pub && <View style={s.buttons}>
      <Button label="Save draft" disabled={busy || stale || !dirty} onPress={() => void submit('draft')} />
      {canPublish && <Button label="Publish…" disabled={busy || stale || dirty || !draft || draft.baseRevision !== pub.revision || view !== 'preview'} onPress={() => setConfirm(true)} />}
    </View>}
    {confirm && <View style={s.card}><Text style={s.label}>Publish the saved Bangla and English labels?</Text>
      <View style={s.buttons}><Button label="Cancel" disabled={busy} onPress={() => setConfirm(false)} />
        <Button label="Publish now" disabled={busy || stale} onPress={() => void submit('publish')} /></View></View>}
  </ScrollView>;
}
function Button({ label, disabled = false, selected = false, onPress }: { label: string; disabled?: boolean; selected?: boolean; onPress(): void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={[s.button, selected && s.selected, disabled && s.disabled]}>
    <Text style={[s.buttonText, selected && s.selectedText]}>{label}</Text>
  </Pressable>;
}
const s = StyleSheet.create({
  page: { backgroundColor: '#f7f4fb', flex: 1 },
  denied: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  heading: { fontWeight: '800', color: '#211634', fontSize: 27, marginVertical: 10 },
  caption: { color: '#5f506e', fontSize: 14, lineHeight: 20, marginBottom: 8 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 10 },
  button: { minHeight: 44, paddingHorizontal: 12, borderRadius: 10, justifyContent: 'center', alignSelf: 'flex-start', backgroundColor: '#ece0f4' },
  buttonText: { fontWeight: '700', color: '#602979' },
  selected: { backgroundColor: '#71328b' }, selectedText: { color: '#fff' }, disabled: { opacity: 0.44 },
  card: { padding: 12, borderRadius: 13, marginVertical: 4, backgroundColor: '#fff', borderColor: '#e9dff1', borderWidth: 1 },
  label: { fontWeight: '700', color: '#211634' }, preview: { fontSize: 22, fontWeight: '800', color: '#211634', paddingVertical: 5 },
  input: { color: '#211634', borderWidth: 1, borderColor: '#d8c8e5', borderRadius: 9, minHeight: 44, marginTop: 8, paddingHorizontal: 9 },
});
