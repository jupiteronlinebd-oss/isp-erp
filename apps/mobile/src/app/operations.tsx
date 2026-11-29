import { useLocalSearchParams, router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/auth/auth-context';
import { apiRequest, canEnrollMfsDevice, readMfsEnrollment, saveMfsEnrollment, clearMfsEnrollment, type MobileIdentity } from '@/lib/api';
import { mfsNativeAvailable, mfsNativeEnabled, mfsNativeGeneration, openMfsNotificationAccess, startMfsNative, stopMfsNative, type MfsReceiver } from '@/lib/mfs-native';
import { canOpenStaffModule, findStaffModule, hasStaffPermission, isStaffAdministrator, staffDataPath, type StaffModule } from '@/lib/staff-modules';

type Row = Record<string, unknown>;
type Payload = Record<string, unknown>;
type Translate = (label: string) => string;
const bn: Record<string, string> = {
  'Clients':'গ্রাহক', 'Billing & collections':'বিলিং ও আদায়', 'Support tickets':'সাপোর্ট টিকিট',
  'Network monitoring':'নেটওয়ার্ক মনিটরিং', 'Branch / POP':'ব্রাঞ্চ / পপ', 'Reports':'রিপোর্ট',
  'BTRC Reports':'বিটিআরসি রিপোর্ট', 'OLT Monitoring':'ওএলটি মনিটরিং', 'Network Accounting':'নেটওয়ার্ক অ্যাকাউন্টিং',
  'Payment Settings':'পেমেন্ট সেটিংস', 'Back':'ফিরে যান', 'Refresh':'রিফ্রেশ', 'Search':'খুঁজুন',
  'Search these records':'রেকর্ড খুঁজুন', 'Apply':'প্রয়োগ', 'Invoices':'ইনভয়েস', 'Collections':'আদায়',
  'Devices':'ডিভাইস', 'ONUs':'ওএনইউ', 'Alerts':'সতর্কতা', 'Branches':'ব্রাঞ্চ', 'POPs':'পপ',
  'Sessions':'সেশন', 'Usage':'ব্যবহার', 'Flows':'ফ্লো', 'NAT':'ন্যাট', 'DNS':'ডিএনএস',
  'New clients':'নতুন গ্রাহক', 'Disconnected':'বিচ্ছিন্ন গ্রাহক', 'Packages':'প্যাকেজ',
  'Package changes':'প্যাকেজ পরিবর্তন', 'Due balances':'বকেয়া', 'Tickets':'টিকিট', 'Security':'নিরাপত্তা',
  'Settlement modes':'সেটেলমেন্ট মোড', 'Merchant accounts':'মার্চেন্ট অ্যাকাউন্ট', 'Visibility':'দৃশ্যমানতা',
  'From (YYYY-MM-DD)':'শুরু (YYYY-MM-DD)', 'To (YYYY-MM-DD)':'শেষ (YYYY-MM-DD)',
  'No records found':'কোনো রেকর্ড পাওয়া যায়নি', 'No verified records were returned for these filters.':'এই ফিল্টারের জন্য কোনো যাচাইকৃত রেকর্ড পাওয়া যায়নি।',
  'Previous':'আগের', 'Next':'পরের', 'Page':'পৃষ্ঠা', 'Show more':'আরও দেখুন', 'Sign in again':'আবার লগ ইন',
  'Module unavailable':'মডিউল পাওয়া যাচ্ছে না', 'Your account cannot open this module.':'আপনার অ্যাকাউন্টের এই মডিউল খোলার অনুমতি নেই।',
  'Loading records…':'রেকর্ড লোড হচ্ছে…', 'Customer':'গ্রাহক', 'Code':'কোড', 'Phone':'ফোন',
  'Package':'প্যাকেজ', 'Monthly bill':'মাসিক বিল', 'Due':'বকেয়া', 'Expires':'মেয়াদ', 'Zone':'জোন',
  'Connection':'সংযোগ', 'Last checked':'সর্বশেষ যাচাই', 'Amount':'পরিমাণ', 'Status':'অবস্থা', 'Issued':'ইস্যু',
  'Method':'পদ্ধতি', 'Received by':'গ্রহণকারী', 'Date':'তারিখ', 'Reference':'রেফারেন্স',
  'Assigned to':'দায়িত্বপ্রাপ্ত', 'Priority':'অগ্রাধিকার', 'Created':'তৈরি', 'Unassigned':'অনির্ধারিত',
  'Model':'মডেল', 'IP address':'আইপি ঠিকানা', 'Last seen':'সর্বশেষ দেখা', 'Branch':'ব্রাঞ্চ',
  'POP':'পপ', 'OLT':'ওএলটি', 'PON':'পন', 'RX power':'আরএক্স শক্তি', 'TX power':'টিএক্স শক্তি',
  'Distance':'দূরত্ব', 'Severity':'গুরুত্ব', 'Detected':'শনাক্ত', 'Resolved':'সমাধান',
  'Address':'ঠিকানা', 'Contact':'যোগাযোগ', 'Router':'রাউটার', 'Username':'ইউজার নেম', 'Started':'শুরু',
  'Ended':'শেষ', 'Download':'ডাউনলোড', 'Upload':'আপলোড', 'Period':'সময়কাল', 'Samples':'নমুনা',
  'Protocol':'প্রোটোকল', 'Source':'উৎস', 'Destination':'গন্তব্য', 'Domain':'ডোমেইন',
  'Gateway':'গেটওয়ে', 'Mode':'মোড', 'Updated':'হালনাগাদ', 'Environment':'পরিবেশ', 'Portal':'পোর্টাল',
  'Enabled':'সক্রিয়', 'Disabled':'নিষ্ক্রিয়', 'Saved monthly reports':'সংরক্ষিত মাসিক রিপোর্ট',
  'Select a month to view its saved report.':'সংরক্ষিত রিপোর্ট দেখতে মাস নির্বাচন করুন।',
  'No saved monthly reports available.':'কোনো সংরক্ষিত মাসিক রিপোর্ট নেই।',
  'Report generated':'রিপোর্ট তৈরি', 'Subscribers':'গ্রাহক', 'Recorded sessions':'রেকর্ড করা সেশন',
  'These screens show existing ERP records.':'এখানে বিদ্যমান ERP রেকর্ড দেখানো হচ্ছে।',
  'Recorded status':'রেকর্ড করা অবস্থা', 'Unknown':'অজানা', 'Read-only configuration':'কনফিগারেশন দেখুন',
  'Gateway activation and merchant credentials are managed in ERP settings.':'গেটওয়ে সক্রিয়করণ ও মার্চেন্ট তথ্য ERP সেটিংস থেকে পরিচালিত হয়।',
  'Invoice records (latest 500)':'ইনভয়েস রেকর্ড (সর্বশেষ ৫০০)',
  'Ticket queue (latest 100)':'টিকিট তালিকা (সর্বশেষ ১০০)',
  'Network inventory (bounded recent records)':'নেটওয়ার্ক তালিকা (সীমিত সাম্প্রতিক রেকর্ড)',
  'Report preview (up to 2,000 records)':'রিপোর্ট প্রিভিউ (সর্বোচ্চ ২,০০০ রেকর্ড)',
  'Recent records':'সাম্প্রতিক রেকর্ড', 'Retry':'আবার চেষ্টা',
  'Create support ticket':'সাপোর্ট টিকিট তৈরি', 'Update ticket status':'টিকিটের অবস্থা পরিবর্তন',
  'Change status':'অবস্থা পরিবর্তন', 'Cancel':'বাতিল', 'Change customer':'গ্রাহক পরিবর্তন',
  'Search customer name, code or phone':'গ্রাহকের নাম, কোড বা ফোন খুঁজুন', 'Select customer':'গ্রাহক নির্বাচন',
  'Subject':'বিষয়', 'Description':'বিস্তারিত', 'Review ticket':'টিকিট পর্যালোচনা', 'Review change':'পরিবর্তন পর্যালোচনা',
  'Review before saving':'সংরক্ষণের আগে পর্যালোচনা করুন', 'Create ticket':'টিকিট তৈরি করুন', 'Save status':'অবস্থা সংরক্ষণ',
  'Back to edit':'সম্পাদনায় ফিরে যান', 'Saving…':'সংরক্ষণ হচ্ছে…', 'Close and refresh':'বন্ধ করে রিফ্রেশ',
  'Open':'খোলা', 'In progress':'কাজ চলছে', 'Pending':'অপেক্ষমান', 'Closed':'বন্ধ',
  'Low':'কম', 'Medium':'মাঝারি', 'High':'বেশি', 'Urgent':'জরুরি', 'Current status':'বর্তমান অবস্থা',
  'New status':'নতুন অবস্থা', 'Ticket created':'টিকিট তৈরি হয়েছে', 'Ticket updated':'টিকিট হালনাগাদ হয়েছে',
  'Select an existing customer first.':'আগে একজন বিদ্যমান গ্রাহক নির্বাচন করুন।',
  'Enter a subject and description.':'বিষয় ও বিস্তারিত লিখুন।', 'Choose a different status.':'ভিন্ন অবস্থা নির্বাচন করুন।',
  'Check the ticket queue before submitting again.':'আবার জমা দেওয়ার আগে টিকিট তালিকা যাচাই করুন।',
};
const list = (value: unknown): Row[] => Array.isArray(value)
  ? value.filter((item): item is Row => !!item && typeof item === 'object' && !Array.isArray(item)) : [];
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const value = (v: unknown) => v == null || v === '' ? '—' : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '—';
const money = (v: unknown) => v == null || v === '' || !Number.isFinite(Number(v)) ? '—' : `৳${Number(v).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const bytes = (v: unknown) => {
  if (v == null || v === '' || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(2)} MB` : `${n.toLocaleString('en-BD')} B`;
};
const reportTabs = [
  ['customers', 'Clients', 'customers.view'], ['newCustomers', 'New clients', 'customers.view'],
  ['disconnected', 'Disconnected', 'customers.view'], ['packages', 'Packages', 'customers.view'],
  ['packageChanges', 'Package changes', 'customers.view'], ['invoices', 'Invoices', 'billing.view'],
  ['payments', 'Collections', 'payments.view'], ['due', 'Due balances', 'billing.view'],
  ['tickets', 'Tickets', 'customers.view'], ['security', 'Security', 'audit.view'],
] as const;

const ticketStatuses = [['open', 'Open'], ['in_progress', 'In progress'], ['pending', 'Pending'], ['resolved', 'Resolved'], ['closed', 'Closed']] as const;
const ticketPriorities = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['urgent', 'Urgent']] as const;
type SupportInput = { kind: 'create'; customerId: number; subject: string; description: string; priority: string }
  | { kind: 'status'; ticketId: number; status: string };
type SupportEdit = { kind: 'create' } | { kind: 'status'; ticket: Row };
export class SupportRequestError extends Error {
  constructor(message: string, public status: number, public uncertain = false) { super(message); }
}
/** A per-editor lock prevents two rapid taps from creating duplicate tickets. */
export function createSupportSubmitter(send: typeof apiRequest = apiRequest) {
  let inFlight = false;
  return async (identity: MobileIdentity | null, input: SupportInput) => {
    if (!isStaffAdministrator(identity)) throw new SupportRequestError('Administrator access required', 403);
    if (inFlight) throw new SupportRequestError('A support request is already being saved.', 409);
    let path: string;
    let body: Record<string, unknown>;
    if (input.kind === 'create') {
      if (!Number.isSafeInteger(input.customerId) || input.customerId < 1) throw new SupportRequestError('Select an existing customer first.', 400);
      const subject = input.subject.trim(); const description = input.description.trim();
      if (!subject || !description || subject.length > 200 || description.length > 5000) throw new SupportRequestError('Enter a subject and description.', 400);
      if (!ticketPriorities.some(([key]) => key === input.priority)) throw new SupportRequestError('Invalid ticket priority', 400);
      path = '/api/tickets-new';
      body = { customer_id: input.customerId, subject, description, priority: input.priority };
    } else {
      if (!Number.isSafeInteger(input.ticketId) || input.ticketId < 1 || !ticketStatuses.some(([key]) => key === input.status)) throw new SupportRequestError('Invalid ticket status', 400);
      path = '/api/tickets-update'; body = { ticket_id: input.ticketId, status: input.status };
    }
    inFlight = true;
    try {
      const response = await send(path, { method: 'POST', body: JSON.stringify(body) });
      const payload: unknown = await response.json().catch(() => null);
      const data = record(payload);
      if (!response.ok || data.success !== true) {
        const uncertain = response.status >= 500 || response.ok;
        throw new SupportRequestError(typeof data.message === 'string' ? data.message : typeof data.error === 'string' ? data.error : 'Could not confirm that the ticket was saved.', response.status, uncertain);
      }
      return data;
    } catch (error) {
      if (error instanceof SupportRequestError) throw error;
      throw new SupportRequestError('Could not confirm that the ticket was saved.', 0, true);
    } finally { inFlight = false; }
  };
}

function SupportEditor({ edit, identity, t, onCancel, onSaved, onRefresh, onSignIn }: {
  edit: SupportEdit; identity: MobileIdentity; t: Translate; onCancel: () => void;
  onSaved: (message: string) => void; onRefresh: () => void; onSignIn: () => void;
}) {
  const [customerQuery, setCustomerQuery] = useState('');
  const [customers, setCustomers] = useState<Row[]>([]);
  const [customer, setCustomer] = useState<Row | null>(null);
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('medium');
  const [status, setStatus] = useState(edit.kind === 'status' ? String(edit.ticket.status || '') : 'open');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const submit = useRef(createSupportSubmitter());
  const saveInFlight = useRef(false);
  const searchController = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; searchController.current?.abort(); }; }, []);
  const searchCustomers = async () => {
    if (!customerQuery.trim() || busy) return;
    searchController.current?.abort();
    const controller = new AbortController(); searchController.current = controller;
    setSearching(true); setError(''); setSearched(false); setCustomers([]);
    try {
      const query = new URLSearchParams({ q: customerQuery.trim(), page: '1', limit: '20' });
      const response = await apiRequest(`/api/customers?${query}`, { signal: controller.signal });
      const data = record(await response.json().catch(() => null));
      if (controller.signal.aborted || !alive.current) return;
      if (!response.ok || data.success !== true) { setExpired(response.status === 401); throw new Error(value(data.message || data.error || 'Unable to search customers.')); }
      setCustomers(list(data.data)); setSearched(true);
    } catch (cause) {
      if (!controller.signal.aborted && alive.current) setError(cause instanceof Error ? cause.message : 'Unable to search customers.');
    } finally { if (!controller.signal.aborted && alive.current) setSearching(false); }
  };
  const beginReview = () => {
    setError('');
    if (edit.kind === 'create' && !customer) { setError('Select an existing customer first.'); return; }
    if (edit.kind === 'create' && (!subject.trim() || !description.trim())) { setError('Enter a subject and description.'); return; }
    if (edit.kind === 'status' && status === edit.ticket.status) { setError('Choose a different status.'); return; }
    setReview(true);
  };
  const save = async () => {
    if (saveInFlight.current || busy || uncertain || expired || !review) return;
    saveInFlight.current = true;
    setBusy(true); setError('');
    try {
      await submit.current(identity, edit.kind === 'create'
        ? { kind: 'create', customerId: Number(customer?.id), subject, description, priority }
        : { kind: 'status', ticketId: Number(edit.ticket.id), status });
      if (alive.current) onSaved(edit.kind === 'create' ? 'Ticket created' : 'Ticket updated');
    } catch (cause) {
      if (!alive.current) return;
      setError(cause instanceof Error ? cause.message : 'Could not save ticket.');
      if (cause instanceof SupportRequestError) { setExpired(cause.status === 401); setUncertain(cause.uncertain); }
    } finally { saveInFlight.current = false; if (alive.current) setBusy(false); }
  };
  const close = () => { if (!saveInFlight.current) onCancel(); };
  return <Modal visible animationType="slide" onRequestClose={close}>
    <SafeAreaView style={styles.safe}><KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.header}><View style={styles.headerTitle}><Text style={styles.kicker}>JUPITERBD SUPPORT</Text><Text style={styles.title}>{t(edit.kind === 'create' ? 'Create support ticket' : 'Update ticket status')}</Text></View><Pressable accessibilityRole="button" disabled={busy} onPress={close} style={[styles.outline, busy && styles.disabled]}><Text style={styles.link}>{t('Cancel')}</Text></Pressable></View>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        {review ? <View style={styles.card}><Text style={styles.cardTitle}>{t('Review before saving')}</Text>
          {edit.kind === 'create' ? <><Detail label="Customer" content={`${value(customer?.name)} · ${value(customer?.client_code || customer?.id)}`} t={t}/><Detail label="Phone" content={customer?.phone} t={t}/><Detail label="Subject" content={subject.trim()} t={t}/><Text style={styles.description}>{description.trim()}</Text><Detail label="Priority" content={t(ticketPriorities.find(([key]) => key === priority)?.[1] || priority)} t={t}/></> : <><Text style={styles.cardTitle}>{value(edit.ticket.ticket_number)}</Text><Text style={styles.description}>{value(edit.ticket.subject)}</Text><Detail label="Current status" content={value(edit.ticket.status)} t={t}/><Detail label="New status" content={t(ticketStatuses.find(([key]) => key === status)?.[1] || status)} t={t}/></>}
        </View> : edit.kind === 'create' ? <>
          <View style={styles.card}><Text style={styles.cardTitle}>{t('Select customer')}</Text>{customer ? <><Detail label="Customer" content={`${value(customer.name)} · ${value(customer.client_code || customer.id)}`} t={t}/><Detail label="Phone" content={customer.phone} t={t}/><Pressable onPress={() => setCustomer(null)} style={styles.outline}><Text style={styles.link}>{t('Change customer')}</Text></Pressable></> : <><View style={styles.searchRow}><TextInput value={customerQuery} onChangeText={setCustomerQuery} maxLength={100} placeholder={t('Search customer name, code or phone')} accessibilityLabel={t('Search customer name, code or phone')} placeholderTextColor="#718096" style={styles.input} onSubmitEditing={() => void searchCustomers()}/><Pressable disabled={searching || expired} onPress={() => void searchCustomers()} style={[styles.button, (searching || expired) && styles.disabled]}><Text style={styles.buttonText}>{t('Search')}</Text></Pressable></View>{searching && <ActivityIndicator color="#0864c1"/>}{customers.map(row => <Pressable key={value(row.id)} accessibilityRole="button" onPress={() => setCustomer(row)} style={styles.customerChoice}><Text style={styles.cardTitle}>{value(row.name)}</Text><Text style={styles.muted}>{value(row.client_code || row.id)} · {value(row.phone)}</Text></Pressable>)}{searched && customers.length === 0 && <Text style={styles.muted}>{t('No records found')}</Text>}</>}</View>
          <View style={styles.card}><Text style={styles.detailLabel}>{t('Subject')}</Text><TextInput accessibilityLabel={t('Subject')} value={subject} onChangeText={setSubject} maxLength={200} style={styles.formInput}/><Text style={styles.detailLabel}>{t('Description')}</Text><TextInput accessibilityLabel={t('Description')} value={description} onChangeText={setDescription} maxLength={5000} multiline style={[styles.formInput, styles.textArea]}/><Text style={styles.detailLabel}>{t('Priority')}</Text><View style={styles.choiceRow}>{ticketPriorities.map(([key, label]) => <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: priority === key }} onPress={() => setPriority(key)} style={[styles.tab, priority === key && styles.tabSelected]}><Text style={[styles.tabText, priority === key && styles.tabTextSelected]}>{t(label)}</Text></Pressable>)}</View></View>
        </> : <View style={styles.card}><Text style={styles.cardTitle}>{value(edit.ticket.ticket_number)}</Text><Text style={styles.description}>{value(edit.ticket.subject)}</Text><Detail label="Current status" content={edit.ticket.status} t={t}/><Text style={styles.detailLabel}>{t('New status')}</Text><View style={styles.choiceRow}>{ticketStatuses.map(([key, label]) => <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: status === key }} onPress={() => setStatus(key)} style={[styles.tab, status === key && styles.tabSelected]}><Text style={[styles.tabText, status === key && styles.tabTextSelected]}>{t(label)}</Text></Pressable>)}</View></View>}
        {!!error && <Text accessibilityRole="alert" style={styles.error}>{t(error)}</Text>}
        {expired ? <Pressable onPress={onSignIn} style={styles.button}><Text style={styles.buttonText}>{t('Sign in again')}</Text></Pressable> : uncertain ? <View style={styles.notice}><Text style={styles.muted}>{t('Check the ticket queue before submitting again.')}</Text><Pressable onPress={onRefresh} style={styles.button}><Text style={styles.buttonText}>{t('Close and refresh')}</Text></Pressable></View> : review ? <><Pressable accessibilityRole="button" disabled={busy} onPress={() => void save()} style={[styles.button, busy && styles.disabled]}><Text style={styles.buttonText}>{t(busy ? 'Saving…' : edit.kind === 'create' ? 'Create ticket' : 'Save status')}</Text></Pressable><Pressable disabled={busy} onPress={() => setReview(false)} style={[styles.outline, busy && styles.disabled]}><Text style={styles.link}>{t('Back to edit')}</Text></Pressable></> : <Pressable accessibilityRole="button" disabled={searching} onPress={beginReview} style={styles.button}><Text style={styles.buttonText}>{t(edit.kind === 'create' ? 'Review ticket' : 'Review change')}</Text></Pressable>}
      </ScrollView>
    </KeyboardAvoidingView></SafeAreaView>
  </Modal>;
}

function Detail({ label, content, t }: { label: string; content: unknown; t: Translate }) {
  return <View style={styles.detail}><Text style={styles.detailLabel}>{t(label)}</Text><Text selectable style={styles.detailValue}>{value(content)}</Text></View>;
}
function Status({ status, t }: { status: unknown; t: Translate }) {
  const text = value(status);
  const good = ['active', 'online', 'paid', 'completed', 'resolved'].includes(text.toLowerCase());
  const bad = ['offline', 'blocked', 'overdue', 'urgent', 'critical', 'failed'].includes(text.toLowerCase());
  return <Text style={[styles.status, good && styles.statusGood, bad && styles.statusBad]}>{text === '—' ? t('Unknown') : text}</Text>;
}
function DataCard({ module, tab, item, t, onChangeStatus }: { module: string; tab: string; item: Row; t: Translate; onChangeStatus?: (ticket: Row) => void }) {
  let title: unknown;
  let subtitle: unknown;
  let status: unknown;
  let fields: [string, unknown][] = [];
  if (module === 'customers') {
    title = item.name; subtitle = item.client_code; status = item.status;
    fields = [['Phone', item.phone], ['Package', item.package_name], ['Monthly bill', money(item.monthly_bill)],
      ['Due', money(item.due)], ['Expires', item.expire_date], ['Zone', item.zone_name], ['Address', item.present_address || item.address],
      ['Connection', item.connection_status], ['Last checked', item.last_checked_at]];
  } else if (module === 'billing') {
    title = item.invoice_number || item.customer_name; subtitle = item.customer_name; status = tab === 'payments' ? item.payment_status : item.status;
    fields = tab === 'payments'
      ? [['Amount', money(item.amount)], ['Method', item.payment_method], ['Date', item.payment_date], ['Received by', item.received_by_name], ['Reference', item.reference || item.transaction_id]]
      : [['Amount', money(item.amount)], ['Issued', item.issue_date], ['Due', item.due_date], ['Package', item.package_name], ['Phone', item.customer_phone]];
  } else if (module === 'support') {
    title = item.subject; subtitle = item.ticket_number; status = item.status;
    fields = [['Customer', item.customer_name], ['Phone', item.customer_phone], ['Priority', item.priority], ['Assigned to', item.assigned_name || t('Unassigned')], ['Zone', item.zone_name], ['Created', item.created_at]];
  } else if (module === 'network' || module === 'olt') {
    if (tab === 'onus') {
      title = item.resolved_client_name || item.client_name || item.serial_number || item.onu_key;
      subtitle = item.serial_number; status = item.status;
      fields = [['OLT', item.olt_name], ['PON', item.pon_port_key], ['Username', item.resolved_user_name || item.user_name],
        ['RX power', item.rx_power_dbm == null ? null : `${item.rx_power_dbm} dBm`], ['TX power', item.tx_power_dbm == null ? null : `${item.tx_power_dbm} dBm`],
        ['Distance', item.distance_m == null ? null : `${item.distance_m} m`], ['Last seen', item.last_seen_at]];
    } else if (tab === 'alerts') {
      title = item.device_name; subtitle = item.severity; status = item.resolved_at ? 'resolved' : item.severity;
      fields = [['Detected', item.detected_at], ['Resolved', item.resolved_at]];
    } else {
      title = item.name; subtitle = item.vendor || item.brand; status = item.status;
      fields = [['Model', item.model], ['IP address', item.management_host || item.ip_address], ['Branch', item.branch_id], ['POP', item.pop_id], ['Updated', item.updated_at]];
    }
  } else if (module === 'branches') {
    title = item.name; subtitle = tab === 'pops' ? item.pop_code : item.branch_code; status = item.status;
    fields = tab === 'pops' ? [['Branch', item.branch_name]] : [['POPs', item.pop_count], ['Address', item.address], ['Contact', item.contact_person], ['Phone', item.phone]];
  } else if (module === 'accounting') {
    title = item.customer_name || item.pppoe_username || item.router_name; subtitle = item.customer_code || item.router_name; status = item.status;
    const common: [string, unknown][] = [['Router', item.router_name], ['Username', item.pppoe_username]];
    fields = tab === 'sessions' ? [...common, ['Started', item.started_at], ['Ended', item.ended_at], ['IP address', item.remote_ip], ['Download', bytes(item.download_bytes)], ['Upload', bytes(item.upload_bytes)]]
      : tab === 'usage' ? [...common, ['Period', item.period], ['Download', bytes(item.download_bytes)], ['Upload', bytes(item.upload_bytes)], ['Samples', item.sample_count]]
      : tab === 'dns' ? [...common, ['Domain', item.queried_domain], ['IP address', item.client_ip], ['Date', item.queried_at]]
      : [...common, ['Source', item.source_ip || item.private_ip], ['Destination', item.destination_ip || item.public_ip], ['Protocol', item.protocol], ['Date', item.first_seen_at || item.mapping_started_at]];
  } else if (module === 'paymentSettings') {
    title = item.account_name || item.gateway || item.provider; subtitle = item.provider; status = item.status;
    fields = tab === 'merchants' ? [['Environment', item.environment], ['Branch', item.branch_name || item.branch_id], ['POP', item.pop_name || item.pop_id]]
      : tab === 'scopes' ? [['Portal', item.portal], ['Branch', item.branch_name || item.branch_id], ['POP', item.pop_name || item.pop_id], ['Visibility', Number(item.enabled) === 1 ? t('Enabled') : t('Disabled')]]
      : [['Mode', item.settlement_mode], ['Updated', item.updated_at]];
  } else {
    // Reports use the server's selected report columns, never arbitrary API objects.
    title = item.Customer || item.Name || item.Invoice || item.Ticket || item.Package || item["Client's Username"] || item.Action;
    subtitle = item['Customer ID'] || item.Sl;
    fields = Object.entries(item);
  }
  return <View style={styles.card}>
    <View style={styles.cardHeader}><View style={styles.cardHeading}><Text selectable style={styles.cardTitle}>{value(title)}</Text>{subtitle != null && subtitle !== '' && <Text selectable style={styles.muted}>{value(subtitle)}</Text>}</View>{status != null && <Status status={status} t={t}/>}</View>
    {module === 'support' && !!item.description && <Text selectable style={styles.description}>{value(item.description)}</Text>}
    {(module === 'network' || module === 'olt') && tab === 'alerts' && <Text selectable style={styles.description}>{value(item.message)}</Text>}
    {fields.map(([label, content]) => <Detail key={label} label={label} content={content} t={t}/>)}
    {module === 'support' && onChangeStatus && <Pressable accessibilityRole="button" onPress={() => onChangeStatus(item)} style={styles.outline}><Text style={styles.link}>{t('Change status')}</Text></Pressable>}
  </View>;
}


/** Enrollment-only UI. A real, audited Android SMS/notification receiver
 * must be supplied and signed/device-tested before any capture is enabled.
 * This Web/Expo build requests no SMS/notification access. */
function MfsDeviceEnrollment({identity}:{identity:MobileIdentity}){
  const [providers,setProviders]=useState<string[]>([]);
  const [selected,setSelected]=useState<string[]>([]);
  const [name,setName]=useState('');
  const [registered,setRegistered]=useState(false);
  const [consent,setConsent]=useState(false);
  const [notice,setNotice]=useState('Listener OFF');
  const [available,setAvailable]=useState(false);
  const [enabled,setEnabled]=useState(false);
  const [receivers,setReceivers]=useState<MfsReceiver[]>([]);
  const [receiverId,setReceiverId]=useState<number|null>(null);
  const [secret,setSecret]=useState('');
  const [notificationPackage,setNotificationPackage]=useState('');
  const [smsCapture,setSmsCapture]=useState(true);
  const [captureConsent,setCaptureConsent]=useState(false);
  const [busy,setBusy]=useState(false);
  const inFlight=useRef(false),generation=useRef(0);
  const refresh=useCallback(async()=>{
    const seq=++generation.current;
    if(!canEnrollMfsDevice(identity))return;
    try{
      const nativeAvailable=await mfsNativeAvailable();
      if(seq!==generation.current)return;
      setAvailable(nativeAvailable);
      const response=await apiRequest('/api/mfs-listener-management?purpose=enrollment');
      const result=await response.json();
      if(seq!==generation.current)return;
      if(!response.ok||!result.success)throw Error(result.error||'Enrollment unavailable');
      setProviders(Array.isArray(result.providers)?result.providers.filter((p:unknown):p is string=>typeof p==='string'):[]);
      const existing=await readMfsEnrollment(identity);
      if(seq!==generation.current)return;
      setRegistered(Boolean(existing));
      if(existing){
        const status=await apiRequest('/api/mfs-listener-management',{method:'POST',body:JSON.stringify({intent:'device_status',device_uuid:existing.deviceUuid,device_token:existing.deviceToken})});
        const v=await status.json();
        if(seq!==generation.current)return;
        const approved=status.ok&&v.success===true&&v.active===true&&!v.revoked&&v.mode==='review-only';
        const allowed: MfsReceiver[]=approved&&Array.isArray(v.receivers)?v.receivers.filter((r: unknown):r is MfsReceiver=>{
          if(!r||typeof r!=='object')return false;
          const x=r as Partial<MfsReceiver>;
          return Number.isSafeInteger(x.id)&&Number(x.id)>0&&typeof x.provider==='string'
            &&Array.isArray(x.allowed_senders)&&x.allowed_senders.length>0&&x.allowed_senders.every(a=>typeof a==='string');
        }):[];
        const active=approved&&allowed.length>0&&nativeAvailable&&await mfsNativeEnabled();
        if(seq!==generation.current)return;
        if(!approved||!allowed.length)await stopMfsNative();
        if(seq!==generation.current)return;
        setReceivers(allowed);setEnabled(active);
        setNotice(v.revoked?'Device revoked · capture OFF':!approved?'Awaiting approval or sandbox intake · capture OFF':!allowed.length?'Enable an assigned sandbox receiver in ERP · capture OFF':active?'Receipt capture ON · review-only':'Device approved · capture OFF');
      }
    }catch{if(seq===generation.current){await stopMfsNative().catch(()=>{});if(seq===generation.current){setReceivers([]);setEnabled(false);setNotice('Enrollment unavailable · capture OFF');}}}
  },[identity]);
  useEffect(()=>{
    let cancelled=false;
    const requestGeneration=generation;
    // Start asynchronous synchronization after effect setup; cancel stale results.
    void Promise.resolve().then(()=>{
      if(!cancelled)return refresh();
    });
    return ()=>{
      cancelled=true;
      requestGeneration.current++;
    };
  },[refresh]);
  const enroll=async()=>{
    if(inFlight.current||!canEnrollMfsDevice(identity)||registered||!consent||!name.trim()||!selected.length)return;
    inFlight.current=true;setBusy(true);
    try{
      const response=await apiRequest('/api/mfs-listener-management',{method:'POST',body:JSON.stringify({intent:'enroll',device_name:name.trim(),providers:selected,consent:true})});
      const result=await response.json();
      if(!response.ok||!result.success)throw Error('Enrollment denied');
      await saveMfsEnrollment(identity,result.deviceUuid,result.deviceToken);
      setConsent(false);setRegistered(true);setNotice('Pending approval in ERP · capture OFF');
    }catch{setNotice('Enrollment not confirmed. Review ERP devices before retrying.');}
    finally{setBusy(false);inFlight.current=false;}
  };
  const revoke=async()=>{
    if(inFlight.current||!canEnrollMfsDevice(identity))return;
    inFlight.current=true;setBusy(true);
    try{
      await stopMfsNative();setEnabled(false);
      const existing=await readMfsEnrollment(identity);
      if(existing){const response=await apiRequest('/api/mfs-listener-management',{method:'POST',body:JSON.stringify({intent:'revoke',device_uuid:existing.deviceUuid})});if(!response.ok)throw Error('Revoke not confirmed');}
      await clearMfsEnrollment();setRegistered(false);setNotice('Device revoked · capture OFF');
    }catch{setNotice('Revoke not confirmed. Revoke this device in ERP. Capture remains OFF.');}
    finally{setBusy(false);inFlight.current=false;}
  };
  const startCapture=async()=>{
    if(inFlight.current||!available||!captureConsent||!receiverId||!/^[0-9a-f]{64}$/.test(secret)||(!smsCapture&&!notificationPackage.trim()))return;
    const epoch=mfsNativeGeneration(),seq=generation.current;
    const isCurrent=()=>seq===generation.current&&epoch===mfsNativeGeneration();
    inFlight.current=true;setBusy(true);
    try{
      const existing=await readMfsEnrollment(identity);
      if(!isCurrent())return;
      if(!existing)throw Error('Enrollment unavailable');
      const response=await apiRequest('/api/mfs-listener-management',{method:'POST',body:JSON.stringify({intent:'device_status',device_uuid:existing.deviceUuid,device_token:existing.deviceToken})});
      const data=await response.json();
      if(!isCurrent())return;
      const receiver=receivers.find(r=>r.id===receiverId);
      const fresh=Array.isArray(data.receivers)&&data.receivers.find((r:MfsReceiver)=>r?.id===receiverId&&r?.provider===receiver?.provider&&JSON.stringify(r?.allowed_senders)===JSON.stringify(receiver?.allowed_senders));
      if(!response.ok||data.success!==true||data.active!==true||data.revoked||data.mode!=='review-only'||!receiver||!fresh)throw Error('Device or receiver approval unavailable');
      const pkg=notificationPackage.trim();
      if(!await startMfsNative({origin:existing.origin,device_uuid:existing.deviceUuid,device_token:existing.deviceToken,
        webhook_secret:secret,receiver_id:receiver.id,provider:receiver.provider,allowed_senders:receiver.allowed_senders,consent:true,sms:smsCapture,
        ...(pkg?{notification_source:{package:pkg,sender:receiver.allowed_senders[0]}}:{})},epoch,isCurrent))throw Error('Native permission or source check failed');
      if(!isCurrent())return;
      setSecret('');setCaptureConsent(false);setEnabled(true);setNotice('Receipt capture ON · review-only (up to 12 hours)');
    }catch{if(isCurrent())setNotice('Capture not confirmed. Verify approval and Android permissions; if capture cannot be stopped, revoke this device in ERP.');}
    finally{setBusy(false);inFlight.current=false;}
  };
  const stopCapture=async()=>{
    if(inFlight.current)return;inFlight.current=true;setBusy(true);
    try{await stopMfsNative();setEnabled(false);setNotice('Capture OFF · queued evidence cleared');}
    catch{setNotice('Stop not confirmed. Revoke this device in ERP and remove Android permissions.');}
    finally{setBusy(false);inFlight.current=false;}
  };
  if(!canEnrollMfsDevice(identity))return null;
  return <View style={styles.notice}>
    <Text style={styles.cardTitle}>Personal &amp; Merchant MFS listener</Text>
    <Text style={styles.muted}>Payment receipt capture: {enabled?'ON':'OFF'}</Text>
    <Text style={styles.muted}>Private administrator builds only. Receipt fields are parsed on this phone and sent for review, never as proof of payment. Raw SMS, OTP and PIN are not sent.</Text>
    {!registered&&<><TextInput style={styles.input} value={name} onChangeText={setName} placeholder="Hotline device name" maxLength={100} editable={!busy}/>
    <View style={styles.tabs}>{providers.map(p=><Pressable key={p} accessibilityRole="checkbox" accessibilityState={{checked:selected.includes(p)}} disabled={busy} style={[styles.tab,selected.includes(p)&&styles.tabSelected]} onPress={()=>setSelected(old=>old.includes(p)?old.filter(x=>x!==p):[...old,p])}><Text style={[styles.tabText,selected.includes(p)&&styles.tabTextSelected]}>{p.replaceAll('_',' ')}</Text></Pressable>)}</View>
    <Pressable accessibilityRole="checkbox" accessibilityState={{checked:consent}} disabled={busy} onPress={()=>setConsent(v=>!v)}><Text style={styles.muted}>{consent?'☑':'☐'} I explicitly authorize enrollment for this ISP-owned or personally authorized device. No SMS/notification capture is enabled by enrollment.</Text></Pressable>
    <Pressable accessibilityRole="button" disabled={busy||!consent||!name.trim()||!selected.length} onPress={()=>void enroll()} style={styles.button}><Text style={styles.buttonText}>Register this device (OFF)</Text></Pressable></>}
    {registered&&available&&receivers.length>0&&!enabled&&<>
      <View style={styles.tabs}>{receivers.map(r=><Pressable key={r.id} accessibilityRole="radio" accessibilityState={{checked:r.id===receiverId}} disabled={busy} style={[styles.tab,r.id===receiverId&&styles.tabSelected]} onPress={()=>{setReceiverId(r.id);setSecret('');}}><Text style={r.id===receiverId?styles.tabTextSelected:styles.tabText}>{r.provider.replaceAll('_',' ')} · #{r.id}</Text></Pressable>)}</View>
      <TextInput style={styles.input} value={secret} onChangeText={setSecret} placeholder="ERP receiver webhook secret" secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={64} editable={!busy}/>
      <Pressable accessibilityRole="checkbox" accessibilityState={{checked:smsCapture}} disabled={busy} onPress={()=>setSmsCapture(v=>!v)}><Text style={styles.muted}>{smsCapture?'☑':'☐'} Capture allowed payment SMS</Text></Pressable>
      <TextInput style={styles.input} value={notificationPackage} onChangeText={setNotificationPackage} placeholder="Verified provider app package (optional)" autoCapitalize="none" autoCorrect={false} maxLength={180} editable={!busy}/>
      {!!notificationPackage.trim()&&<Pressable accessibilityRole="button" disabled={busy} onPress={()=>void openMfsNotificationAccess()}><Text style={styles.muted}>Open Android notification access settings</Text></Pressable>}
      <Pressable accessibilityRole="checkbox" accessibilityState={{checked:captureConsent}} disabled={busy} onPress={()=>setCaptureConsent(v=>!v)}><Text style={styles.muted}>{captureConsent?'☑':'☐'} I authorize this phone to capture only the selected receiver’s payment receipt fields for ERP review.</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={busy||!captureConsent||!receiverId||secret.length!==64} onPress={()=>void startCapture()} style={styles.button}><Text style={styles.buttonText}>Enable receipt capture on this device</Text></Pressable>
    </>}
    {enabled&&<Pressable accessibilityRole="button" disabled={busy} onPress={()=>void stopCapture()} style={styles.button}><Text style={styles.buttonText}>Turn capture OFF</Text></Pressable>}
    {registered&&<Pressable accessibilityRole="button" disabled={busy} onPress={()=>void revoke()} style={styles.button}><Text style={styles.buttonText}>Revoke this device</Text></Pressable>}
    <Pressable accessibilityRole="button" disabled={busy} onPress={()=>void refresh()}><Text style={styles.muted}>Refresh approval status</Text></Pressable>
    <Text style={styles.muted}>{notice}</Text>
  </View>;
}

export default function OperationsScreen() {
  const params = useLocalSearchParams<{ module?: string; language?: string }>();
  const { identity, loading } = useAuth();
  const module = findStaffModule(params.module);
  const language = params.language === 'bn' ? 'bn' : 'en';
  const t: Translate = label => language === 'bn' ? bn[label] || label : label;
  if (loading) return <SafeAreaView style={styles.center}><ActivityIndicator color="#0864c1"/></SafeAreaView>;
  if (!module || !canOpenStaffModule(identity, module) || module.key === 'hrm') {
    return <SafeAreaView style={styles.center}><Text style={styles.title}>{t('Module unavailable')}</Text><Text style={styles.muted}>{t('Your account cannot open this module.')}</Text><Pressable onPress={() => router.replace('/')} style={styles.button}><Text style={styles.buttonText}>{t('Back')}</Text></Pressable></SafeAreaView>;
  }
  return <StaffRecords key={`${module.key}:${identity?.staffId}`} identity={identity!} module={module} language={language}/>;
}

function StaffRecords({ identity, module, language }: { identity: MobileIdentity; module: StaffModule; language: string }) {
  const { logout } = useAuth();
  const t: Translate = label => language === 'bn' ? bn[label] || label : label;
  const allowedReports = reportTabs.filter(([key, , permission]) =>
    (key !== 'security' || isStaffAdministrator(identity)) && (isStaffAdministrator(identity) || hasStaffPermission(identity, permission)));
  const firstTab = module.key === 'billing' ? (hasStaffPermission(identity, 'billing.view') ? 'invoices' : 'payments')
    : module.key === 'network' ? 'devices' : module.key === 'olt' ? 'onus' : module.key === 'branches' ? 'branches'
    : module.key === 'accounting' ? 'sessions' : module.key === 'reports' ? allowedReports[0]?.[0] || 'customers' : 'modes';
  const [tab, setTab] = useState<string>(firstTab);
  const [requestState, setRequestState] = useState<{ path: string; refresh: number; data: Payload | null; error: string; expired: boolean } | null>(null);
  const [filterError, setFilterError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [month, setMonth] = useState('');
  const [fromDraft, setFromDraft] = useState('');
  const [toDraft, setToDraft] = useState('');
  const [dates, setDates] = useState({ from: '', to: '' });
  const [visibleCount, setVisibleCount] = useState(25);
  const [supportEdit, setSupportEdit] = useState<SupportEdit | null>(null);
  const [supportNotice, setSupportNotice] = useState('');
  const canManageSupport = module.key === 'support' && isStaffAdministrator(identity);
  const path = staffDataPath(module.key, { page, query, tab, month, ...dates });
  // A response only belongs to the exact request that produced it. Switching
  // filters/pages hides the old response immediately, before effects run.
  const current = requestState?.path === path && requestState.refresh === refresh ? requestState : null;
  const data = current?.data || null;
  const loading = current === null;
  const error = filterError || current?.error || '';
  const expired = current?.expired === true;
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      let sessionExpired = false;
      try {
        const response = await apiRequest(path, { signal: controller.signal });
        const body: unknown = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        const result = record(body);
        if (!response.ok || result.success === false || !body || typeof body !== 'object' || Array.isArray(body)) {
          sessionExpired = response.status === 401;
          throw new Error(typeof result.error === 'string' ? result.error : typeof result.message === 'string' ? result.message : 'Unable to load ERP records. Please retry.');
        }
        setRequestState({ path, refresh, data: result, error: '', expired: false });
      } catch (cause) {
        if (!controller.signal.aborted) setRequestState({ path, refresh, data: null, error: cause instanceof Error ? cause.message : 'Unable to load ERP records.', expired: sessionExpired });
      }
    })();
    return () => controller.abort();
  }, [path, refresh]);

  const tabs: readonly (readonly [string, string])[] = module.key === 'billing'
    ? ([['invoices', 'Invoices', 'billing.view'], ['payments', 'Collections', 'payments.view']] as const).filter(([, , permission]) => hasStaffPermission(identity, permission)).map(([key, label]) => [key, label] as const)
    : module.key === 'network' ? [['devices', 'Devices'], ['onus', 'ONUs'], ['alerts', 'Alerts']]
    : module.key === 'olt' ? [['devices', 'Devices'], ['onus', 'ONUs']]
    : module.key === 'branches' ? [['branches', 'Branches'], ['pops', 'POPs']]
    : module.key === 'accounting' ? [['sessions', 'Sessions'], ['usage', 'Usage'], ['flows', 'Flows'], ['nat', 'NAT'], ['dns', 'DNS']]
    : module.key === 'reports' ? allowedReports.map(([key, label]) => [key, label] as const)
    : module.key === 'paymentSettings' ? [['modes', 'Settlement modes'], ['merchants', 'Merchant accounts'], ['scopes', 'Visibility']] : [];
  const records = useMemo(() => {
    if (!data) return [];
    const key = module.key === 'billing' && tab === 'payments' ? 'payments'
      : ['network', 'olt', 'branches', 'paymentSettings'].includes(module.key) ? tab
      : module.key === 'reports' || module.key === 'btrc' ? 'rows' : 'data';
    let items = list(data[key]);
    if (module.key === 'olt' && tab === 'devices') items = items.filter(item => /olt/i.test(String(item.device_type || item.type || '')));
    if (query && (['support', 'network', 'olt', 'branches', 'paymentSettings'].includes(module.key) || module.key === 'billing' && tab === 'invoices')) {
      const term = query.toLowerCase();
      items = items.filter(item => Object.values(item).some(v => typeof v === 'string' && v.toLowerCase().includes(term)));
    }
    if (module.key === 'paymentSettings') {
      const branches = list(data.branches); const pops = list(data.pops);
      items = items.map(item => ({ ...item, branch_name: branches.find(row => row.id === item.branch_id)?.name, pop_name: pops.find(row => row.id === item.pop_id)?.name }));
    }
    return items;
  }, [data, module.key, tab, query]);
  const paginated = module.key === 'customers' || module.key === 'accounting' || module.key === 'btrc' || module.key === 'billing' && tab === 'payments';
  const pagination = record(data?.pagination);
  const currentPage = Number(pagination.page || data?.page || page);
  const knownPages = Number(pagination.totalPages || data?.pages || 0);
  const hasNext = module.key === 'accounting' ? records.length >= 25 : knownPages > currentPage;
  const showDates = module.key === 'reports' || module.key === 'accounting';
  const chooseTab = (key: string) => { setTab(key); setPage(1); setQuery(''); setDraft(''); setVisibleCount(25); setFilterError(''); };
  const apply = () => {
    if (showDates && [fromDraft, toDraft].some(date => date && !/^\d{4}-\d{2}-\d{2}$/.test(date))) { setFilterError('Use YYYY-MM-DD for date filters.'); return; }
    setFilterError(''); setVisibleCount(25); setQuery(draft.trim()); setDates({ from: fromDraft, to: toDraft }); setPage(1); setRefresh(n => n + 1);
  };
  const sourceLabel = module.key === 'billing' && tab === 'invoices' ? 'Invoice records (latest 500)'
    : module.key === 'support' ? 'Ticket queue (latest 100)' : module.key === 'network' || module.key === 'olt' ? 'Network inventory (bounded recent records)'
    : module.key === 'reports' ? 'Report preview (up to 2,000 records)' : 'Recent records';
  const header = <View style={styles.contentHeader}>
    <Text style={styles.caption}>{t(sourceLabel)}</Text>
    {canManageSupport && <Pressable accessibilityRole="button" onPress={() => { setSupportNotice(''); setSupportEdit({ kind: 'create' }); }} style={styles.button}><Text style={styles.buttonText}>{t('Create support ticket')}</Text></Pressable>}
    {!!supportNotice && <View style={styles.notice}><Text accessibilityRole="alert" style={styles.cardTitle}>{t(supportNotice)}</Text></View>}
    {tabs.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>{tabs.map(([key, label]) => <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === key }} key={key} onPress={() => chooseTab(key)} style={[styles.tab, tab === key && styles.tabSelected]}><Text style={[styles.tabText, tab === key && styles.tabTextSelected]}>{t(label)}</Text></Pressable>)}</ScrollView>}
    {module.key !== 'btrc' && <View style={styles.searchRow}><TextInput value={draft} onChangeText={setDraft} onSubmitEditing={apply} placeholder={t('Search these records')} placeholderTextColor="#718096" accessibilityLabel={t('Search')} style={styles.input} autoCorrect={false}/><Pressable onPress={apply} style={styles.button}><Text style={styles.buttonText}>{t('Search')}</Text></Pressable></View>}
    {showDates && <View style={styles.dates}><TextInput value={fromDraft} onChangeText={setFromDraft} placeholder={t('From (YYYY-MM-DD)')} placeholderTextColor="#718096" accessibilityLabel={t('From (YYYY-MM-DD)')} style={styles.input} maxLength={10}/><TextInput value={toDraft} onChangeText={setToDraft} placeholder={t('To (YYYY-MM-DD)')} placeholderTextColor="#718096" accessibilityLabel={t('To (YYYY-MM-DD)')} style={styles.input} maxLength={10}/><Pressable onPress={apply} style={styles.button}><Text style={styles.buttonText}>{t('Apply')}</Text></Pressable></View>}
    {module.key === 'btrc' && <View style={styles.notice}><Text style={styles.cardTitle}>{t('Saved monthly reports')}</Text><Text style={styles.muted}>{t('Select a month to view its saved report.')}</Text><ScrollView horizontal contentContainerStyle={styles.tabs}>{list(data?.months).map(item => <Pressable accessibilityRole="button" key={value(item.report_month)} onPress={() => { setMonth(String(item.report_month)); setPage(1); }} style={[styles.tab, month === item.report_month && styles.tabSelected]}><Text style={[styles.tabText, month === item.report_month && styles.tabTextSelected]}>{value(item.report_month)} · {value(item.subscriber_count)}</Text></Pressable>)}</ScrollView>{data && !list(data.months).length && <Text style={styles.muted}>{t('No saved monthly reports available.')}</Text>}{month && data && <><Detail label="Subscribers" content={data.total} t={t}/><Detail label="Recorded sessions" content={data.sessionCount} t={t}/><Detail label="Report generated" content={data.generatedAt} t={t}/></>}</View>}
    {module.key === 'paymentSettings' && <><View style={styles.notice}><Text style={styles.cardTitle}>{t('Read-only configuration')}</Text><Text style={styles.muted}>{t('Gateway activation and merchant credentials are managed in ERP settings.')}</Text></View>{canEnrollMfsDevice(identity)&&<MfsDeviceEnrollment key={String(identity.staffId)+':'+identity.role} identity={identity}/>}</>}
    {error !== '' && <View style={styles.errorBox}><Text accessibilityRole="alert" style={styles.error}>{error}</Text><Pressable onPress={() => expired ? void logout().then(() => router.replace('/')) : setRefresh(n => n + 1)} style={styles.outline}><Text style={styles.link}>{t(expired ? 'Sign in again' : 'Retry')}</Text></Pressable></View>}
  </View>;
  const footer = <View style={styles.footer}>{paginated && data && (!error) ? <View style={styles.pagination}><Pressable accessibilityRole="button" disabled={currentPage <= 1 || loading} onPress={() => setPage(Math.max(1, currentPage - 1))} style={[styles.outline, currentPage <= 1 && styles.disabled]}><Text style={styles.link}>{t('Previous')}</Text></Pressable><Text style={styles.muted}>{t('Page')} {currentPage}{knownPages > 0 ? ` / ${knownPages}` : ''}</Text><Pressable accessibilityRole="button" disabled={!hasNext || loading} onPress={() => setPage(currentPage + 1)} style={[styles.outline, !hasNext && styles.disabled]}><Text style={styles.link}>{t('Next')}</Text></Pressable></View> : !paginated && visibleCount < records.length ? <Pressable onPress={() => setVisibleCount(n => n + 25)} style={styles.outline}><Text style={styles.link}>{t('Show more')} ({Math.min(visibleCount, records.length)} / {records.length})</Text></Pressable> : null}<Text style={styles.caption}>{t('These screens show existing ERP records.')}</Text></View>;
  return <SafeAreaView style={styles.safe}>
    <View style={styles.header}><Pressable accessibilityRole="button" onPress={() => router.replace('/')} style={styles.back}><Text style={styles.backText}>‹ {t('Back')}</Text></Pressable><View style={styles.headerTitle}><Text style={styles.kicker}>JUPITERBD ERP</Text><Text style={styles.title}>{t(module.label)}</Text></View><Pressable accessibilityRole="button" accessibilityLabel={t('Refresh')} onPress={() => setRefresh(n => n + 1)} style={styles.refresh}><Text style={styles.refreshText}>↻</Text></Pressable></View>
    <FlatList data={paginated ? records : records.slice(0, visibleCount)} keyExtractor={(item, index) => `${module.key}:${tab}:${value(item.id || item['Customer ID'] || item.Sl)}:${index}`} renderItem={({ item }) => <DataCard module={module.key} tab={tab} item={item} t={t} onChangeStatus={canManageSupport ? ticket => { setSupportNotice(''); setSupportEdit({ kind: 'status', ticket }); } : undefined}/>} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page} ListHeaderComponent={header} ListFooterComponent={footer} ListEmptyComponent={loading ? <View style={styles.empty}><ActivityIndicator color="#0864c1"/><Text style={styles.muted}>{t('Loading records…')}</Text></View> : error ? null : <View style={styles.empty}><Text style={styles.cardTitle}>{t('No records found')}</Text><Text style={styles.muted}>{t('No verified records were returned for these filters.')}</Text></View>} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => setRefresh(n => n + 1)} tintColor="#0864c1"/>}/>
    {canManageSupport && supportEdit && <SupportEditor edit={supportEdit} identity={identity} t={t} onCancel={() => setSupportEdit(null)} onSaved={message => { setSupportEdit(null); setSupportNotice(message); setRefresh(n => n + 1); }} onRefresh={() => { setSupportEdit(null); setSupportNotice(''); setRefresh(n => n + 1); }} onSignIn={() => { setSupportEdit(null); void logout().finally(() => router.replace('/')); }}/>}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe:{flex:1,backgroundColor:'#f2f6fc'},center:{flex:1,alignItems:'center',justifyContent:'center',padding:24,gap:16,backgroundColor:'#f2f6fc'},
  header:{padding:16,flexDirection:'row',alignItems:'center',gap:12,backgroundColor:'#fff',borderBottomWidth:1,borderBottomColor:'#dce6f2'},headerTitle:{flex:1},
  title:{fontSize:19,fontWeight:'800',color:'#123b64'},kicker:{fontSize:9,fontWeight:'800',letterSpacing:1.5,color:'#176ab5'},back:{paddingVertical:10},backText:{fontWeight:'700',fontSize:14,color:'#0759a8'},
  refresh:{borderRadius:10,backgroundColor:'#e7f1fd',width:40,height:40,alignItems:'center',justifyContent:'center'},refreshText:{fontSize:27,color:'#0759a8'},
  page:{padding:16,paddingBottom:32,maxWidth:780,width:'100%',alignSelf:'center',gap:12},contentHeader:{gap:12},
  caption:{fontSize:11,color:'#6c8098'},muted:{fontSize:12,color:'#657b91',lineHeight:18},tabs:{gap:8,paddingVertical:2},
  tab:{borderRadius:20,paddingHorizontal:14,paddingVertical:10,backgroundColor:'#e5edf8'},tabSelected:{backgroundColor:'#0d60b4'},tabText:{fontSize:12,fontWeight:'700',color:'#245781'},tabTextSelected:{color:'#fff'},
  searchRow:{flexDirection:'row',gap:8},input:{flex:1,minWidth:100,borderWidth:1,borderColor:'#c9d8eb',borderRadius:10,paddingHorizontal:12,paddingVertical:11,color:'#183a5d',backgroundColor:'#fff',fontSize:13},
  formInput:{minHeight:46,borderWidth:1,borderColor:'#c9d8eb',borderRadius:10,padding:12,color:'#183a5d',backgroundColor:'#fff',fontSize:14},textArea:{minHeight:125,textAlignVertical:'top'},choiceRow:{flexDirection:'row',flexWrap:'wrap',gap:8},customerChoice:{padding:12,gap:4,borderRadius:10,borderWidth:1,borderColor:'#dce6f2',backgroundColor:'#f5f9ff'},
  dates:{flexDirection:'row',flexWrap:'wrap',gap:8},button:{backgroundColor:'#0d60b4',borderRadius:10,padding:12,alignItems:'center',justifyContent:'center'},buttonText:{color:'#fff',fontWeight:'700',fontSize:12},
  card:{backgroundColor:'#fff',borderRadius:16,padding:16,borderWidth:1,borderColor:'#dfe8f3',gap:8},cardHeader:{flexDirection:'row',alignItems:'flex-start',justifyContent:'space-between',gap:10,marginBottom:4},cardHeading:{flex:1,gap:4},cardTitle:{fontSize:15,fontWeight:'800',color:'#153c64'},
  detail:{flexDirection:'row',alignItems:'flex-start',gap:14,justifyContent:'space-between',paddingVertical:3},detailLabel:{fontSize:12,color:'#738399',flex:1},detailValue:{fontSize:12,color:'#1d3f61',fontWeight:'500',flex:1.6,textAlign:'right'},
  description:{fontSize:13,lineHeight:20,color:'#42627f',marginBottom:6},status:{fontSize:10,fontWeight:'700',color:'#6c6c7c',backgroundColor:'#eef0f5',paddingHorizontal:9,paddingVertical:5,borderRadius:10,overflow:'hidden'},statusGood:{backgroundColor:'#e1f5ea',color:'#1f774c'},statusBad:{backgroundColor:'#fde9e8',color:'#a73532'},
  notice:{padding:14,gap:8,backgroundColor:'#e9f2fc',borderRadius:12},errorBox:{padding:14,gap:10,borderRadius:12,backgroundColor:'#fff0ef'},error:{color:'#a82927',fontSize:13,lineHeight:19},outline:{padding:11,borderWidth:1,borderColor:'#c6d8eb',borderRadius:10,alignItems:'center'},link:{color:'#0c5ba6',fontWeight:'700',fontSize:12},
  empty:{paddingVertical:40,alignItems:'center',gap:14},footer:{gap:20,marginTop:12},pagination:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:12},disabled:{opacity:.35},
});
