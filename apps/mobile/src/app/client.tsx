import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useAuth } from '@/auth/auth-context';
import { apiRequest } from '@/lib/api';
import { BrandLogo } from '@/components/brand';
import { AppIcon } from '@/components/app-icon';
import { useMobileLanguage } from '@/lib/mobile-language';

const bn: Record<string, string> = {
  'Customer account required':'গ্রাহক অ্যাকাউন্ট প্রয়োজন','Back to sign in':'লগইনে ফিরে যান',
  'Sign out':'লগ আউট','Sign out of customer account':'গ্রাহক অ্যাকাউন্ট থেকে লগ আউট','Refresh customer dashboard':'গ্রাহক ড্যাশবোর্ড হালনাগাদ করুন',
  'Client Code':'ক্লায়েন্ট কোড','Customer account':'গ্রাহক অ্যাকাউন্ট','Connected':'সংযুক্ত','Disconnected':'বিচ্ছিন্ন','Online':'অনলাইন','Offline':'অফলাইন','Status unavailable':'অবস্থা পাওয়া যায়নি',
  'Try again':'আবার চেষ্টা করুন','Loading your account…':'আপনার অ্যাকাউন্ট লোড হচ্ছে…','Your account':'আপনার অ্যাকাউন্ট','At a glance':'এক নজরে',
  'View your invoices':'আপনার বিল দেখুন','Open customer support':'গ্রাহক সহায়তা খুলুন','View your connection':'আপনার সংযোগ দেখুন',
  'My bills':'আমার বিল','Support':'সাপোর্ট','Connection':'সংযোগ','CURRENT PACKAGE':'বর্তমান প্যাকেজ','Package unavailable':'প্যাকেজ পাওয়া যায়নি','Speed unavailable':'গতি পাওয়া যায়নি',
  'PPPoE ID':'PPPoE আইডি','Billing status':'বিলিং অবস্থা','Monthly bill':'মাসিক বিল','Expiry date':'মেয়াদ শেষ','Not reported':'তথ্য পাওয়া যায়নি','Unavailable':'তথ্য নেই','Unknown':'অজানা',
  'Internet usage':'ইন্টারনেট ব্যবহার','Latest available days':'সর্বশেষ পাওয়া দিনগুলো','Download':'ডাউনলোড','Upload':'আপলোড','Usage is unavailable':'ব্যবহারের তথ্য পাওয়া যায়নি',
  'Your recorded internet usage will appear here when available.':'ইন্টারনেট ব্যবহারের তথ্য পাওয়া গেলে এখানে দেখাবে।',
  'Recent invoices':'সাম্প্রতিক বিল','View all':'সব দেখুন','No recent invoices available':'সাম্প্রতিক বিল পাওয়া যায়নি','Refresh to check for new invoice records.':'নতুন বিল দেখতে হালনাগাদ করুন।',
  'My invoices':'আমার বিলসমূহ','Invoice amount':'বিলের পরিমাণ','Issued':'তৈরির তারিখ','Due':'শেষ তারিখ',
  'Recent invoice records for your account. A payment button will appear only when secure online payment is available.':'আপনার অ্যাকাউন্টের সাম্প্রতিক বিল। নিরাপদ অনলাইন পেমেন্ট চালু হলে পেমেন্ট অপশন দেখাবে।',
  'Search invoice number or issue date':'বিল নম্বর বা তৈরির তারিখ দিয়ে খুঁজুন','Search loaded invoices':'পাওয়া বিলগুলোতে খুঁজুন','All':'সব',
  'No matching invoices':'মিল পাওয়া বিল নেই','Try another search or select All.':'অন্যভাবে খুঁজুন অথবা সব নির্বাচন করুন।',
  'Connection monitoring':'সংযোগ পর্যবেক্ষণ','Your connection':'আপনার সংযোগ','Last checked':'সর্বশেষ যাচাই','Offline since':'অফলাইন শুরু','Status source':'তথ্যের উৎস',
  'Recent sessions':'সাম্প্রতিক সেশন','IP unavailable':'আইপি পাওয়া যায়নি','Started':'শুরু','Ended':'শেষ','Recorded duration':'রেকর্ড করা সময়',
  'No recent sessions available':'সাম্প্রতিক সেশন পাওয়া যায়নি','Recorded connection sessions will appear here.':'সংযোগের রেকর্ড পাওয়া গেলে এখানে দেখাবে।','Live ping latency is not available for this account yet.':'এই অ্যাকাউন্টে লাইভ পিংয়ের তথ্য এখনো পাওয়া যাচ্ছে না।',
  'Could not load these records.':'এই রেকর্ডগুলো লোড করা যায়নি।',
  'Could not confirm whether the ticket was created. Check Your tickets before sending again.':'টিকিট তৈরি হয়েছে কি না নিশ্চিত করা যায়নি। আবার পাঠানোর আগে আপনার টিকিট দেখুন।',
  'Your customer session has expired. Please sign in again.':'আপনার গ্রাহক সেশনের মেয়াদ শেষ। আবার লগইন করুন।',
  'This account cannot perform this action.':'এই অ্যাকাউন্ট থেকে কাজটি করা যাবে না।',
  'Could not load your account. Please try again.':'অ্যাকাউন্ট লোড করা যায়নি। আবার চেষ্টা করুন।',
  'No fresh connection status is available. This does not mean you are offline.':'সংযোগের সাম্প্রতিক তথ্য পাওয়া যায়নি। এর মানে সংযোগ অফলাইন নয়।',
  'Support & tickets':'সাপোর্ট ও টিকিট','How can we help?':'কীভাবে সাহায্য করতে পারি?',
  'Describe your connection or billing issue and send it to our support team.':'আপনার সংযোগ বা বিলের সমস্যা লিখে সাপোর্ট টিমকে জানান।',
  'Subject':'বিষয়','Description':'বিস্তারিত','For example, connection keeps dropping':'যেমন, সংযোগ বারবার বিচ্ছিন্ন হচ্ছে','Tell us what happened and when it started':'কী সমস্যা হচ্ছে ও কখন শুরু হয়েছে লিখুন',
  'Support ticket subject':'সাপোর্ট টিকিটের বিষয়','Support ticket description':'সাপোর্ট টিকিটের বিস্তারিত','Sending…':'পাঠানো হচ্ছে…','Create support ticket':'সাপোর্ট টিকিট তৈরি করুন',
  'Enter a subject and describe the issue.':'বিষয় ও সমস্যার বিস্তারিত লিখুন।','Ticket could not be created.':'টিকিট তৈরি করা যায়নি।','Support ticket':'সাপোর্ট টিকিট','created.':'তৈরি হয়েছে।',
  'Your tickets':'আপনার টিকিট','Recent records':'সাম্প্রতিক রেকর্ড','Search ticket number or subject':'টিকিট নম্বর বা বিষয় দিয়ে খুঁজুন','Search loaded support tickets':'পাওয়া সাপোর্ট টিকিটগুলোতে খুঁজুন',
  'Priority':'গুরুত্ব','Created':'তৈরি','No matching tickets':'মিল পাওয়া টিকিট নেই','No recent tickets available':'সাম্প্রতিক টিকিট পাওয়া যায়নি','You can create a support ticket using the form above.':'ওপরের ফর্ম থেকে সাপোর্ট টিকিট তৈরি করতে পারেন।',
  'Home':'হোম','Bills':'বিল','Active':'সক্রিয়','Inactive':'নিষ্ক্রিয়','Paid':'পরিশোধিত','Unpaid':'অপরিশোধিত','Partial':'আংশিক','Overdue':'বকেয়া','Pending':'অপেক্ষমাণ',
  'Resolved':'সমাধান হয়েছে','Closed':'বন্ধ','Open':'খোলা','In Progress':'চলমান','Blocked':'ব্লক করা','Suspended':'স্থগিত','High':'বেশি','Medium':'মাঝারি','Low':'কম','Urgent':'জরুরি','Unconfigured':'কনফিগার করা হয়নি',
};
function useCustomerText() {
  const { language } = useMobileLanguage();
  return (value: string) => language === 'bn' ? bn[value] || value : value;
}

type Dashboard = {
  customer: { name:string; customerCode:string; pppoeUsername?:string; packageName?:string; speedMbps?:number; monthlyBill?:number; expiresAt?:string; serviceStatus?:string; billingStatus?:string; liveStatus:string; liveStatusSource:string; statusCheckedAt?:string; offlineSince?:string };
  sectionAvailability?: Partial<Record<'invoices'|'tickets'|'usage'|'sessions',boolean>>;
  invoices: {id:number;invoice_number:string;amount:number;status:string;issue_date:string;due_date?:string}[];
  tickets: {id:number;ticket_number:string;subject:string;priority:string;status:string;created_at:string}[];
  usage: {date:string;download_bytes:number;upload_bytes:number;total_bytes:number;peak_download_mbps:number;online_hours:number;ip_address?:string}[];
  sessions: {started_at:string;ended_at?:string;duration_seconds:number;remote_ip?:string;status:string}[];
};
const sectionUncertain = (rows: readonly unknown[], available: boolean | undefined) => !rows.length && available !== true;
const freshConnection = (customer: Dashboard['customer'] | undefined, now: number): 'online' | 'offline' | undefined => {
  const raw = customer?.statusCheckedAt;
  if (typeof raw !== 'string') return;
  // D1 UTC timestamps omit a timezone; never interpret them in the phone's local zone.
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(raw)) return;
  const iso = raw.replace(' ', 'T') + (/(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? '' : 'Z');
  const age = now - Date.parse(iso);
  if (!Number.isFinite(age) || age < 0 || age > 180_000) return;
  return customer?.liveStatus === 'online' || customer?.liveStatus === 'offline' ? customer.liveStatus : undefined;
};
const asJson=async(response:Response)=>response.json().catch(()=>({})) as Promise<any>;
const formatBytes=(v:number)=>{if(v==null||!Number.isFinite(Number(v))||Number(v)<0)return '—';if(Number(v)===0)return '0 B';const units=['B','KB','MB','GB','TB'];const i=Math.max(0,Math.min(Math.floor(Math.log(Number(v))/Math.log(1024)),units.length-1));return `${(Number(v)/1024**i).toFixed(i>1?2:0)} ${units[i]}`;};
const money = (value: number | null | undefined) => value == null || !Number.isFinite(Number(value)) ? '—' : `৳${Number(value).toFixed(2)}`;
const label = (value?: string) => value ? value.replaceAll('_', ' ').replace(/\b\w/g, character => character.toUpperCase()) : 'Unavailable';
const dateLabel = (value?: string) => value ? value.replace('T', ' ').replace(/Z$/, '') : 'Not reported';
const durationLabel = (value: number) => value == null || !Number.isFinite(Number(value)) || Number(value) < 0 ? 'Not reported' : Number(value) < 60 ? `${Math.floor(Number(value))}s` : `${Math.floor(Number(value) / 3600)}h ${Math.floor((Number(value) % 3600) / 60)}m`;

function StatusBadge({ value }: { value?: string }) {
  const t = useCustomerText();
  const normalized = value?.toLowerCase() || 'unknown';
  const tone = ['online', 'active', 'paid', 'resolved', 'closed', 'connected'].includes(normalized) ? styles.badgeSuccess
    : ['offline', 'overdue', 'blocked', 'suspended'].includes(normalized) ? styles.badgeWarning : styles.badgeNeutral;
  return <View style={[styles.badge, tone]}><Text style={styles.badgeText}>{t(label(value))}</Text></View>;
}

function Detail({ title, value }: { title: string; value?: string }) {
  const t = useCustomerText();
  return <View style={styles.detailRow}><Text style={styles.detailLabel}>{t(title)}</Text><Text style={styles.detailValue}>{value ? t(value) : t('Not reported')}</Text></View>;
}

function EmptyState({ title, message }: { title: string; message: string }) {
  const t = useCustomerText();
  return <View style={styles.empty}><Text style={styles.emptyTitle}>{t(title)}</Text><Text style={styles.muted}>{t(message)}</Text></View>;
}

function UnavailableRecords({ retry }: { retry: () => void }) {
  const t = useCustomerText();
  return <View style={styles.empty}><Text accessibilityRole="alert" style={styles.emptyTitle}>{t('Could not load these records.')}</Text><Pressable accessibilityRole="button" onPress={retry}><Text style={styles.link}>{t('Try again')}</Text></Pressable></View>;
}

function InvoiceCard({ invoice }: { invoice: Dashboard['invoices'][number] }) {
  const t = useCustomerText();
  return <View style={styles.recordCard}>
    <View style={styles.recordBody}>
      <View style={styles.cardHeader}><Text style={styles.cardTitle}>{invoice.invoice_number}</Text><Text style={styles.amount}>{money(invoice.amount)}</Text></View>
      <Text style={styles.muted}>{t('Invoice amount')}</Text>
      <StatusBadge value={invoice.status} />
    </View>
    <View style={styles.recordFooter}><Text style={styles.footerText}>{t('Issued')}: {t(dateLabel(invoice.issue_date))}</Text><Text style={styles.footerText}>{t('Due')}: {t(dateLabel(invoice.due_date))}</Text></View>
  </View>;
}

function FilterChip({ title, selected, onPress }: { title: string; selected: boolean; onPress: () => void }) {
  const t = useCustomerText();
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={[styles.chip, selected && styles.chipSelected]}><Text style={[styles.chipText, selected && styles.chipSelectedText]}>{t(title)}</Text></Pressable>;
}
export default function ClientMobileScreen(){
  const {identity,logout}=useAuth();
  const t=useCustomerText();
  if(identity?.kind!=='client')return <SafeAreaView style={styles.center}><Text style={styles.title}>{t('Customer account required')}</Text><Pressable accessibilityRole="button" onPress={()=>router.replace('/')}><Text style={styles.link}>{t('Back to sign in')}</Text></Pressable></SafeAreaView>;
  return <SignedInCustomer key={identity.customerCode || identity.name} identity={identity} logout={logout}/>;
}
function SignedInCustomer({ identity,logout }: { identity: NonNullable<ReturnType<typeof useAuth>['identity']>; logout: ReturnType<typeof useAuth>['logout'] }) {
  const { language, setLanguage } = useMobileLanguage();
  const t = useCustomerText();
  const [data,setData]=useState<Dashboard|null>(null);const [loading,setLoading]=useState(true);const [error,setError]=useState('');const [subject,setSubject]=useState('');const [description,setDescription]=useState('');const [tab,setTab]=useState<'home'|'history'|'support'|'ping'>('home');const [sending,setSending]=useState(false);const [notice,setNotice]=useState('');
  const requestSequence=useRef(0);
  const active=useRef(true);
  const submittingTicket=useRef(false);
  const [now,setNow]=useState(Date.now);
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceStatus, setInvoiceStatus] = useState('all');
  const [ticketSearch, setTicketSearch] = useState('');
  const [ticketStatus, setTicketStatus] = useState('all');
  const load=useCallback(async()=>{
    if (!active.current) return;
    const requestId=++requestSequence.current;
    setLoading(true);setError('');
    try {
      const response=await apiRequest('/api/mobile/client');
      const body=await asJson(response);
      if (!response.ok || body.success !== true) throw new Error(response.status === 401 ? 'Your customer session has expired. Please sign in again.' : response.status === 403 ? 'This account cannot perform this action.' : 'Could not load your account. Please try again.');
      if (active.current && requestId===requestSequence.current) {setData(body as Dashboard);setNow(Date.now());}
    } catch (cause) {
      if (active.current && requestId===requestSequence.current) {
        const known = ['Your customer session has expired. Please sign in again.','This account cannot perform this action.','Could not load your account. Please try again.'];
        const message = cause instanceof Error && known.includes(cause.message) ? cause.message : known[2];
        if (message !== known[2]) setData(null);
        setError(message);
      }
    } finally { if (active.current && requestId===requestSequence.current) setLoading(false); }
  },[]);
  useEffect(()=>{
    active.current=true;
    const timer=setTimeout(()=>void load(),0);
    const freshness=setInterval(()=>setNow(Date.now()),1000);
    return()=>{active.current=false;requestSequence.current++;clearTimeout(timer);clearInterval(freshness);};
  },[load]);
  const createTicket=async()=>{
    if (!active.current || submittingTicket.current) return;
    if (!subject.trim() || !description.trim()) {setNotice(t('Enter a subject and describe the issue.'));return;}
    submittingTicket.current=true;setSending(true);setNotice('');
    const uncertain='Could not confirm whether the ticket was created. Check Your tickets before sending again.';
    let message=uncertain;
    try {
      const response=await apiRequest('/api/mobile/client',{method:'POST',body:JSON.stringify({subject,description})});
      const body=await asJson(response);
      if (!active.current) return;
      if (response.status===401) message='Your customer session has expired. Please sign in again.';
      else if (response.status===403) message='This account cannot perform this action.';
      else if (response.status===400) message='Enter a subject and describe the issue.';
      else if (response.status===201 && body.success===true) {
        setSubject('');setDescription('');
        const number=Number.isSafeInteger(body.ticketId) && body.ticketId>0 ? `#${body.ticketId} ` : '';
        setNotice(`${t('Support ticket')} ${number}${t('created.')}`);
        void load();
        return;
      }
    } catch { /* A lost response may follow a successful write. Do not auto-retry. */ }
    finally { submittingTicket.current=false;if(active.current)setSending(false); }
    if (active.current) setNotice(t(message));
  };
  const signOut=()=>{
    if (!active.current) return;
    active.current=false;requestSequence.current++;setData(null);setSubject('');setDescription('');setNotice('');
    void logout().finally(()=>router.replace('/'));
  };
  const invoiceStatuses = Array.from(new Set((data?.invoices || []).map(item => item.status).filter(Boolean)));
  const ticketStatuses = Array.from(new Set((data?.tickets || []).map(item => item.status).filter(Boolean)));
  const invoices = (data?.invoices || []).filter(item => (invoiceStatus === 'all' || item.status === invoiceStatus) && `${item.invoice_number} ${item.status} ${item.issue_date}`.toLowerCase().includes(invoiceSearch.trim().toLowerCase()));
  const tickets = (data?.tickets || []).filter(item => (ticketStatus === 'all' || item.status === ticketStatus) && `${item.subject} ${item.ticket_number} ${item.status}`.toLowerCase().includes(ticketSearch.trim().toLowerCase()));
  const status = freshConnection(data?.customer,now);
  const connectionLabel = status === 'online' ? 'Connected' : status === 'offline' ? 'Offline' : 'Status unavailable';
  const initials = identity.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return <SafeAreaView style={styles.safe}>
    <View style={styles.hero}>
      <View style={styles.heroTop}><View style={styles.brandPanel}><BrandLogo style={styles.brandLogo}/></View><View style={styles.headerActions}><Pressable accessibilityRole="button" accessibilityLabel={language==='en'?'বাংলায় দেখুন':'Switch to English'} onPress={()=>setLanguage(language==='en'?'bn':'en')} style={styles.headerButton}><Text style={styles.headerButtonText}>{language==='en'?'বাংলা':'EN'}</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={t('Sign out of customer account')} onPress={signOut} style={styles.headerButton}><AppIcon name="logout" color="#fff" size={18}/><Text style={styles.headerButtonText}>{t('Sign out')}</Text></Pressable></View></View>
      <View style={styles.heroRow}>
        <View style={styles.avatar}><Text style={styles.avatarText}>{initials || 'J'}</Text></View>
        <View style={styles.heroIdentity}><Text style={styles.heroName}>{identity.name}</Text><Text style={styles.heroMeta}>{t('Client Code')}: {identity.customerCode}</Text></View>
        <Pressable accessibilityRole="button" accessibilityLabel={t('Refresh customer dashboard')} onPress={()=>load()} style={styles.refresh}><AppIcon name="refresh" color="#fff" size={24}/></Pressable>
      </View>
      <View style={styles.heroStatusRow}><View style={[styles.statusDot, status === 'online' ? styles.onlineDot : status === 'offline' ? styles.offlineDot : styles.unknownDot]}/><Text style={styles.heroStatus}>{t(connectionLabel)}</Text><Text style={styles.heroRole}>{t('Customer account')}</Text></View>
    </View>
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={loading && !!data} onRefresh={load} tintColor="#496f9d" colors={['#496f9d']} />}>
      {error?<View accessibilityRole="alert" style={styles.errorCard}><Text style={styles.error}>{t(error)}</Text><Pressable accessibilityRole="button" onPress={()=>load()}><Text style={styles.link}>{t('Try again')}</Text></Pressable></View>:null}
      {tab==='support'?<>
        <Text style={styles.heading}>{t('Support & tickets')}</Text>
        <View style={styles.card}><Text style={styles.cardTitle}>{t('How can we help?')}</Text><Text style={styles.muted}>{t('Describe your connection or billing issue and send it to our support team.')}</Text><Text style={styles.inputLabel}>{t('Subject')}</Text><TextInput value={subject} onChangeText={setSubject} placeholder={t('For example, connection keeps dropping')} placeholderTextColor="#7c8594" maxLength={200} style={styles.input} accessibilityLabel={t('Support ticket subject')}/><Text style={styles.inputLabel}>{t('Description')}</Text><TextInput value={description} onChangeText={setDescription} placeholder={t('Tell us what happened and when it started')} placeholderTextColor="#7c8594" maxLength={5000} multiline style={[styles.input,styles.descriptionInput]} accessibilityLabel={t('Support ticket description')}/>{notice?<Text accessibilityRole="alert" style={styles.noticeText}>{notice}</Text>:null}<Pressable accessibilityRole="button" onPress={()=>void createTicket()} disabled={sending} style={[styles.button,sending&&styles.buttonDisabled]}><Text style={styles.buttonText}>{sending?t('Sending…'):t('Create support ticket')}</Text>{sending?<ActivityIndicator size="small" color="#fff"/>:null}</Pressable></View>
      </>:null}
      {loading&&!data?<View style={styles.loading}><ActivityIndicator color="#496f9d"/><Text style={styles.muted}>{t('Loading your account…')}</Text></View>:data?<>{tab==='home'?<>
        <View style={styles.sectionHeader}><Text style={styles.heading}>{t('Your account')}</Text><Text style={styles.sectionHint}>{t('At a glance')}</Text></View>
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('View your invoices')} onPress={()=>setTab('history')} style={styles.action}><View style={styles.actionIconWrap}><AppIcon name="billing" size={24}/></View><Text style={styles.actionText}>{t('My bills')}</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('Open customer support')} onPress={()=>setTab('support')} style={styles.action}><View style={styles.actionIconWrap}><AppIcon name="support" size={24}/></View><Text style={styles.actionText}>{t('Support')}</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('View your connection')} onPress={()=>setTab('ping')} style={styles.action}><View style={styles.actionIconWrap}><AppIcon name="network" size={24}/></View><Text style={styles.actionText}>{t('Connection')}</Text></Pressable>
        </View>
        <View style={styles.recordCard}>
          <View style={styles.recordBody}>
            <View style={styles.cardHeader}><Text style={styles.cardEyebrow}>{t('CURRENT PACKAGE')}</Text><StatusBadge value={data.customer.serviceStatus}/></View>
            <Text style={styles.packageName}>{data.customer.packageName||t('Package unavailable')}</Text>
            <Text style={styles.packageSpeed}>{data.customer.speedMbps!=null&&Number.isFinite(Number(data.customer.speedMbps))?`${data.customer.speedMbps} Mbps`:t('Speed unavailable')}</Text>
            <Detail title="PPPoE ID" value={data.customer.pppoeUsername}/>
          </View>
          <View style={styles.recordFooter}><Text style={styles.footerText}>{t('Billing status')}</Text><Text style={styles.footerValue}>{t(label(data.customer.billingStatus))}</Text></View>
        </View>
        <View style={styles.stats}>
          <View style={styles.stat}><Text style={styles.statLabel}>{t('Monthly bill')}</Text><Text style={styles.statValue}>{money(data.customer.monthlyBill)}</Text></View>
          <View style={styles.stat}><Text style={styles.statLabel}>{t('Expiry date')}</Text><Text style={styles.statValue}>{data.customer.expiresAt||t('Not reported')}</Text></View>
        </View>
        <View style={styles.sectionHeader}><Text style={styles.heading}>{t('Internet usage')}</Text><Text style={styles.sectionHint}>{t('Latest available days')}</Text></View>
        <View style={styles.card}>
          {sectionUncertain(data.usage,data.sectionAvailability?.usage)?<UnavailableRecords retry={load}/>:data.usage.length?data.usage.slice(0,7).map(item=><View key={item.date} style={styles.usageRow}><Text style={styles.usageDate}>{item.date}</Text><View style={styles.usageMetrics}><View style={styles.usageMetric}><Text style={styles.muted}>↓ {t('Download')}</Text><Text style={styles.textStrong}>{formatBytes(item.download_bytes)}</Text></View><View style={styles.usageMetric}><Text style={styles.muted}>↑ {t('Upload')}</Text><Text style={styles.textStrong}>{formatBytes(item.upload_bytes)}</Text></View></View></View>):<EmptyState title="Usage is unavailable" message="Your recorded internet usage will appear here when available."/>}
        </View>
        <View style={styles.sectionHeader}><Text style={styles.heading}>{t('Recent invoices')}</Text><Pressable accessibilityRole="button" onPress={()=>setTab('history')}><Text style={styles.link}>{t('View all')} →</Text></Pressable></View>
        {sectionUncertain(data.invoices,data.sectionAvailability?.invoices)?<UnavailableRecords retry={load}/>:data.invoices.length?data.invoices.slice(0,3).map(item=><InvoiceCard key={item.id} invoice={item}/>):<EmptyState title="No recent invoices available" message="Refresh to check for new invoice records."/>}
      </>:tab==='history'?<>
        <Text style={styles.heading}>{t('My invoices')}</Text>
        <Text style={styles.muted}>{t('Recent invoice records for your account. A payment button will appear only when secure online payment is available.')}</Text>
        <TextInput value={invoiceSearch} onChangeText={setInvoiceSearch} placeholder={t('Search invoice number or issue date')} placeholderTextColor="#7c8594" autoCorrect={false} style={styles.search} accessibilityLabel={t('Search loaded invoices')}/>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}><FilterChip title="All" selected={invoiceStatus==='all'} onPress={()=>setInvoiceStatus('all')}/>{invoiceStatuses.map(status=><FilterChip key={status} title={label(status)} selected={invoiceStatus===status} onPress={()=>setInvoiceStatus(status)}/>)}</ScrollView>
        {!sectionUncertain(data.invoices,data.sectionAvailability?.invoices)?<Text style={styles.results}>{language==='bn'?`সাম্প্রতিক ${data.invoices.length}টির মধ্যে ${invoices.length}টি দেখানো হচ্ছে`:`Showing ${invoices.length} of ${data.invoices.length} recent records`}</Text>:null}
        {invoices.map(item=><InvoiceCard key={item.id} invoice={item}/>)}
        {sectionUncertain(data.invoices,data.sectionAvailability?.invoices)?<UnavailableRecords retry={load}/>:!invoices.length?<EmptyState title={data.invoices.length?'No matching invoices':'No recent invoices available'} message={data.invoices.length?'Try another search or select All.':'Refresh to check for new invoice records.'}/>:null}
      </>:tab==='ping'?<>
        <Text style={styles.heading}>{t('Connection monitoring')}</Text>
        <View style={styles.recordCard}>
          <View style={styles.recordBody}><View style={styles.cardHeader}><Text style={styles.cardTitle}>{t('Your connection')}</Text><StatusBadge value={status||'Status unavailable'}/></View><Detail title="PPPoE ID" value={data.customer.pppoeUsername}/><Detail title="Last checked" value={dateLabel(data.customer.statusCheckedAt)}/>{status==='offline'?<Detail title="Offline since" value={dateLabel(data.customer.offlineSince)}/>:null}</View>
          {!status?<Text style={styles.muted}>{t('No fresh connection status is available. This does not mean you are offline.')}</Text>:null}
          <View style={styles.recordFooter}><Text style={styles.footerText}>{t('Status source')}</Text><Text style={styles.footerValue}>{t(label(data.customer.liveStatusSource))}</Text></View>
        </View>
        <View style={styles.sectionHeader}><Text style={styles.heading}>{t('Recent sessions')}</Text><Text style={styles.sectionHint}>{language==='bn'?`সর্বশেষ পাওয়া ${Math.min(data.sessions.length,10)}টি`:`Latest ${Math.min(data.sessions.length,10)} available`}</Text></View>
        {data.sessions.slice(0,10).map((item,i)=><View key={`${item.started_at}-${i}`} style={styles.recordCard}><View style={styles.recordBody}><View style={styles.cardHeader}><Text style={styles.cardTitle}>{item.remote_ip||t('IP unavailable')}</Text><StatusBadge value={item.status}/></View><Detail title="Started" value={dateLabel(item.started_at)}/>{item.ended_at?<Detail title="Ended" value={dateLabel(item.ended_at)}/>:null}</View><View style={styles.recordFooter}><Text style={styles.footerText}>{t('Recorded duration')}</Text><Text style={styles.footerValue}>{t(durationLabel(item.duration_seconds))}</Text></View></View>)}
        {sectionUncertain(data.sessions,data.sectionAvailability?.sessions)?<UnavailableRecords retry={load}/>:!data.sessions.length?<EmptyState title="No recent sessions available" message="Recorded connection sessions will appear here."/>:null}
        <View style={styles.infoCard}><Text style={styles.muted}>{t('Live ping latency is not available for this account yet.')}</Text></View>
      </>:<>
        <View style={styles.sectionHeader}><Text style={styles.heading}>{t('Your tickets')}</Text><Text style={styles.sectionHint}>{t('Recent records')}</Text></View>
        <TextInput value={ticketSearch} onChangeText={setTicketSearch} placeholder={t('Search ticket number or subject')} placeholderTextColor="#7c8594" autoCorrect={false} style={styles.search} accessibilityLabel={t('Search loaded support tickets')}/>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}><FilterChip title="All" selected={ticketStatus==='all'} onPress={()=>setTicketStatus('all')}/>{ticketStatuses.map(status=><FilterChip key={status} title={label(status)} selected={ticketStatus===status} onPress={()=>setTicketStatus(status)}/>)}</ScrollView>
        {!sectionUncertain(data.tickets,data.sectionAvailability?.tickets)?<Text style={styles.results}>{language==='bn'?`সাম্প্রতিক ${data.tickets.length}টির মধ্যে ${tickets.length}টি দেখানো হচ্ছে`:`Showing ${tickets.length} of ${data.tickets.length} recent records`}</Text>:null}
        {tickets.map(item=><View key={item.id} style={styles.recordCard}><View style={styles.recordBody}><View style={styles.cardHeader}><Text style={styles.ticketNumber}>{item.ticket_number}</Text><StatusBadge value={item.status}/></View><Text style={styles.cardTitle}>{item.subject}</Text><Text style={styles.muted}>{t('Priority')}: {t(label(item.priority))}</Text></View><View style={styles.recordFooter}><Text style={styles.footerText}>{t('Created')}: {t(dateLabel(item.created_at))}</Text></View></View>)}
        {sectionUncertain(data.tickets,data.sectionAvailability?.tickets)?<UnavailableRecords retry={load}/>:!tickets.length?<EmptyState title={data.tickets.length?'No matching tickets':'No recent tickets available'} message={data.tickets.length?'Try another search or select All.':'You can create a support ticket using the form above.'}/>:null}
      </>}</>:null}
    </ScrollView>
    <View style={styles.bottomNav}>{([['home','home','Home'],['ping','network','Connection'],['history','billing','Bills'],['support','support','Support']] as const).map(([key,icon,title])=><Pressable accessibilityRole="tab" accessibilityState={{selected:tab===key}} accessibilityLabel={t(title)} key={key} onPress={()=>setTab(key)} style={styles.navItem}><AppIcon name={icon} size={23} color={tab===key?'#496f9d':'#9198a3'}/><Text style={[styles.navLabel,tab===key&&styles.navSelected]}>{t(title)}</Text>{tab===key?<View style={styles.navMarker}/>:null}</Pressable>)}</View>
  </SafeAreaView>;
}
const styles=StyleSheet.create({
  safe:{flex:1,backgroundColor:'#fff'},
  center:{flex:1,alignItems:'center',justifyContent:'center',gap:12,backgroundColor:'#fff',padding:24},
  page:{padding:16,paddingBottom:32,maxWidth:720,width:'100%',alignSelf:'center',gap:12},
  loading:{paddingVertical:40,alignItems:'center',gap:12},
  title:{fontSize:22,fontWeight:'800',color:'#294153'},
  link:{color:'#496f9d',fontSize:13,fontWeight:'700',paddingVertical:8},
  hero:{backgroundColor:'#496f9d',paddingHorizontal:20,paddingTop:8,paddingBottom:22,borderBottomLeftRadius:24,borderBottomRightRadius:24},
  heroTop:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
  brandPanel:{backgroundColor:'#fff',borderRadius:10,paddingHorizontal:9,paddingVertical:3},
  brandLogo:{width:82,height:62},
  headerActions:{flexDirection:'row',alignItems:'center',gap:6},
  headerButton:{paddingVertical:10,paddingHorizontal:10,borderRadius:20,backgroundColor:'#5c7fa9',flexDirection:'row',alignItems:'center',gap:5,minHeight:40},
  headerButtonText:{color:'#fff',fontSize:12,fontWeight:'700'},
  heroRow:{flexDirection:'row',alignItems:'center',gap:12,marginTop:14},
  avatar:{width:48,height:48,borderRadius:24,backgroundColor:'#e0e9f2',alignItems:'center',justifyContent:'center'},
  avatarText:{fontSize:18,fontWeight:'800',color:'#496f9d'},
  heroIdentity:{flex:1,minWidth:0},
  heroName:{fontSize:21,color:'#fff',fontWeight:'800'},
  heroMeta:{color:'#e0eaf6',fontSize:12,marginTop:5},
  refresh:{width:42,height:42,alignItems:'center',justifyContent:'center',borderRadius:21,backgroundColor:'#5c7fa9'},
  refreshText:{color:'#fff',fontSize:27,fontWeight:'600'},
  heroStatusRow:{flexDirection:'row',alignItems:'center',gap:7,marginTop:16,flexWrap:'wrap'},
  statusDot:{width:7,height:7,borderRadius:4},
  onlineDot:{backgroundColor:'#a8e0ae'},offlineDot:{backgroundColor:'#ffd49b'},unknownDot:{backgroundColor:'#dce5f0'},
  heroStatus:{color:'#fff',fontSize:12,fontWeight:'700'},
  heroRole:{color:'#dce7f3',fontSize:12,marginLeft:'auto'},
  sectionHeader:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:10,marginTop:4,flexWrap:'wrap'},
  heading:{fontSize:17,fontWeight:'800',color:'#294153',marginTop:6},
  sectionHint:{fontSize:11,color:'#7c8594'},
  actions:{flexDirection:'row',gap:10},
  action:{flex:1,alignItems:'center',backgroundColor:'#f5f6fa',borderRadius:18,padding:14,gap:8},
  actionIconWrap:{width:38,height:38,borderRadius:12,backgroundColor:'#e3ecf5',alignItems:'center',justifyContent:'center'},
  actionIcon:{fontSize:25,color:'#496f9d'},
  actionText:{fontSize:12,fontWeight:'700',color:'#344b5e',textAlign:'center'},
  recordCard:{backgroundColor:'#f5f6fa',borderRadius:20,overflow:'hidden'},
  recordBody:{padding:17,gap:10},
  recordFooter:{backgroundColor:'#dce8ef',paddingHorizontal:17,paddingVertical:12,flexDirection:'row',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8},
  footerText:{fontSize:12,color:'#667b8b'},
  footerValue:{fontSize:12,fontWeight:'700',color:'#344b5e',flexShrink:1},
  card:{backgroundColor:'#f5f6fa',padding:17,borderRadius:20,gap:10},
  cardHeader:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8},
  cardTitle:{fontSize:15,fontWeight:'700',color:'#344b5e',flexShrink:1},
  cardEyebrow:{fontSize:10,fontWeight:'800',color:'#7a8795',letterSpacing:1.2},
  packageName:{fontSize:22,fontWeight:'800',color:'#294153'},
  packageSpeed:{fontSize:14,fontWeight:'700',color:'#496f9d'},
  badge:{alignSelf:'flex-start',borderRadius:16,paddingHorizontal:11,paddingVertical:6},
  badgeSuccess:{backgroundColor:'#e1efdf'},badgeWarning:{backgroundColor:'#fff0db'},badgeNeutral:{backgroundColor:'#e1e9f2'},
  badgeText:{fontSize:11,fontWeight:'700',color:'#344b5e'},
  detailRow:{flexDirection:'row',justifyContent:'space-between',gap:16},
  detailLabel:{fontSize:12,color:'#7c8594',flex:1},
  detailValue:{fontSize:13,color:'#344b5e',fontWeight:'600',flex:2,textAlign:'right'},
  stats:{flexDirection:'row',gap:12},
  stat:{flex:1,backgroundColor:'#f5f6fa',borderRadius:18,padding:17,gap:9},
  statLabel:{fontSize:12,color:'#7c8594'},
  statValue:{fontSize:18,fontWeight:'800',color:'#496f9d'},
  textStrong:{fontSize:14,fontWeight:'700',color:'#344b5e'},
  muted:{fontSize:12,lineHeight:19,color:'#74818e'},
  usageRow:{paddingVertical:10,borderBottomWidth:1,borderBottomColor:'#e6eaf1',gap:9},
  usageDate:{fontSize:12,fontWeight:'700',color:'#344b5e'},
  usageMetrics:{flexDirection:'row',gap:16},usageMetric:{flex:1,gap:3},
  amount:{fontSize:19,fontWeight:'800',color:'#294153'},
  search:{minHeight:48,borderRadius:25,borderWidth:1,borderColor:'#d2dae2',paddingHorizontal:18,paddingVertical:12,fontSize:13,color:'#344b5e',backgroundColor:'#fff'},
  chips:{flexDirection:'row',gap:8,paddingVertical:3},
  chip:{backgroundColor:'#f5f6fa',paddingHorizontal:17,paddingVertical:10,borderRadius:22,minHeight:40,justifyContent:'center'},
  chipSelected:{backgroundColor:'#dce8ef'},chipText:{fontSize:13,color:'#6f7b88'},chipSelectedText:{fontWeight:'700',color:'#344b5e'},
  results:{fontSize:12,color:'#7c8594',marginVertical:2},
  empty:{padding:18,backgroundColor:'#f5f6fa',borderRadius:17,gap:5},
  emptyTitle:{fontSize:14,fontWeight:'700',color:'#536777'},
  infoCard:{backgroundColor:'#edf3f8',padding:14,borderRadius:14},
  inputLabel:{fontSize:12,fontWeight:'700',color:'#536777',marginTop:3},
  input:{borderWidth:1,borderColor:'#d2dae2',borderRadius:12,padding:13,fontSize:14,color:'#344b5e',backgroundColor:'#fff',minHeight:48},
  descriptionInput:{height:116,textAlignVertical:'top'},
  button:{backgroundColor:'#496f9d',borderRadius:13,padding:15,minHeight:49,alignItems:'center',justifyContent:'center',flexDirection:'row',gap:10,marginTop:4},
  buttonDisabled:{opacity:.6},buttonText:{color:'#fff',fontWeight:'800',fontSize:14},
  noticeText:{color:'#344b5e',fontSize:13,lineHeight:19},
  ticketNumber:{fontSize:12,fontWeight:'700',color:'#496f9d'},
  errorCard:{backgroundColor:'#fff1ed',padding:16,borderRadius:15,gap:4},error:{color:'#a33b2c',fontSize:13,lineHeight:19},
  bottomNav:{flexDirection:'row',backgroundColor:'#f7f8fb',borderTopWidth:1,borderTopColor:'#e7eaf0',paddingTop:11,paddingBottom:8},
  navItem:{flex:1,alignItems:'center',gap:3,minHeight:54,paddingHorizontal:2},
  navIcon:{fontSize:23,color:'#9198a3'},navLabel:{fontSize:11,color:'#7c8594',fontWeight:'600'},navSelected:{color:'#496f9d',fontWeight:'800'},
  navMarker:{height:3,width:18,borderRadius:2,backgroundColor:'#496f9d',marginTop:3},
});
