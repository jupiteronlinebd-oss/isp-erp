import { useCallback, useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/auth/auth-context';
import { apiRequest, ERP_ORIGIN } from '@/lib/api';
import { STAFF_MODULES as sections, canOpenStaffModule, hasStaffPermission, isStaffAdministrator, type StaffModuleKey } from '@/lib/staff-modules';
import { dashboardNumber, emptyDashboard, invoiceStatusCounts, loadStaffDashboard } from '@/lib/staff-dashboard';
import { useMobileLanguage } from '@/lib/mobile-language';
import { useMobileMenu } from '@/components/mobile-menu-provider';
import { branchPopTitle, menuLabel, visibleNativeMenu } from '@/lib/mobile-menu';
import { AppIcon, type AppIconName } from '@/components/app-icon';
import { BrandLogo, useMobileBrand } from '@/components/brand';
import { MobileShell } from '@/components/mobile-shell';
import { InstallPwaButton } from '@/components/install-pwa';
import { PasswordRecovery } from '@/components/password-recovery';

const bn: Record<string,string> = {
  'Home':'হোম','Welcome back':'আবার স্বাগতম','Your ISP, in your hands.':'আপনার আইএসপি এখন হাতের মুঠোয়।','Sign in to your account':'আপনার অ্যাকাউন্টে লগ ইন করুন',
  'Client code / User name':'ক্লায়েন্ট কোড / ইউজার নেম','Password':'পাসওয়ার্ড','Log in':'লগ ইন','Signing in…':'লগ ইন হচ্ছে…','Show password':'পাসওয়ার্ড দেখুন','Hide password':'পাসওয়ার্ড লুকান',
  'Identity is required':'লগইন আইডি বা ক্লায়েন্ট কোড লিখুন','Password is required':'পাসওয়ার্ড লিখুন','Staff password recovery':'স্টাফ পাসওয়ার্ড পুনরুদ্ধার',
  'Customers: contact your ISP support to reset your portal password.':'গ্রাহক হলে পোর্টাল পাসওয়ার্ড পুনরায় সেট করতে আপনার আইএসপির অনুমোদিত সহায়তায় যোগাযোগ করুন।',
  'One secure login for staff and customers':'স্টাফ ও গ্রাহকের জন্য একটি নিরাপদ লগইন','Location permission is required to sign in.':'লগইন করতে লোকেশনের অনুমতি প্রয়োজন।',
  'Restoring your secure session…':'আপনার নিরাপদ সেশন যাচাই হচ্ছে…','Verified account':'যাচাইকৃত অ্যাকাউন্ট','Quick actions':'দ্রুত কাজ','Clients':'গ্রাহক','Billing':'বিলিং','Collection':'আদায়','Support':'সাপোর্ট','Attendance':'হাজিরা','Network':'নেটওয়ার্ক',
  'Billing & collections':'বিলিং ও আদায়','Support tickets':'সাপোর্ট টিকিট','Network monitoring':'নেটওয়ার্ক মনিটরিং','Attendance & field work':'হাজিরা ও মাঠের কাজ','Branch / POP':'ব্রাঞ্চ / পপ','Reports':'রিপোর্ট','BTRC Reports':'বিটিআরসি রিপোর্ট','OLT Monitoring':'ওএলটি মনিটরিং','Network Accounting':'নেটওয়ার্ক অ্যাকাউন্টিং','Payment Settings':'পেমেন্ট সেটিংস',
  'Open module →':'মডিউল খুলুন →','Search clients by name, code or phone':'নাম, কোড বা ফোন দিয়ে গ্রাহক খুঁজুন','Search':'খুঁজুন','Account overview':'অ্যাকাউন্টের সারসংক্ষেপ','Total clients':'মোট গ্রাহক','Active clients':'সক্রিয় গ্রাহক','Invoices':'ইনভয়েস','Unpaid invoices':'অপরিশোধিত ইনভয়েস',
  'Today’s completed collections':'আজকের সম্পন্ন আদায়','Dhaka date · completed payments only':'ঢাকার তারিখ অনুযায়ী · শুধু সম্পন্ন পেমেন্ট','transactions':'লেনদেন','View collections':'আদায়ের তালিকা','Invoice status':'ইনভয়েসের অবস্থা','Loaded invoices (up to 500)':'লোড হওয়া ইনভয়েস (সর্বোচ্চ ৫০০টি)',
  'Paid':'পরিশোধিত','Unpaid':'অপরিশোধিত','Partial':'আংশিক','Overdue':'মেয়াদোত্তীর্ণ','Cancelled':'বাতিল','Unknown':'অজানা','No invoice records available.':'কোনো ইনভয়েস রেকর্ড পাওয়া যায়নি।',
  'Recent support queue':'সাম্প্রতিক সাপোর্ট তালিকা','Up to 100 accessible tickets · priority first':'অনুমতিপ্রাপ্ত সর্বোচ্চ ১০০টি টিকিট · অগ্রাধিকার অনুযায়ী','Open / pending':'খোলা / অপেক্ষমান','Resolved / closed':'সমাধান / বন্ধ','No support tickets available.':'কোনো সাপোর্ট টিকিট নেই।','View all':'সব দেখুন',
  'Some information could not be loaded. Pull down or tap refresh to retry.':'কিছু তথ্য আনা যায়নি। নিচে টানুন অথবা রিফ্রেশ করে আবার চেষ্টা করুন।','Refresh':'রিফ্রেশ','Checked':'যাচাই','Your permitted ERP modules are below.':'আপনার অনুমতিপ্রাপ্ত ERP মডিউলগুলো নিচে রয়েছে।','No modules assigned. Contact your ERP administrator.':'কোনো মডিউলের অনুমতি নেই। ERP প্রশাসকের সঙ্গে যোগাযোগ করুন।',
};

export default function HomeScreen() {
  const { identity, loading, login, error: authError } = useAuth();
  const { language, setLanguage } = useMobileLanguage();
  const {brand}=useMobileBrand();
  const companyName=brand?.companyName || 'ISP ERP';
  const {config: menuConfig, refresh:refreshMenu}=useMobileMenu();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const loginInFlight = useRef(false);
  const [showPassword, setShowPassword] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [dashboardResult, setDashboardResult] = useState<{owner:typeof identity;snapshot:ReturnType<typeof emptyDashboard>} | null>(null);
  const dashboard = dashboardResult?.owner === identity ? dashboardResult.snapshot : emptyDashboard();
  const [refreshing, setRefreshing] = useState(false);
  const requestSequence = useRef(0);
  const t = (value:string) => language === 'bn' ? bn[value] || value : value;
  const number = (value:unknown, currency=false) => {
    const amount=dashboardNumber(value);
    return amount === null ? '—' : `${currency ? '৳ ' : ''}${amount.toLocaleString(language === 'bn' ? 'bn-BD' : 'en-BD', {maximumFractionDigits:currency ? 2 : 0})}`;
  };
  useEffect(()=>{if(identity?.kind==='client')router.replace('/client');},[identity?.kind]);
  const refresh = useCallback(async () => {
    if (identity?.kind !== 'staff') return;
    const requestId = ++requestSequence.current;
    setRefreshing(true);
    const result = await loadStaffDashboard(identity, path => apiRequest(path));
    void refreshMenu();
    if (requestId !== requestSequence.current) return;
    setDashboardResult({owner:identity,snapshot:result});
    setRefreshing(false);
  },[identity,refreshMenu]);
  const invalidateRequests = useCallback(() => { requestSequence.current++; },[]);
  useEffect(() => {
    const timer = setTimeout(() => { void refresh(); },0);
    return () => { clearTimeout(timer); invalidateRequests(); };
  },[refresh,invalidateRequests]);
  const openModule=(key:StaffModuleKey)=>{
    const item=sections.find(section=>section.key===key);
    if(!item || !canOpenStaffModule(identity,item))return;
    if(key==='hrm'){router.push('/attendance');return;}
    router.push({pathname:'/operations',params:{module:key,language}});
  };
  const openPasswordRecovery=()=>{if(!loginInFlight.current&&!busy)setRecoveryOpen(true);};
  const openAlternativeRecovery=()=>{if(!ERP_ORIGIN){setMessage('ERP installation is not configured.');return;}const target=`${ERP_ORIGIN}/forgot-password`;if(Platform.OS==='web'&&typeof window!=='undefined')window.location.assign(target);else void Linking.openURL(target).catch(()=>setMessage(language==='bn'?'রিকভারি পেজ খোলা যায়নি।':'Unable to open the recovery page.'));setRecoveryOpen(false);};
  const submit=async()=>{
    if(loginInFlight.current || busy)return;
    setMessage('');
    if(!identifier.trim()){setMessage(t('Identity is required'));return;}
    if(!password){setMessage(t('Password is required'));return;}
    loginInFlight.current=true;setBusy(true);
    try{await login({identifier:identifier.trim(),password});setPassword('');}
    catch(error){setMessage(error instanceof Error?error.message:'Unable to connect.');}
    finally{loginInFlight.current=false;setBusy(false);}
  };
  if(loading || identity?.kind === 'client')return <SafeAreaView style={styles.startup}><StatusBar style="dark"/><BrandLogo style={styles.startupLogo}/><ActivityIndicator color="#496f9d" style={{marginTop:26}}/><Text style={styles.startupText}>{t('Restoring your secure session…')}</Text></SafeAreaView>;

  if(identity?.kind === 'staff') {
    const can=(permission:string)=>isStaffAdministrator(identity)||hasStaffPermission(identity,permission);
    const menuItems=visibleNativeMenu(identity,menuConfig);
    const stats=dashboard.counts;
    const chart=invoiceStatusCounts(dashboard.invoices);
    const tickets=dashboard.tickets;
    const openTickets=tickets?.filter(item=>['open','pending','in_progress'].includes(String(item.status))).length;
    const doneTickets=tickets?.filter(item=>['resolved','closed'].includes(String(item.status))).length;
    const shortcuts: {id:string;label:string;icon:AppIconName;action():void}[] = [];
    for(const item of menuItems){
      if(item.key==='collection'){
        if(can('payments.view'))shortcuts.push({id:'collection',label:menuConfig?.customNav ? menuLabel(item,language,t('Collection')) : t('Collection'),icon:'collection',
          action:()=>router.push({pathname:'/operations',params:{module:'billing',tab:'payments',language}})});
        continue;
      }
      const module=sections.find(section=>section.key===item.key);
      if(!module || !canOpenStaffModule(identity,module))continue;
      const fallback=module.key==='hrm'?'Attendance':module.key==='billing'?'Billing':module.key==='support'?'Support':module.key==='network'?'Network':module.label;
      const fallbackLabel=module.key==='branches'?branchPopTitle(menuConfig,t):t(fallback);
      shortcuts.push({id:module.key,label:menuConfig?.customNav ? menuLabel(item,language,fallbackLabel) : fallbackLabel,icon:module.key,
        action:()=>openModule(module.key)});
    }
    const cards = [
      {show:can('customers.view'),label:'Total clients',value:stats?.customers,icon:'customers' as const,key:'customers' as const},
      {show:can('customers.view'),label:'Active clients',value:stats?.activeCustomers,icon:'network' as const,key:'customers' as const},
      {show:can('billing.view'),label:'Invoices',value:stats?.invoices,icon:'billing' as const,key:'billing' as const},
      {show:can('billing.view'),label:'Unpaid invoices',value:stats?.unpaidInvoices,icon:'collection' as const,key:'billing' as const},
    ].filter(item=>item.show);
    return <MobileShell title={companyName} subtitle={t('Home')} activeTab="home"><ScrollView contentContainerStyle={styles.page} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={()=>void refresh()} tintColor="#496f9d"/>} keyboardShouldPersistTaps="handled">
      <View style={styles.welcomeCard}><View style={styles.avatar}><Text style={styles.avatarText}>{identity.name.trim().slice(0,1).toUpperCase()}</Text></View><View style={styles.welcomeInfo}><Text style={styles.eyebrow}>{t('Welcome back')}</Text><Text style={styles.personName} numberOfLines={2}>{identity.name}</Text><Text style={styles.role}>{identity.role} · {t('Verified account')}</Text></View><Pressable accessibilityRole="button" accessibilityLabel={language==='bn'?'অ্যাকাউন্ট':'Account'} onPress={()=>router.push('/account')} style={styles.accountButton}><AppIcon name="person" size={30}/></Pressable></View>
      {can('customers.view') && <View style={styles.searchBox}><AppIcon name="search" size={22}/><TextInput value={search} onChangeText={setSearch} placeholder={t('Search clients by name, code or phone')} placeholderTextColor="#8793a1" accessibilityLabel={t('Search clients by name, code or phone')} returnKeyType="search" maxLength={100} style={styles.searchInput} onSubmitEditing={()=>router.push({pathname:'/operations',params:{module:'customers',q:search.trim(),language}})}/><Pressable accessibilityRole="button" accessibilityLabel={t('Search')} onPress={()=>router.push({pathname:'/operations',params:{module:'customers',q:search.trim(),language}})} style={styles.searchAction}><AppIcon name="arrow" color="#fff" size={22}/></Pressable></View>}
      <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>{t('Quick actions')}</Text><Pressable onPress={()=>void refresh()} accessibilityRole="button" accessibilityLabel={t('Refresh')} style={styles.refreshButton}>{refreshing?<ActivityIndicator size="small" color="#496f9d"/>:<AppIcon name="refresh" size={21}/>}</Pressable></View>
      <View style={styles.shortcuts}>{shortcuts.map(item=><Pressable key={item.id} onPress={item.action} accessibilityRole="button" accessibilityLabel={item.label} accessibilityHint={t('Open module →')} style={styles.shortcut}><View style={styles.shortcutIcon}><AppIcon name={item.icon} size={26}/></View><Text numberOfLines={2} style={styles.shortcutLabel}>{item.label}</Text></Pressable>)}</View>
      {!shortcuts.length && <Text style={styles.empty}>{t('No modules assigned. Contact your ERP administrator.')}</Text>}
      {!!dashboard.errors.length && <Text accessibilityRole="alert" style={styles.errorBanner}>{t('Some information could not be loaded. Pull down or tap refresh to retry.')}</Text>}
      {cards.length>0 && can('dashboard.view') && <><Text style={styles.sectionTitle}>{t('Account overview')}</Text><View style={styles.metricGrid}>{cards.map(card=><Pressable key={card.label} onPress={()=>openModule(card.key)} accessibilityRole="button" style={styles.metric}><AppIcon name={card.icon} size={21}/><Text style={styles.metricValue}>{number(card.value)}</Text><Text style={styles.metricLabel}>{t(card.label)}</Text></Pressable>)}</View></>}
      {can('payments.view') && <Pressable onPress={()=>router.push({pathname:'/operations',params:{module:'billing',tab:'payments',language}})} accessibilityRole="button" style={styles.collectionCard}><View style={styles.collectionTop}><View style={styles.collectionIcon}><AppIcon name="collection" color="#fff" size={28}/></View><View style={{flex:1}}><Text style={styles.collectionLabel}>{t('Today’s completed collections')}</Text><Text style={styles.collectionAmount}>{number(dashboard.collections?.collected,true)}</Text></View><AppIcon name="arrow" color="#fff"/></View><View style={styles.collectionFooter}><Text style={styles.collectionMeta}>{number(dashboard.collections?.transactions)} {t('transactions')}</Text><Text style={styles.collectionMeta}>{t('View collections')} →</Text></View><Text style={styles.collectionHint}>{t('Dhaka date · completed payments only')}</Text></Pressable>}
      {can('billing.view') && <View style={styles.panel}><View style={styles.panelHeading}><View><Text style={styles.panelTitle}>{t('Invoice status')}</Text><Text style={styles.caption}>{t('Loaded invoices (up to 500)')}</Text></View><Pressable accessibilityRole="button" onPress={()=>openModule('billing')} style={styles.textButton}><Text style={styles.linkText}>{t('View all')}</Text></Pressable></View>{chart && dashboard.invoices?.length ? Object.entries(chart).filter(([,count])=>count>0).map(([status,count])=>{const label=status[0].toUpperCase()+status.slice(1);const total=dashboard.invoices!.length;return <View key={status} style={styles.chartRow} accessibilityLabel={`${t(label)} ${count} / ${total}`}><Text style={styles.chartLabel}>{t(label)}</Text><View style={styles.chartTrack}><View style={[styles.chartFill,{width:`${count/total*100}%`,backgroundColor:status==='paid'?'#41958c':status==='overdue'?'#cf7354':status==='partial'?'#8a69b0':'#6a92bb'}]}/></View><Text style={styles.chartNumber}>{number(count)}</Text></View>}) : <Text style={styles.empty}>{chart?t('No invoice records available.'):'—'}</Text>}</View>}
      {can('customers.view') && <View style={styles.panel}><View style={styles.panelHeading}><View style={{flex:1}}><Text style={styles.panelTitle}>{t('Recent support queue')}</Text><Text style={styles.caption}>{t('Up to 100 accessible tickets · priority first')}</Text></View><Pressable accessibilityRole="button" onPress={()=>openModule('support')} style={styles.textButton}><Text style={styles.linkText}>{t('View all')}</Text></Pressable></View><View style={styles.ticketSummary}><View style={styles.ticketMetric}><Text style={styles.ticketCount}>{number(openTickets)}</Text><Text style={styles.caption}>{t('Open / pending')}</Text></View><View style={styles.ticketMetric}><Text style={[styles.ticketCount,{color:'#398578'}]}>{number(doneTickets)}</Text><Text style={styles.caption}>{t('Resolved / closed')}</Text></View></View>{tickets?.slice(0,3).map((ticket,index)=><Pressable key={String(ticket.id??index)} onPress={()=>openModule('support')} accessibilityRole="button" style={styles.ticketRow}><AppIcon name="support" size={20}/><View style={{flex:1}}><Text style={styles.ticketSubject} numberOfLines={1}>{String(ticket.subject||'—')}</Text><Text style={styles.caption}>{String(ticket.customer_name||'—')}</Text></View><Text style={styles.ticketStatus}>{String(ticket.status||'—').replaceAll('_',' ')}</Text></Pressable>)}{tickets?.length===0 && <Text style={styles.empty}>{t('No support tickets available.')}</Text>}</View>}
      <View style={styles.footer}><BrandLogo style={styles.footerLogo}/><Text style={styles.checked}>{dashboard.refreshedAt ? `${t('Checked')} ${new Date(dashboard.refreshedAt).toLocaleTimeString(language==='bn'?'bn-BD':'en-BD',{hour:'2-digit',minute:'2-digit'})}` : t('Your permitted ERP modules are below.')}</Text></View><InstallPwaButton/>
    </ScrollView></MobileShell>;
  }

  return <SafeAreaView style={styles.loginSafe}><StatusBar style="dark"/><KeyboardAvoidingView style={{flex:1}} behavior={Platform.OS==='ios'?'padding':undefined}><ScrollView contentContainerStyle={styles.loginPage} keyboardShouldPersistTaps="handled">
    <Pressable accessibilityRole="button" accessibilityLabel={language==='en'?'বাংলা ভাষা':'English language'} onPress={()=>setLanguage(language==='en'?'bn':'en')} style={styles.languageButton}><Text style={styles.languageText}>{language==='en'?'বাংলা':'EN'}</Text></Pressable>
    <View style={styles.loginBrand}><BrandLogo style={styles.loginLogo}/><Text style={styles.productName}>{companyName}</Text><Text style={styles.loginTagline}>{brand?.tagline[language] || t('Your ISP, in your hands.')}</Text></View>
    <View style={styles.loginForm}><Text style={styles.loginTitle}>{t('Welcome back')}</Text><Text style={styles.loginSubtitle}>{t('Sign in to your account')}</Text>
      <Text style={styles.fieldLabel}>{language==='bn'?'ইউজার আইডি':'User ID'}</Text><TextInput value={identifier} onChangeText={setIdentifier} placeholder={language==='bn'?'ইউজার আইডি':'User ID'} placeholderTextColor="#8a96a5" autoCapitalize="none" autoCorrect={false} autoComplete="username" maxLength={254} accessibilityLabel={language==='bn'?'ইউজার আইডি':'User ID'} style={styles.input}/>
      <Text style={styles.fieldLabel}>{t('Password')}</Text><View style={styles.passwordRow}><TextInput value={password} onChangeText={setPassword} placeholder={t('Password')} placeholderTextColor="#8a96a5" secureTextEntry={!showPassword} autoCapitalize="none" autoComplete="current-password" maxLength={256} onSubmitEditing={()=>void submit()} accessibilityLabel={t('Password')} style={styles.passwordInput}/><Pressable accessibilityRole="button" accessibilityLabel={t(showPassword?'Hide password':'Show password')} onPress={()=>setShowPassword(!showPassword)} style={styles.eyeButton}><AppIcon name={showPassword?'eyeOff':'eye'} size={22}/></Pressable></View>
      <Pressable onPress={openPasswordRecovery} disabled={busy} accessibilityRole="button" style={styles.recoveryButton}><Text style={styles.linkText}>{language==='bn'?'পাসওয়ার্ড ভুলে গেছেন?':'Forgot password?'}</Text></Pressable>
      {!!(message || authError) && <Text accessibilityRole="alert" style={styles.loginError}>{message||authError}</Text>}
      <Pressable onPress={()=>void submit()} disabled={busy} accessibilityRole="button" style={[styles.loginButton,busy&&{opacity:.7}]}>{busy?<ActivityIndicator color="#fff"/>:<AppIcon name="lock" size={21} color="#fff"/>}<Text style={styles.loginButtonText}>{t(busy?'Signing in…':'Log in')}</Text></Pressable>
      <Text style={styles.locationHint}>{t('Location permission is required to sign in.')}</Text><Text style={styles.customerHelp}>{t('Customers: contact your ISP support to reset your portal password.')}</Text>
    </View>
    <View style={styles.loginFeatures}>{(['customers','billing','network','support'] as const).map((icon,index)=><View key={icon} style={styles.loginFeature}><AppIcon name={icon} size={21}/><Text style={styles.featureLabel}>{t(['Clients','Billing','Network','Support'][index])}</Text></View>)}</View>
    <Text style={styles.secureText}>{t('One secure login for staff and customers')}</Text><InstallPwaButton/>
  </ScrollView></KeyboardAvoidingView>{recoveryOpen && <PasswordRecovery language={language} onClose={()=>setRecoveryOpen(false)} onAlternativeRecovery={openAlternativeRecovery}/>}</SafeAreaView>;
}

const styles=StyleSheet.create({
  startup:{flex:1,alignItems:'center',justifyContent:'center',backgroundColor:'#fff'},startupLogo:{width:230,height:176},startupText:{fontSize:12,color:'#7c8b9b',marginTop:12},page:{padding:16,paddingBottom:24,maxWidth:760,width:'100%',alignSelf:'center',gap:16},welcomeCard:{flexDirection:'row',alignItems:'center',gap:12,padding:16,backgroundColor:'#fff',borderRadius:20},avatar:{width:50,height:50,borderRadius:25,backgroundColor:'#e6eef8',alignItems:'center',justifyContent:'center'},avatarText:{fontSize:22,fontWeight:'800',color:'#496f9d'},welcomeInfo:{flex:1},eyebrow:{fontSize:11,color:'#8190a1'},personName:{fontSize:19,fontWeight:'800',color:'#233b58',marginVertical:3},role:{fontSize:11,color:'#5d7b84'},accountButton:{minHeight:44,minWidth:40,alignItems:'center',justifyContent:'center'},searchBox:{flexDirection:'row',alignItems:'center',gap:9,paddingLeft:14,backgroundColor:'#fff',borderWidth:1,borderColor:'#e0e7ee',borderRadius:15,minHeight:50},searchInput:{flex:1,minHeight:48,fontSize:12,color:'#263d57'},searchAction:{margin:5,width:38,height:38,borderRadius:11,backgroundColor:'#496f9d',alignItems:'center',justifyContent:'center'},sectionHeading:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginBottom:-8},sectionTitle:{fontSize:17,fontWeight:'800',color:'#263d57'},refreshButton:{width:44,height:40,alignItems:'center',justifyContent:'center'},shortcuts:{flexDirection:'row',flexWrap:'wrap',backgroundColor:'#fff',paddingHorizontal:6,paddingVertical:12,borderRadius:20,rowGap:12},shortcut:{width:'25%',alignItems:'center',paddingHorizontal:3,minHeight:82,gap:8},shortcutIcon:{width:44,height:44,borderRadius:14,alignItems:'center',justifyContent:'center',backgroundColor:'#eef3fa'},shortcutLabel:{fontSize:10,fontWeight:'700',color:'#4b607a',textAlign:'center',lineHeight:14},empty:{fontSize:13,color:'#8290a1',paddingVertical:20,textAlign:'center'},errorBanner:{color:'#a45633',backgroundColor:'#fff0e5',padding:14,borderRadius:14,fontSize:12,lineHeight:18},metricGrid:{flexDirection:'row',flexWrap:'wrap',gap:10},metric:{width:'48%',flexGrow:1,padding:16,borderRadius:18,backgroundColor:'#fff',borderWidth:1,borderColor:'#e8edf4',minHeight:112},metricValue:{fontSize:27,fontWeight:'800',color:'#2d4665',marginTop:7},metricLabel:{fontSize:12,color:'#7d8a9a',marginTop:3},collectionCard:{backgroundColor:'#496f9d',borderRadius:21,padding:18},collectionTop:{flexDirection:'row',alignItems:'center',gap:12},collectionIcon:{width:46,height:46,borderRadius:15,backgroundColor:'#ffffff22',alignItems:'center',justifyContent:'center'},collectionLabel:{fontSize:12,color:'#e3edf8'},collectionAmount:{fontSize:28,fontWeight:'800',color:'#fff',marginTop:5},collectionFooter:{flexDirection:'row',justifyContent:'space-between',gap:8,paddingTop:14,marginTop:15,borderTopWidth:1,borderTopColor:'#ffffff33'},collectionMeta:{fontSize:12,fontWeight:'600',color:'#fff'},collectionHint:{fontSize:10,color:'#dce8f4',marginTop:10},panel:{backgroundColor:'#fff',borderRadius:21,padding:18},panelHeading:{flexDirection:'row',alignItems:'center',gap:10,justifyContent:'space-between',marginBottom:15},panelTitle:{fontSize:15,fontWeight:'800',color:'#2a405c'},caption:{fontSize:11,lineHeight:17,color:'#8390a0',marginTop:3},textButton:{minHeight:44,justifyContent:'center',paddingLeft:8},linkText:{fontSize:12,fontWeight:'700',color:'#496f9d'},chartRow:{flexDirection:'row',alignItems:'center',gap:10,marginTop:12},chartLabel:{width:78,fontSize:11,color:'#687d91'},chartTrack:{height:11,flex:1,borderRadius:6,backgroundColor:'#eff3f8',overflow:'hidden'},chartFill:{height:'100%',borderRadius:6},chartNumber:{width:32,textAlign:'right',fontSize:12,fontWeight:'700',color:'#425b74'},ticketSummary:{flexDirection:'row',backgroundColor:'#f5f7fb',borderRadius:15,marginBottom:10},ticketMetric:{flex:1,padding:14,alignItems:'center'},ticketCount:{fontSize:25,fontWeight:'800',color:'#547dad'},ticketRow:{flexDirection:'row',gap:10,alignItems:'center',paddingVertical:13,borderTopWidth:1,borderTopColor:'#f0f3f7'},ticketSubject:{fontSize:12,fontWeight:'700',color:'#3a526d'},ticketStatus:{fontSize:10,color:'#54758b',maxWidth:75,textTransform:'capitalize'},footer:{alignItems:'center',gap:7,marginTop:4},footerLogo:{width:100,height:77},checked:{fontSize:10,color:'#8d99a7'},loginSafe:{flex:1,backgroundColor:'#fff'},loginPage:{flexGrow:1,paddingHorizontal:27,paddingTop:12,paddingBottom:26,maxWidth:490,width:'100%',alignSelf:'center'},languageButton:{alignSelf:'flex-end',paddingHorizontal:14,minHeight:40,justifyContent:'center',backgroundColor:'#f0f4fa',borderRadius:20},languageText:{fontSize:12,fontWeight:'800',color:'#496f9d'},loginBrand:{alignItems:'center',marginTop:9,marginBottom:25},loginLogo:{width:180,height:138},productName:{fontSize:12,fontWeight:'800',letterSpacing:2,color:'#496f9d',marginTop:13},loginTagline:{fontSize:12,color:'#8391a0',marginTop:6},loginForm:{gap:0},loginTitle:{fontSize:27,fontWeight:'800',color:'#223b58'},loginSubtitle:{fontSize:13,color:'#8190a1',marginTop:7,marginBottom:24},fieldLabel:{fontSize:12,fontWeight:'700',color:'#51667f',marginBottom:8},input:{minHeight:52,borderWidth:1,borderColor:'#dce4ed',backgroundColor:'#f8fafd',borderRadius:13,paddingHorizontal:15,fontSize:14,color:'#263e58',marginBottom:17},passwordRow:{minHeight:52,borderWidth:1,borderColor:'#dce4ed',backgroundColor:'#f8fafd',borderRadius:13,flexDirection:'row',alignItems:'center'},passwordInput:{minHeight:52,flex:1,paddingHorizontal:15,fontSize:14,color:'#263e58'},eyeButton:{width:48,height:48,alignItems:'center',justifyContent:'center'},recoveryButton:{alignSelf:'flex-end',minHeight:43,justifyContent:'center'},loginError:{fontSize:12,color:'#ba3343',lineHeight:18,backgroundColor:'#fff1f2',padding:12,borderRadius:10,marginBottom:12},loginButton:{minHeight:53,backgroundColor:'#496f9d',borderRadius:14,alignItems:'center',justifyContent:'center',flexDirection:'row',gap:10,marginTop:5},loginButtonText:{fontSize:16,fontWeight:'800',color:'#fff'},locationHint:{fontSize:11,color:'#8794a3',textAlign:'center',marginTop:13},customerHelp:{fontSize:10,lineHeight:16,color:'#8f9ba8',textAlign:'center',marginTop:8},loginFeatures:{flexDirection:'row',paddingVertical:18,marginTop:22,backgroundColor:'#f6f8fc',borderRadius:17},loginFeature:{flex:1,alignItems:'center',gap:5},featureLabel:{fontSize:10,color:'#677f96'},secureText:{fontSize:10,color:'#98a4b2',textAlign:'center',marginTop:18},
});
