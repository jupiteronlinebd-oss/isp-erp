import { useLocalSearchParams, router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/auth/auth-context';
import { apiRequest, type MobileIdentity } from '@/lib/api';
import { canOpenStaffModule, findStaffModule, hasStaffPermission, isStaffAdministrator, staffDataPath, type StaffModule } from '@/lib/staff-modules';
import { MobileShell } from '@/components/mobile-shell';
import { AppIcon } from '@/components/app-icon';
import { useMobileLanguage } from '@/lib/mobile-language';
import { useDisplayLabel } from '@/components/app-display-copy-provider';
import { CustomerRouterManagementLink } from '@/components/customer-router-management-link';
import { ReceiveBill } from '@/components/receive-bill';
import { receiveBillTarget, receiveStatus } from '@/lib/receive-bill';

type Row = Record<string, unknown>;
type Payload = Record<string, unknown>;
type Translate = (label: string) => string;
const bn: Record<string, string> = {
  'Remote IP':'রিমোট আইপি', 'Router link unavailable':'রাউটারের লিংক পাওয়া যায়নি', 'No configured router link for this live session.':'এই লাইভ সেশনের জন্য রাউটারের লিংক সেট করা নেই।', 'Could not open the router login. Check your network access.':'রাউটারের লগইন খোলা যায়নি। নেটওয়ার্ক অ্যাক্সেস দেখুন।', 'Open known router login for':'অনুমোদিত রাউটার লগইন খুলুন', 'Checking router link…':'রাউটারের লিংক যাচাই হচ্ছে…',
  'Receive Bill':'বিল গ্রহণ', 'Done':'সম্পন্ন', 'Close':'বন্ধ',
  'Loading invoice choices…':'বিলের তালিকা লোড হচ্ছে…', 'Invoice choices temporarily unavailable.':'বিলের তালিকা সাময়িকভাবে পাওয়া যাচ্ছে না।',
  'No eligible invoice for this customer.':'এই গ্রাহকের উপযুক্ত বিল পাওয়া যায়নি।', 'Choose invoice':'বিল বেছে নিন',
  'Advance · no outstanding amount on this invoice':'অগ্রিম · এই বিলে বকেয়া নেই', 'Amount still available to receive':'এই বিলে গ্রহণযোগ্য বাকি টাকা',
  'Unique receipt or transaction reference':'অনন্য রসিদ বা লেনদেন রেফারেন্স', 'Submit for approval':'অনুমোদনের জন্য জমা দিন', 'Submitting…':'জমা হচ্ছে…',
  'Receipt submitted for approval. It is not settled.':'রসিদ অনুমোদনের জন্য জমা হয়েছে। হিসাব এখনো চূড়ান্ত নয়।',
  'Receipt not confirmed. Check this reference in Collections before creating another receipt.':'রসিদ নিশ্চিত হয়নি। আরেকটি রসিদ করার আগে আদায় তালিকায় এই রেফারেন্স দেখুন।',
  'Receipt was not accepted. Refresh and review the invoice.':'রসিদ গ্রহণ হয়নি। হালনাগাদ করে বিলটি দেখুন।',
  'Enter a valid amount and a unique receipt or transaction reference.':'সঠিক পরিমাণ ও একটি অনন্য রসিদ বা লেনদেন রেফারেন্স লিখুন।',
  cash:'নগদ', bank_transfer:'ব্যাংক ট্রান্সফার', bkash:'বিকাশ', nagad:'নগদ মোবাইল', rocket:'রকেট', other:'অন্যান্য',
  'Online Client Monitoring':'অনলাইন গ্রাহক পর্যবেক্ষণ', 'Status unavailable':'অবস্থা পাওয়া যায়নি', 'Server':'সার্ভার', 'Connection type':'সংযোগের ধরন', 'Sub-zone':'সাব-জোন', 'Box':'বক্স', 'Clients':'গ্রাহক', 'Billing & collections':'বিলিং ও আদায়', 'Support tickets':'সাপোর্ট টিকিট',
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
  'Filters':'ফিল্টার', 'Clear':'মুছুন', 'Clear filters':'ফিল্টার মুছুন', 'All':'সব', 'Today':'আজ',
  'Active':'সক্রিয়', 'Inactive':'নিষ্ক্রিয়', 'Left':'সংযোগ ছেড়েছেন', 'Blocked':'ব্লক করা',
  'Paid':'পরিশোধিত', 'Unpaid':'অপরিশোধিত', 'Partial':'আংশিক পরিশোধ', 'Overdue':'মেয়াদোত্তীর্ণ',
  'Completed':'সম্পন্ন', 'Failed':'ব্যর্থ', 'Online':'অনলাইন', 'Offline':'অফলাইন',
  'Connected':'সংযুক্ত', 'Client code':'গ্রাহক কোড', 'PPPoE username':'পিপিপিওই ইউজার নেম',
  'Showing':'দেখানো হচ্ছে', 'of':'মোট', 'loaded records':'লোড হওয়া রেকর্ড',
  'Status filter applies to loaded records only.':'অবস্থার ফিল্টার শুধু লোড হওয়া রেকর্ডে প্রযোজ্য।',
  'Search name, client code or phone':'নাম, গ্রাহক কোড বা ফোন খুঁজুন',
  'Search name, phone, invoice or reference':'নাম, ফোন, ইনভয়েস বা রেফারেন্স খুঁজুন',
  'Search loaded records':'লোড হওয়া রেকর্ড খুঁজুন', 'Updated at':'হালনাগাদের সময়',
  'Today’s completed collections':'আজকের সম্পন্ন আদায়', 'Transactions today':'আজকের লেনদেন',
  'Dhaka time':'ঢাকার সময়', 'Discount':'ছাড়', 'Due date':'পরিশোধের শেষ তারিখ',
  'Try another search or clear the filters.':'অন্যভাবে খুঁজুন অথবা ফিল্টার মুছুন।',
  'Use a valid date in YYYY-MM-DD format.':'YYYY-MM-DD বিন্যাসে সঠিক তারিখ লিখুন।',
  'The start date must be on or before the end date.':'শুরুর তারিখ শেষ তারিখের পরে হতে পারবে না।',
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
      <View style={styles.header}><View style={styles.headerTitle}><Text style={styles.kicker}>JUPITERBD SUPPORT</Text><Text style={[styles.title, styles.headerText]}>{t(edit.kind === 'create' ? 'Create support ticket' : 'Update ticket status')}</Text></View><Pressable accessibilityRole="button" disabled={busy} onPress={close} style={[styles.headerButton, busy && styles.disabled]}><Text style={styles.headerText}>{t('Cancel')}</Text></Pressable></View>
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
  const good = ['active', 'online', 'connected', 'paid', 'completed', 'resolved'].includes(text.toLowerCase());
  const caution = text.toLowerCase() === 'partial';
  const bad = ['due','offline', 'blocked', 'overdue', 'urgent', 'critical', 'failed'].includes(text.toLowerCase());
  const labels: Record<string, string> = { active: 'Active', inactive: 'Inactive', left: 'Left', blocked: 'Blocked', online: 'Online', offline: 'Offline', connected: 'Connected', paid: 'Paid', unpaid: 'Unpaid', partial: 'Partial', overdue: 'Overdue', completed: 'Completed', failed: 'Failed', open: 'Open', in_progress: 'In progress', pending: 'Pending', resolved: 'Resolved', closed: 'Closed' };
  return <Text style={[styles.status, good && styles.statusGood, caution && {backgroundColor:'#fff3cf',color:'#614414'}, bad && styles.statusBad]}>{text === '—' ? t('Unknown') : t(labels[text.toLowerCase()] || text)}</Text>;
}
function monitoringStatus(status: unknown, checked: unknown) {
  if ((status !== 'online' && status !== 'offline') || typeof checked !== 'string') return 'Status unavailable';
  const stamp = checked.replace(' ', 'T');
  const millis = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(stamp) ? stamp : stamp + 'Z');
  return Number.isFinite(millis) && millis <= Date.now() && Date.now()-millis <= 300000 ? status : 'Status unavailable';
}

function DataCard({ module, tab, item, t, onChangeStatus, openRouter = false }: { module: string; tab: string; item: Row; t: Translate; openRouter?: boolean; onChangeStatus?: (ticket: Row) => void }) {
  if (module === 'customers') return <View style={styles.recordCard}>
    <View style={styles.cardBody}>
      <View style={styles.cardHeader}><View style={styles.cardHeading}><Text selectable style={styles.customerName}>{value(item.name)}</Text><Text selectable style={styles.recordCode}>{t('Client code')}: {value(item.client_code)}</Text></View><View style={styles.amountBlock}><Text selectable style={styles.recordAmount}>{money(item.monthly_bill)}</Text><Text style={styles.amountCaption}>{t('Monthly bill')}</Text><Status status={item.status} t={t}/></View></View>
      <Detail label="PPPoE username" content={item.username} t={t}/>
      <Detail label="Package" content={item.package_name} t={t}/>
      <Detail label="Zone" content={item.zone_name} t={t}/>
      <Detail label="Address" content={item.present_address || item.address} t={t}/>
      <Detail label="Phone" content={item.phone} t={t}/>
      <Detail label="Due" content={money(item.due)} t={t}/>{receiveStatus(item.list_payment_status)?<Status status={receiveStatus(item.list_payment_status)} t={t}/>:null}
    </View>
    <View style={styles.metadataStrip}><View style={styles.metadataColumn}><Text style={styles.metadataLabel}>{t('Connection')}</Text><Status status={item.connection_status} t={t}/></View><View style={styles.metadataColumn}><Text style={styles.metadataLabel}>{t('Expires')}</Text><Text selectable style={styles.metadataValue}>{value(item.expire_date)}</Text></View></View>
    {item.last_checked_at != null && <Text style={styles.cardNote}>{t('Last checked')}: {value(item.last_checked_at)}</Text>}
  </View>;
  if (module === 'onlineClients') return <View style={styles.recordCard}>
    <View style={styles.cardBody}><Text style={styles.customerName}>{value(item.name)}</Text>
      <Detail label="Client Code" content={item.client_code} t={t}/><Detail label="Server" content={item.server_name} t={t}/>
      <Detail label="Protocol" content={item.protocol_type} t={t}/><Detail label="Zone" content={[item.zone_name,item.sub_zone_name,item.box_name].filter(Boolean).join(' / ')} t={t}/>
      <Text style={styles.muted}>{t('Last checked')}: {value(item.last_checked_at)}</Text>
      <Text style={styles.muted}>{t('Remote IP')}</Text><CustomerRouterManagementLink key={`${item.id}:${item.remote_ip}:${item.remote_ip_state}`}
        customerId={Number(item.id)} remoteIp={typeof item.remote_ip==='string'?item.remote_ip:null} ipState={String(item.remote_ip_state || 'unavailable')} authorized={openRouter} t={t}/>
      <Status status={monitoringStatus(item.live_status,item.last_checked_at)} t={t}/>{receiveStatus(item.list_payment_status)?<Status status={receiveStatus(item.list_payment_status)} t={t}/>:null}</View>
  </View>;
  if (module === 'billing') return <View style={styles.recordCard}>
    <View style={styles.cardBody}>
      <View style={styles.cardHeader}><View style={styles.cardHeading}><Text selectable style={styles.customerName}>{value(item.customer_name || item.invoice_number)}</Text><Text selectable style={styles.recordCode}>{value(item.invoice_number || item.reference || item.transaction_id)}</Text></View><View style={styles.amountBlock}><Text selectable style={styles.recordAmount}>{money(item.amount)}</Text><Text style={styles.amountCaption}>{t('Amount')}</Text><Status status={tab === 'payments' ? item.payment_status : receiveStatus(item.status) || item.status} t={t}/></View></View>
      {tab === 'payments' ? <><Detail label="Method" content={item.payment_method} t={t}/><Detail label="Reference" content={item.reference || item.transaction_id} t={t}/><Detail label="Discount" content={money(item.discount_amount)} t={t}/></> : <Detail label="Package" content={item.package_name} t={t}/>}
      <Detail label="Phone" content={item.customer_phone} t={t}/>
    </View>
    <View style={styles.metadataStrip}>{(tab === 'payments' ? [['Received by', item.received_by_name], ['Date', item.payment_date]] : [['Issued', item.issue_date], ['Due date', item.due_date]]).map(([label, content]) => <View key={String(label)} style={styles.metadataColumn}><Text style={styles.metadataLabel}>{t(String(label))}</Text><Text selectable style={styles.metadataValue}>{value(content)}</Text></View>)}</View>
  </View>;
  if (module === 'support') return <View style={styles.recordCard}>
    <View style={styles.cardBody}>
      <View style={styles.cardHeader}><View style={styles.cardHeading}><Text selectable style={styles.customerName}>{value(item.subject)}</Text><Text selectable style={styles.recordCode}>{value(item.ticket_number)}</Text></View><Status status={item.status} t={t}/></View>
      {!!item.description && <Text selectable style={styles.description}>{value(item.description)}</Text>}
      <Detail label="Customer" content={item.customer_name} t={t}/><Detail label="Phone" content={item.customer_phone} t={t}/><Detail label="Priority" content={t(ticketPriorities.find(([key]) => key === item.priority)?.[1] || value(item.priority))} t={t}/><Detail label="Zone" content={item.zone_name} t={t}/>
    </View>
    <View style={styles.metadataStrip}><View style={styles.metadataColumn}><Text style={styles.metadataLabel}>{t('Assigned to')}</Text><Text selectable style={styles.metadataValue}>{value(item.assigned_name || t('Unassigned'))}</Text></View><View style={styles.metadataColumn}><Text style={styles.metadataLabel}>{t('Created')}</Text><Text selectable style={styles.metadataValue}>{value(item.created_at)}</Text></View></View>
    {onChangeStatus && <Pressable accessibilityRole="button" onPress={() => onChangeStatus(item)} style={styles.cardAction}><Text style={styles.link}>{t('Change status')}  →</Text></Pressable>}
  </View>;
  let title: unknown;
  let subtitle: unknown;
  let status: unknown;
  let fields: [string, unknown][] = [];
  if (module === 'network' || module === 'olt') {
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
    {(module === 'network' || module === 'olt') && tab === 'alerts' && <Text selectable style={styles.description}>{value(item.message)}</Text>}
    {fields.map(([label, content]) => <Detail key={label} label={label} content={content} t={t}/>)}
  </View>;
}

export default function OperationsScreen() {
  const params = useLocalSearchParams<{ module?: string; language?: string; tab?: string; q?: string }>();
  const { identity, loading } = useAuth();
  const module = findStaffModule(params.module);
  const initialTab = params.tab === 'payments' || params.tab === 'invoices' ? params.tab : undefined;
  const { language } = useMobileLanguage();
  const clientsTitle=useDisplayLabel('clientsTitle',language),clientsSubtitle=useDisplayLabel('clientsSubtitle',language);
  const billingTitle=useDisplayLabel('billingTitle',language),billingSubtitle=useDisplayLabel('billingSubtitle',language);
  const monitoringTitle=useDisplayLabel('monitoringTitle',language),monitoringSubtitle=useDisplayLabel('monitoringSubtitle',language);
  const presentation = module?.key==='customers' ? [clientsTitle,clientsSubtitle] :
    module?.key==='billing' ? [billingTitle,billingSubtitle] : module?.key==='onlineClients'?[monitoringTitle,monitoringSubtitle]:[];
  const t: Translate = label => language === 'bn' ? bn[label] || label : label;
  if (loading) return <SafeAreaView style={styles.center}><ActivityIndicator color="#0864c1"/></SafeAreaView>;
  if (!module || !canOpenStaffModule(identity, module) || module.key === 'hrm') {
    return <SafeAreaView style={styles.center}><Text style={styles.title}>{t('Module unavailable')}</Text><Text style={styles.muted}>{t('Your account cannot open this module.')}</Text><Pressable onPress={() => router.replace('/')} style={styles.button}><Text style={styles.buttonText}>{t('Back')}</Text></Pressable></SafeAreaView>;
  }
  return <StaffRecords key={`${module.key}:${identity?.staffId}:${initialTab || ''}:${params.q || ''}`} identity={identity!} presentation={presentation} module={module} language={language} initialTab={initialTab} initialQuery={params.q}/>;
}

function StaffRecords({ identity, module, language, initialTab, initialQuery, presentation }: { identity: MobileIdentity; presentation: string[]; module: StaffModule; language: string; initialTab?: string; initialQuery?: string }) {
  const { logout } = useAuth();
  const configuredSearch=useDisplayLabel('recordSearchLabel',language === 'bn' ? 'bn' : 'en');
  const t: Translate = label => language === 'bn' ? bn[label] || label : label;
  const allowedReports = reportTabs.filter(([key, , permission]) =>
    (key !== 'security' || isStaffAdministrator(identity)) && (isStaffAdministrator(identity) || hasStaffPermission(identity, permission)));
  const firstTab = module.key === 'billing' ? (initialTab === 'payments' && hasStaffPermission(identity, 'payments.view') ? 'payments' : hasStaffPermission(identity, 'billing.view') ? 'invoices' : 'payments')
    : module.key === 'network' ? 'devices' : module.key === 'olt' ? 'onus' : module.key === 'branches' ? 'branches'
    : module.key === 'accounting' ? 'sessions' : module.key === 'reports' ? allowedReports[0]?.[0] || 'customers' : 'modes';
  const [tab, setTab] = useState<string>(firstTab);
  const [requestState, setRequestState] = useState<{ path: string; refresh: number; data: Payload | null; error: string; expired: boolean; updatedAt?: number } | null>(null);
  const [filterError, setFilterError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState(1);
  const routeQuery = typeof initialQuery === 'string' ? initialQuery.trim().slice(0, 100) : '';
  const [draft, setDraft] = useState(routeQuery);
  const [query, setQuery] = useState(routeQuery);
  const [statusFilter, setStatusFilter] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [month, setMonth] = useState('');
  const [fromDraft, setFromDraft] = useState('');
  const [toDraft, setToDraft] = useState('');
  const [dates, setDates] = useState({ from: '', to: '' });
  const [visibleCount, setVisibleCount] = useState(25);
  const [supportEdit, setSupportEdit] = useState<SupportEdit | null>(null);
  const [supportNotice, setSupportNotice] = useState('');
  const [monitorFilters,setMonitorFilters] = useState<Record<string,string>>({});
  const [receive, setReceive] = useState<{customerId:number; preferredInvoiceId?:number} | null>(null);
  const canReceive = (module.key === 'customers' || module.key === 'onlineClients' || module.key === 'billing' && tab === 'invoices')
    && hasStaffPermission(identity, 'billing.view') && hasStaffPermission(identity, 'payments.create');
  const canManageSupport = module.key === 'support' && isStaffAdministrator(identity);
  const basePath = staffDataPath(module.key, { page, query, tab, month, ...dates });
  // Append only filters actually supported by the existing authenticated APIs.
  // Other status choices explicitly filter the currently loaded result set.
  const path = module.key === 'onlineClients' ? `${basePath}&${new URLSearchParams({...monitorFilters,status:statusFilter})}` : module.key === 'customers' && statusFilter ? `${basePath}&status=${encodeURIComponent(statusFilter)}`
    : module.key === 'billing' && tab === 'payments' ? `${basePath}&${new URLSearchParams({ from: dates.from, to: dates.to })}` : basePath;
  // A response only belongs to the exact request that produced it. Switching
  // filters/pages hides the old response immediately, before effects run.
  const current = requestState?.path === path && requestState.refresh === refresh ? requestState : null;
  const data = current?.data || null;
  const loading = current === null;
  const error = filterError || current?.error || '';
  const expired = current?.expired === true;
  const monitorOptions = record((data || requestState?.data)?.options);
  const selectMonitor = (key: string, value: string) => {
    setMonitorFilters(previous => ({...previous,[key]:value,
      ...(key==='zone'?{sub_zone:'',box:''}:key==='sub_zone'?{box:''}:{})}));
    setPage(1);
  };
  const monitorSelectors = module.key === 'onlineClients' ? <View style={styles.card}>
    {([['server','Server','servers'],['protocol','Protocol','protocols'],['connection_type','Connection type','types'],['zone','Zone','zones'],['sub_zone','Sub-zone','subZones'],['box','Box','boxes'],['olt','OLT','olts']] as const).map(([key,label,optionKey])=>{
      const options = monitorOptions[optionKey];
      if (!Array.isArray(options) || !options.length) return null;
      const choices=options.flatMap(opt=>{
        if(typeof opt==='string') return [[opt,opt]];
        const obj=record(opt), parent=key==='sub_zone'?monitorFilters.zone:key==='box'?monitorFilters.sub_zone:undefined;
        return typeof obj.name==='string'&&Number.isSafeInteger(obj.id)&&(!parent||String(obj.parent_id)===parent)?[[String(obj.id),obj.name]]:[];
      });
      return <View key={key}><Text style={styles.muted}>{t(label)}</Text><ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {[['','All'],...choices].map(([v,l])=><Pressable accessibilityRole="button" accessibilityState={{selected:(monitorFilters[key]||'')===v}} style={styles.outline} key={v} onPress={()=>selectMonitor(key,v)}><Text style={styles.link}>{t(l)}</Text></Pressable>)}
      </ScrollView></View>;
    })}
  </View> : null;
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
        setRequestState({ path, refresh, data: result, error: '', expired: false, updatedAt: Date.now() });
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
  const sourceRecords = useMemo(() => {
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
  const records = useMemo(() => {
    if (!statusFilter || module.key === 'customers' || module.key === 'onlineClients') return sourceRecords;
    return sourceRecords.filter(item => String(module.key === 'billing' && tab === 'payments' ? item.payment_status : item.status || '').toLowerCase() === statusFilter);
  }, [sourceRecords, statusFilter, module.key, tab]);
  const statusOptions: readonly (readonly [string, string])[] = module.key === 'customers'
    ? [['active', 'Active'], ['inactive', 'Inactive'], ['left', 'Left'], ['blocked', 'Blocked']]
    : module.key === 'onlineClients' ? [['online','Online'],['offline','Offline'],['unknown','Status unavailable']]
    : module.key === 'support' ? ticketStatuses
    : module.key === 'billing' ? tab === 'payments' ? [['completed', 'Completed'], ['pending', 'Pending'], ['failed', 'Failed']]
      : [['paid', 'Paid'], ['unpaid', 'Unpaid'], ['partial', 'Partial'], ['overdue', 'Overdue']]
    : (module.key === 'network' || module.key === 'olt') && tab !== 'alerts' ? [['online', 'Online'], ['offline', 'Offline']] : [];
  const paginated = module.key === 'onlineClients' || module.key === 'customers' || module.key === 'accounting' || module.key === 'btrc' || module.key === 'billing' && tab === 'payments';
  const pagination = record(data?.pagination);
  const currentPage = Number(pagination.page || data?.page || page);
  const knownPages = Number(pagination.totalPages || data?.pages || 0);
  const hasNext = module.key === 'accounting' ? records.length >= 25 : knownPages > currentPage;
  const showDates = module.key === 'reports' || module.key === 'accounting' || module.key === 'billing' && tab === 'payments';
  const chooseTab = (key: string) => { setTab(key); setPage(1); setQuery(''); setDraft(''); setVisibleCount(25); setFilterError(''); setStatusFilter(''); setDates({ from: '', to: '' }); setFromDraft(''); setToDraft(''); };
  const clearFilters = () => { setMonitorFilters({}); setDraft(''); setQuery(''); setStatusFilter(''); setFromDraft(''); setToDraft(''); setDates({ from: '', to: '' }); setPage(1); setVisibleCount(25); setFilterError(''); };
  const chooseStatus = (status: string) => { setStatusFilter(status); setPage(1); setVisibleCount(25); };
  const onlyToday = () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    setFromDraft(today); setToDraft(today); setDates({ from: today, to: today }); setPage(1); setVisibleCount(25); setFilterError('');
  };
  const apply = () => {
    if (showDates && [fromDraft, toDraft].some(date => date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date))) { setFilterError(t('Use a valid date in YYYY-MM-DD format.')); return; }
    if (showDates && fromDraft && toDraft && fromDraft > toDraft) { setFilterError(t('The start date must be on or before the end date.')); return; }
    setFilterError(''); setVisibleCount(25); setQuery(draft.trim()); setDates({ from: fromDraft, to: toDraft }); setPage(1); setRefresh(n => n + 1);
  };
  const hasFilters = !!(query || statusFilter || dates.from || dates.to || Object.values(monitorFilters).some(Boolean));
  const total = pagination.total ?? data?.total;
  const knownTotal = total != null && Number.isFinite(Number(total)) && Number(total) >= 0 ? Number(total) : null;
  const shown = paginated ? records.length : Math.min(visibleCount, records.length);
  const searchPlaceholder = module.key === 'customers' ? 'Search name, client code or phone'
    : module.key === 'billing' && tab === 'payments' ? 'Search name, phone, invoice or reference'
    : ['support', 'network', 'olt', 'branches', 'paymentSettings'].includes(module.key) || module.key === 'billing' ? 'Search loaded records' : configuredSearch;
  const summary = record(data?.summary);
  const sourceLabel = module.key === 'billing' && tab === 'invoices' ? 'Invoice records (latest 500)'
    : module.key === 'support' ? 'Ticket queue (latest 100)' : module.key === 'network' || module.key === 'olt' ? 'Network inventory (bounded recent records)'
    : module.key === 'reports' ? 'Report preview (up to 2,000 records)' : 'Recent records';
  const header = <View style={styles.contentHeader}>
    {canManageSupport && <Pressable accessibilityRole="button" onPress={() => { setSupportNotice(''); setSupportEdit({ kind: 'create' }); }} style={styles.createButton}><Text style={styles.buttonText}>＋ {t('Create support ticket')}</Text></Pressable>}
    {!!supportNotice && <View style={styles.notice}><Text accessibilityRole="alert" style={styles.cardTitle}>{t(supportNotice)}</Text></View>}
    {tabs.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>{tabs.map(([key, label]) => <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === key }} key={key} onPress={() => chooseTab(key)} style={[styles.tab, tab === key && styles.tabSelected]}><Text style={[styles.tabText, tab === key && styles.tabTextSelected]}>{t(label)}</Text></Pressable>)}</ScrollView>}
    {module.key !== 'btrc' && <View style={styles.searchPanel}>
      <View style={styles.searchRow}><TextInput value={draft} onChangeText={setDraft} onSubmitEditing={apply} placeholder={t(searchPlaceholder)} placeholderTextColor="#718096" accessibilityLabel={t(searchPlaceholder)} style={styles.input} autoCorrect={false} autoCapitalize="none" maxLength={100} returnKeyType="search"/><Pressable accessibilityRole="button" onPress={apply} style={styles.button}><Text style={styles.buttonText}>{t('Search')}</Text></Pressable></View>
      {(statusOptions.length > 0 || showDates || hasFilters || !!draft) && <View style={styles.filterToolbar}>{(statusOptions.length > 0 || showDates) && <Pressable accessibilityRole="button" accessibilityState={{ expanded: filtersOpen }} onPress={() => setFiltersOpen(open => !open)} style={[styles.filterToggle, filtersOpen && styles.filterToggleActive]}><Text style={styles.filterToggleText}>{t('Filters')}  {filtersOpen ? '−' : '+'}</Text></Pressable>}{(hasFilters || !!draft) && <Pressable accessibilityRole="button" onPress={clearFilters} style={styles.clearButton}><Text style={styles.clearText}>{t('Clear filters')}</Text></Pressable>}</View>}
    </View>}
    {module.key === 'billing' && tab === 'payments' && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}><Pressable accessibilityRole="button" onPress={() => { setDates({ from: '', to: '' }); setFromDraft(''); setToDraft(''); setPage(1); setFilterError(''); }} style={[styles.tab, !dates.from && !dates.to && styles.tabSelected]}><Text style={[styles.tabText, !dates.from && !dates.to && styles.tabTextSelected]}>{t('All')}</Text></Pressable><Pressable accessibilityRole="button" onPress={onlyToday} style={styles.tab}><Text style={styles.tabText}>{t('Today')}</Text></Pressable>{(dates.from || dates.to) && <Text style={styles.activeFilter}>{dates.from || '…'} — {dates.to || '…'}</Text>}</ScrollView>}
    {filtersOpen && statusOptions.length > 0 && <View style={styles.filterPanel}><Text style={styles.filterLabel}>{t('Status')}</Text><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>{[['', 'All'], ...statusOptions].map(([key, label]) => <Pressable accessibilityRole="radio" accessibilityState={{ checked: statusFilter === key }} key={key} onPress={() => chooseStatus(key)} style={[styles.tab, statusFilter === key && styles.tabSelected]}><Text style={[styles.tabText, statusFilter === key && styles.tabTextSelected]}>{t(label)}</Text></Pressable>)}</ScrollView>{module.key !== 'customers' && <Text style={styles.caption}>{t('Status filter applies to loaded records only.')}</Text>}</View>}
    {filtersOpen && showDates && <View style={styles.filterPanel}><View style={styles.dates}><TextInput value={fromDraft} onChangeText={setFromDraft} placeholder={t('From (YYYY-MM-DD)')} placeholderTextColor="#718096" accessibilityLabel={t('From (YYYY-MM-DD)')} style={styles.input} maxLength={10} autoCapitalize="none"/><TextInput value={toDraft} onChangeText={setToDraft} placeholder={t('To (YYYY-MM-DD)')} placeholderTextColor="#718096" accessibilityLabel={t('To (YYYY-MM-DD)')} style={styles.input} maxLength={10} autoCapitalize="none"/></View><Pressable accessibilityRole="button" onPress={apply} style={styles.button}><Text style={styles.buttonText}>{t('Apply')}</Text></Pressable></View>}
    {data && module.key === 'billing' && tab === 'payments' && <View style={styles.summaryPanel}><View style={styles.summaryTile}><Text style={styles.summaryLabel}>{t('Transactions today')}</Text><Text style={styles.summaryNumber}>{value(summary.transactions)}</Text></View><View style={styles.summaryTile}><Text style={styles.summaryLabel}>{t('Today’s completed collections')}</Text><Text style={styles.summaryNumber}>{money(summary.collected)}</Text><Text style={styles.caption}>{t('Dhaka time')}</Text></View></View>}
    {module.key === 'btrc' && <View style={styles.notice}><Text style={styles.cardTitle}>{t('Saved monthly reports')}</Text><Text style={styles.muted}>{t('Select a month to view its saved report.')}</Text><ScrollView horizontal contentContainerStyle={styles.tabs}>{list(data?.months).map(item => <Pressable accessibilityRole="button" key={value(item.report_month)} onPress={() => { setMonth(String(item.report_month)); setPage(1); }} style={[styles.tab, month === item.report_month && styles.tabSelected]}><Text style={[styles.tabText, month === item.report_month && styles.tabTextSelected]}>{value(item.report_month)} · {value(item.subscriber_count)}</Text></Pressable>)}</ScrollView>{data && !list(data.months).length && <Text style={styles.muted}>{t('No saved monthly reports available.')}</Text>}{month && data && <><Detail label="Subscribers" content={data.total} t={t}/><Detail label="Recorded sessions" content={data.sessionCount} t={t}/><Detail label="Report generated" content={data.generatedAt} t={t}/></>}</View>}
    {module.key === 'paymentSettings' && <View style={styles.notice}><Text style={styles.cardTitle}>{t('Read-only configuration')}</Text><Text style={styles.muted}>{t('Gateway activation and merchant credentials are managed in ERP settings.')}</Text></View>}
    <View style={styles.resultsRow}><View style={styles.resultsHeading}><Text style={styles.caption}>{t(sourceLabel)}</Text>{data && <Text accessibilityLiveRegion="polite" style={styles.resultCount}>{t('Showing')} {shown}{paginated && knownTotal !== null && !statusFilter ? ` ${t('of')} ${knownTotal}` : module.key === 'customers' && knownTotal !== null ? ` ${t('of')} ${knownTotal}` : ` / ${sourceRecords.length} ${t('loaded records')}`}</Text>}</View>{current?.updatedAt && <Text style={styles.updatedAt}>{t('Updated at')}{'\n'}{new Date(current.updatedAt).toLocaleTimeString(language === 'bn' ? 'bn-BD' : 'en-BD', { hour: '2-digit', minute: '2-digit' })}</Text>}</View>
    {error !== '' && <View style={styles.errorBox}><Text accessibilityRole="alert" style={styles.error}>{error}</Text><Pressable onPress={() => expired ? void logout().then(() => router.replace('/')) : setRefresh(n => n + 1)} style={styles.outline}><Text style={styles.link}>{t(expired ? 'Sign in again' : 'Retry')}</Text></Pressable></View>}
  </View>;
  const footer = <View style={styles.footer}>{paginated && data && (!error) ? <View style={styles.pagination}><Pressable accessibilityRole="button" disabled={currentPage <= 1 || loading} onPress={() => setPage(Math.max(1, currentPage - 1))} style={[styles.outline, currentPage <= 1 && styles.disabled]}><Text style={styles.link}>{t('Previous')}</Text></Pressable><Text style={styles.muted}>{t('Page')} {currentPage}{knownPages > 0 ? ` / ${knownPages}` : ''}</Text><Pressable accessibilityRole="button" disabled={!hasNext || loading} onPress={() => setPage(currentPage + 1)} style={[styles.outline, !hasNext && styles.disabled]}><Text style={styles.link}>{t('Next')}</Text></Pressable></View> : !paginated && visibleCount < records.length ? <Pressable onPress={() => setVisibleCount(n => n + 25)} style={styles.outline}><Text style={styles.link}>{t('Show more')} ({Math.min(visibleCount, records.length)} / {records.length})</Text></Pressable> : null}<Text style={styles.caption}>{t('These screens show existing ERP records.')}</Text></View>;
  return <MobileShell title={presentation[0] || t(module.label)} activeTab={module.key === 'billing' ? tab === 'payments' ? 'collection' : 'billing' : module.key === 'support' ? 'support' : 'more'}>
    <View style={styles.moduleToolbar}><Pressable accessibilityRole="button" onPress={() => router.replace('/')} style={styles.toolbarButton}><AppIcon name="back" size={20}/><Text style={styles.toolbarText}>{t('Back')}</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={t('Refresh')} onPress={() => setRefresh(n => n + 1)} style={styles.toolbarButton}><AppIcon name="refresh" size={20}/><Text style={styles.toolbarText}>{t('Refresh')}</Text></Pressable></View>
    <FlatList data={paginated ? records : records.slice(0, visibleCount)} keyExtractor={(item, index) => `${module.key}:${tab}:${value(item.id || item['Customer ID'] || item.Sl)}:${index}`} renderItem={({ item }) => {
      const target = receiveBillTarget(module.key,tab,item,canReceive);
      return <View><DataCard module={module.key} tab={tab} item={item} t={t} openRouter={hasStaffPermission(identity,'customers.view') && hasStaffPermission(identity,'network.nms.view')} onChangeStatus={canManageSupport ? ticket => { setSupportNotice(''); setSupportEdit({ kind: 'status', ticket }); } : undefined}/>{target && <Pressable accessibilityRole="button" onPress={() => setReceive(target)} style={styles.outline}><Text style={styles.link}>{t('Receive Bill')}</Text></Pressable>}</View>;
    }} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page} ListHeaderComponent={<>{presentation[1]?<Text style={styles.muted}>{presentation[1]}</Text>:null}{header}{monitorSelectors}</>} ListFooterComponent={footer} ListEmptyComponent={loading ? <View style={styles.empty}><ActivityIndicator color="#496f9d"/><Text style={styles.muted}>{t('Loading records…')}</Text></View> : error ? null : <View style={styles.empty}><View style={styles.emptyMark}><Text style={styles.emptyMarkText}>⌕</Text></View><Text style={styles.cardTitle}>{t('No records found')}</Text><Text style={styles.emptyCaption}>{t('No verified records were returned for these filters.')}</Text>{hasFilters && <><Text style={styles.emptyCaption}>{t('Try another search or clear the filters.')}</Text><Pressable accessibilityRole="button" onPress={clearFilters} style={styles.outline}><Text style={styles.link}>{t('Clear filters')}</Text></Pressable></>}</View>} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => setRefresh(n => n + 1)} tintColor="#496f9d"/>}/>
    {canReceive && receive && <ReceiveBill key={`${receive.customerId}:${receive.preferredInvoiceId || ''}`} {...receive} t={t} onClose={() => setReceive(null)}
      onSaved={() => { setReceive(null); setRefresh(n => n+1); }}/>}
    {canManageSupport && supportEdit && <SupportEditor edit={supportEdit} identity={identity} t={t} onCancel={() => setSupportEdit(null)} onSaved={message => { setSupportEdit(null); setSupportNotice(message); setRefresh(n => n + 1); }} onRefresh={() => { setSupportEdit(null); setSupportNotice(''); setRefresh(n => n + 1); }} onSignIn={() => { setSupportEdit(null); void logout().finally(() => router.replace('/')); }}/>}
  </MobileShell>;
}

const styles = StyleSheet.create({
  safe:{flex:1,backgroundColor:'#fff'},center:{flex:1,alignItems:'center',justifyContent:'center',padding:24,gap:16,backgroundColor:'#fff'},
  moduleToolbar:{flexDirection:'row',justifyContent:'space-between',paddingHorizontal:14,backgroundColor:'#fff',borderBottomWidth:1,borderBottomColor:'#edf0f6'},toolbarButton:{minHeight:44,flexDirection:'row',gap:6,alignItems:'center',paddingHorizontal:4},toolbarText:{fontSize:12,fontWeight:'600',color:'#496f9d'},
  header:{paddingHorizontal:16,paddingVertical:18,flexDirection:'row',alignItems:'center',gap:12,backgroundColor:'#496f9d'},headerTitle:{flex:1},headerText:{color:'#fff'},headerButton:{padding:12,borderRadius:12,backgroundColor:'#ffffff20'},
  title:{fontSize:20,fontWeight:'800',color:'#274765'},kicker:{fontSize:9,fontWeight:'800',letterSpacing:1.5,color:'#e1edfa',marginBottom:4},back:{paddingVertical:10,minWidth:48},backText:{fontWeight:'700',fontSize:14,color:'#fff'},
  refresh:{borderRadius:14,backgroundColor:'#ffffff20',width:46,height:46,alignItems:'center',justifyContent:'center'},refreshText:{fontSize:28,color:'#fff'},
  page:{padding:14,paddingBottom:32,maxWidth:780,width:'100%',alignSelf:'center',gap:14},contentHeader:{gap:14,paddingBottom:5},
  caption:{fontSize:11,color:'#6c8098'},muted:{fontSize:12,color:'#657b91',lineHeight:18},tabs:{gap:8,paddingVertical:2},
  tab:{borderRadius:24,paddingHorizontal:17,paddingVertical:12,minHeight:44,justifyContent:'center',backgroundColor:'#f3f5fa'},tabSelected:{backgroundColor:'#496f9d'},tabText:{fontSize:13,fontWeight:'700',color:'#34536e'},tabTextSelected:{color:'#fff'},
  searchRow:{flexDirection:'row',gap:8},input:{flex:1,minWidth:100,minHeight:48,borderWidth:1,borderColor:'#d8e1eb',borderRadius:13,paddingHorizontal:14,paddingVertical:12,color:'#274765',backgroundColor:'#fff',fontSize:14},
  searchPanel:{gap:8},filterToolbar:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:8},filterToggle:{borderRadius:20,paddingHorizontal:16,minHeight:44,justifyContent:'center',backgroundColor:'#f3f5fa'},filterToggleActive:{backgroundColor:'#dfeaf3'},filterToggleText:{fontSize:13,fontWeight:'700',color:'#34536e'},clearButton:{paddingHorizontal:12,paddingVertical:13},clearText:{fontSize:13,fontWeight:'700',color:'#a1394a'},filterPanel:{padding:13,borderRadius:18,backgroundColor:'#f6f7fb',gap:10},filterLabel:{fontSize:13,fontWeight:'700',color:'#34536e'},activeFilter:{fontSize:12,alignSelf:'center',color:'#496f9d',paddingHorizontal:6},
  summaryPanel:{flexDirection:'row',borderRadius:20,paddingVertical:16,paddingHorizontal:12,gap:14,backgroundColor:'#f3f5fa'},summaryTile:{flex:1,gap:7},summaryLabel:{fontSize:12,lineHeight:17,color:'#657487'},summaryNumber:{fontSize:21,fontWeight:'800',color:'#2e4a65'},resultsRow:{flexDirection:'row',gap:12,alignItems:'center',justifyContent:'space-between'},resultsHeading:{flex:1,gap:5},resultCount:{fontSize:13,color:'#496f9d',fontWeight:'600'},updatedAt:{fontSize:10,lineHeight:15,textAlign:'right',color:'#758498'},
  formInput:{minHeight:46,borderWidth:1,borderColor:'#c9d8eb',borderRadius:10,padding:12,color:'#183a5d',backgroundColor:'#fff',fontSize:14},textArea:{minHeight:125,textAlignVertical:'top'},choiceRow:{flexDirection:'row',flexWrap:'wrap',gap:8},customerChoice:{padding:12,gap:4,borderRadius:10,borderWidth:1,borderColor:'#dce6f2',backgroundColor:'#f5f9ff'},
  dates:{flexDirection:'row',flexWrap:'wrap',gap:8},button:{backgroundColor:'#496f9d',borderRadius:13,padding:13,minHeight:46,alignItems:'center',justifyContent:'center'},buttonText:{color:'#fff',fontWeight:'700',fontSize:13},createButton:{alignSelf:'flex-end',backgroundColor:'#496f9d',borderRadius:24,paddingHorizontal:18,paddingVertical:13,minHeight:46},
  card:{backgroundColor:'#f5f6fb',borderRadius:22,padding:17,borderWidth:1,borderColor:'#edf0f6',gap:8},cardHeader:{flexDirection:'row',alignItems:'flex-start',justifyContent:'space-between',gap:12,marginBottom:8},cardHeading:{flex:1,gap:6},cardTitle:{fontSize:16,fontWeight:'700',color:'#2e435b'},
  recordCard:{backgroundColor:'#f5f6fb',borderRadius:22,overflow:'hidden',borderWidth:1,borderColor:'#edf0f6'},cardBody:{padding:17,gap:5},customerName:{fontSize:17,fontWeight:'700',lineHeight:24,color:'#35475c'},recordCode:{fontSize:12,lineHeight:18,color:'#758192'},amountBlock:{maxWidth:'43%',alignItems:'flex-end',gap:7},recordAmount:{fontSize:18,fontWeight:'800',color:'#9f4854'},amountCaption:{fontSize:11,color:'#7b8391'},metadataStrip:{paddingHorizontal:17,paddingVertical:13,flexDirection:'row',gap:14,backgroundColor:'#dce9f0'},metadataColumn:{flex:1,gap:5,alignItems:'flex-start'},metadataLabel:{fontSize:11,fontWeight:'600',color:'#6f8190'},metadataValue:{fontSize:12,lineHeight:18,fontWeight:'500',color:'#425d75'},cardNote:{paddingHorizontal:17,paddingVertical:9,fontSize:10,color:'#738399'},cardAction:{padding:14,alignItems:'center',backgroundColor:'#e8f0f6',borderTopWidth:1,borderTopColor:'#d6e3ee'},
  detail:{flexDirection:'row',alignItems:'flex-start',gap:14,justifyContent:'space-between',paddingVertical:3},detailLabel:{fontSize:13,lineHeight:19,color:'#7c8695',flex:1},detailValue:{fontSize:13,lineHeight:19,color:'#465c72',fontWeight:'500',flex:1.6,textAlign:'right'},
  description:{fontSize:13,lineHeight:20,color:'#42627f',marginBottom:6},status:{fontSize:10,fontWeight:'700',color:'#6c6c7c',backgroundColor:'#eef0f5',paddingHorizontal:9,paddingVertical:5,borderRadius:10,overflow:'hidden'},statusGood:{backgroundColor:'#e1f5ea',color:'#1f774c'},statusBad:{backgroundColor:'#fde9e8',color:'#a73532'},
  notice:{padding:14,gap:8,backgroundColor:'#e9f2fc',borderRadius:12},errorBox:{padding:14,gap:10,borderRadius:12,backgroundColor:'#fff0ef'},error:{color:'#a82927',fontSize:13,lineHeight:19},outline:{padding:11,borderWidth:1,borderColor:'#c6d8eb',borderRadius:10,alignItems:'center'},link:{color:'#0c5ba6',fontWeight:'700',fontSize:12},
  empty:{paddingVertical:48,paddingHorizontal:16,alignItems:'center',gap:14},emptyMark:{width:82,height:82,borderRadius:41,backgroundColor:'#edf2f7',alignItems:'center',justifyContent:'center'},emptyMarkText:{fontSize:54,color:'#829bb1'},emptyCaption:{fontSize:13,lineHeight:20,color:'#758498',textAlign:'center'},footer:{gap:20,marginTop:12},pagination:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:12},disabled:{opacity:.35},
});
