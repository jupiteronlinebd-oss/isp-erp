import { useState } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/auth/auth-context';
import { ERP_ORIGIN, type ActorKind } from '@/lib/api';
import { InstallPwaButton } from '@/components/install-pwa';

const bn = {
  'JupiterBD Mobile':'JupiterBD মোবাইল','Secure access to JupiterBD ERP':'JupiterBD ERP-তে নিরাপদ প্রবেশ','Staff':'স্টাফ','Customer':'গ্রাহক','Work email':'কর্মস্থলের ইমেইল','Customer code':'ক্লায়েন্ট কোড','Password':'পাসওয়ার্ড','Sign in':'লগ ইন','Signing in…':'লগ ইন হচ্ছে…','Sign out':'লগ আউট','Network required for sign in':'লগ ইন করতে ইন্টারনেট লাগবে','English':'English','বাংলা':'বাংলা','Welcome':'স্বাগতম','Your account':'আপনার অ্যাকাউন্ট','Assigned ERP permissions will control available mobile features.':'ERP-তে দেওয়া অনুমতি অনুযায়ী মোবাইল ফিচার দেখানো হবে।','Client self-service portal':'ক্লায়েন্ট সেলফ-সার্ভিস পোর্টাল','Staff operations':'স্টাফ অপারেশনস','Change account':'অন্য অ্যাকাউন্ট','Connecting securely…':'নিরাপদে সংযোগ হচ্ছে…','Password is required':'পাসওয়ার্ড লিখুন','Identity is required':'ইমেইল বা ক্লায়েন্ট কোড লিখুন'
} as Record<string,string>;
const sections = [
  { key: 'customers', label: 'Clients', permissions: ['customers.view','customers.list'], icon: '♙' },
  { key: 'billing', label: 'Billing & collections', permissions: ['billing.view','payments.view'], icon: '৳' },
  { key: 'support', label: 'Support tickets', permissions: ['support.view','tickets.view'], icon: '◌' },
  { key: 'network', label: 'Network monitoring', permissions: ['network.view','network.mikrotik.view','network.olt.view'], icon: '⌁' },
  { key: 'hrm', label: 'Attendance & field work', permissions: ['hrm.attendance.self','hrm.view'], icon: '◷' },
  { key: 'branches', label: 'Branch / POP', permissions: ['branches.view','branches.manage'], icon: '⌖' },
];
const modulePaths:Record<string,string>={customers:'/customers',billing:'/billing/list',support:'/support',network:'/network',hrm:'/modules/hrm-my-attendance',branches:'/branches'};
export default function HomeScreen() {
  const { identity, loading, login, logout } = useAuth();
  const [kind, setKind] = useState<ActorKind>('staff');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [language, setLanguage] = useState<'en'|'bn'>('en');
  const t=(v:string)=>language==='bn'?(bn[v]||v):v;
  const openModule=(key:string)=>{if(key==='hrm'){router.push('/attendance');return;}const target=`${ERP_ORIGIN}${modulePaths[key]||'/'}`;if(Platform.OS==='web'&&typeof window!=='undefined')window.location.assign(target);else void Linking.openURL(target);};
  const submit=async()=>{if(busy)return;setMessage('');if(!identifier.trim()){setMessage(t('Identity is required'));return;}if(!password){setMessage(t('Password is required'));return;}setBusy(true);try{await login({kind,identifier,password});setPassword('');}catch(e){setMessage(e instanceof Error?e.message:'Unable to connect.');}finally{setBusy(false);}};
  if(loading)return <SafeAreaView style={styles.center}><ActivityIndicator color="#0685b5"/><Text style={styles.muted}>{t('Connecting securely…')}</Text></SafeAreaView>;
  if(identity)return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.page}>
    <View style={styles.header}><View><Text style={styles.kicker}>JUPITERBD ERP</Text><Text style={styles.title}>{t('Welcome')}, {identity.name}</Text><Text style={styles.muted}>{identity.kind==='client'?t('Client self-service portal'):identity.role}</Text></View><Pressable onPress={()=>void logout()} style={styles.outline}><Text style={styles.outlineText}>{t('Sign out')}</Text></Pressable></View>
    {identity.kind==='staff'?<>
      <Text style={styles.sectionTitle}>{t('Staff operations')}</Text>
      <View style={styles.grid}>{sections.filter(item=>identity.permissions.includes('*')||item.permissions.some(permission=>identity.permissions.includes(permission))).map(item=><Pressable key={item.key} onPress={()=>openModule(item.key)} style={styles.module}><Text style={styles.moduleIcon}>{item.icon}</Text><Text style={styles.moduleTitle}>{item.label}</Text><Text style={styles.moduleHint}>{item.key==='hrm'?'Open attendance →':'Open ERP →'}</Text></Pressable>)}</View>
      <View style={styles.notice}><Text style={styles.noticeTitle}>Access controlled by ERP</Text><Text style={styles.muted}>{t('Assigned ERP permissions will control available mobile features.')}</Text></View>
    </>:<Pressable onPress={()=>router.push('/client')} style={styles.notice}><Text style={styles.noticeTitle}>{t('Client self-service portal')}</Text><Text style={styles.muted}>{identity.customerCode}</Text><Text style={styles.moduleHint}>Open connection, bills and support →</Text></Pressable>}
    <InstallPwaButton/><Pressable onPress={()=>setLanguage(language==='en'?'bn':'en')} style={styles.language}><Text style={styles.outlineText}>{language==='en'?'বাংলা':'English'}</Text></Pressable>
  </ScrollView></SafeAreaView>;
  return <SafeAreaView style={styles.safe}><KeyboardAvoidingView style={{flex:1}} behavior={Platform.OS==='ios'?'padding':undefined}><ScrollView contentContainerStyle={styles.loginPage} keyboardShouldPersistTaps="handled">
    <View style={styles.brand}><View style={styles.brandMark}><Text style={styles.brandGlyph}>J</Text></View><Text style={styles.brandTitle}>{t('JupiterBD Mobile')}</Text><Text style={styles.muted}>{t('Secure access to JupiterBD ERP')}</Text></View>
    <View style={styles.card}><View style={styles.segment}><Pressable onPress={()=>{setKind('staff');setMessage('');}} style={[styles.segmentButton,kind==='staff'&&styles.segmentActive]}><Text style={[styles.segmentText,kind==='staff'&&styles.segmentTextActive]}>{t('Staff')}</Text></Pressable><Pressable onPress={()=>{setKind('client');setMessage('');}} style={[styles.segmentButton,kind==='client'&&styles.segmentActive]}><Text style={[styles.segmentText,kind==='client'&&styles.segmentTextActive]}>{t('Customer')}</Text></Pressable></View>
      <Text style={styles.label}>{kind==='staff'?t('Work email'):t('Customer code')}</Text><TextInput value={identifier} onChangeText={setIdentifier} autoCapitalize="none" autoCorrect={false} keyboardType={kind==='staff'?'email-address':'default'} style={styles.input} accessibilityLabel={kind==='staff'?t('Work email'):t('Customer code')}/>
      <Text style={styles.label}>{t('Password')}</Text><TextInput value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" style={styles.input} onSubmitEditing={()=>void submit()} accessibilityLabel={t('Password')}/>
      {!!message&&<Text accessibilityRole="alert" style={styles.error}>{message}</Text>}
      <Pressable onPress={()=>void submit()} disabled={busy} style={[styles.primary,busy&&{opacity:.7}]}><Text style={styles.primaryText}>{busy?t('Signing in…'):t('Sign in')}</Text>{busy&&<ActivityIndicator color="#fff"/>}</Pressable>
    </View><Text style={styles.foot}>JupiterBD · Secure ERP access</Text><InstallPwaButton/><Pressable onPress={()=>setLanguage(language==='en'?'bn':'en')} style={styles.language}><Text style={styles.outlineText}>{language==='en'?'বাংলা':'English'}</Text></Pressable>
  </ScrollView></KeyboardAvoidingView></SafeAreaView>;
}
const styles=StyleSheet.create({safe:{flex:1,backgroundColor:'#f2f6fa'},center:{flex:1,alignItems:'center',justifyContent:'center',gap:12,backgroundColor:'#f2f6fa'},loginPage:{flexGrow:1,justifyContent:'center',padding:22,maxWidth:520,width:'100%',alignSelf:'center'},brand:{alignItems:'center',marginBottom:26,gap:5},brandMark:{width:58,height:58,borderRadius:17,backgroundColor:'#123b54',alignItems:'center',justifyContent:'center',marginBottom:8},brandGlyph:{fontSize:32,fontWeight:'900',color:'#fff'},brandTitle:{fontSize:24,fontWeight:'800',color:'#12344a'},card:{backgroundColor:'#fff',borderWidth:1,borderColor:'#dbe5ed',borderRadius:18,padding:20,shadowColor:'#1b3850',shadowOpacity:.07,shadowRadius:14,elevation:2},segment:{backgroundColor:'#eff4f7',borderRadius:11,padding:4,flexDirection:'row',marginBottom:20},segmentButton:{flex:1,alignItems:'center',paddingVertical:11,borderRadius:9},segmentActive:{backgroundColor:'#123b54'},segmentText:{fontSize:14,fontWeight:'700',color:'#496174'},segmentTextActive:{color:'#fff'},label:{fontSize:13,fontWeight:'700',color:'#253b4d',marginBottom:7,marginTop:10},input:{height:48,borderRadius:10,borderWidth:1,borderColor:'#cbd9e3',paddingHorizontal:13,fontSize:15,color:'#12344a',backgroundColor:'#fff'},primary:{minHeight:48,backgroundColor:'#0789b5',borderRadius:10,marginTop:20,alignItems:'center',justifyContent:'center',flexDirection:'row',gap:10},primaryText:{fontSize:15,fontWeight:'800',color:'#fff'},error:{color:'#b42318',fontSize:13,marginTop:12},muted:{color:'#6a7d8c',fontSize:13},foot:{textAlign:'center',color:'#8a98a3',fontSize:11,marginTop:18},page:{padding:18,paddingBottom:32,maxWidth:760,width:'100%',alignSelf:'center'},header:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:10,backgroundColor:'#fff',padding:18,borderRadius:16,borderWidth:1,borderColor:'#e0e8ed'},kicker:{fontSize:10,fontWeight:'800',letterSpacing:1.3,color:'#0789b5'},title:{fontSize:23,fontWeight:'800',color:'#12344a',marginTop:5},outline:{borderWidth:1,borderColor:'#cadae5',paddingVertical:9,paddingHorizontal:13,borderRadius:9},outlineText:{fontSize:13,fontWeight:'700',color:'#123b54'},sectionTitle:{fontSize:17,fontWeight:'800',color:'#12344a',marginVertical:18},grid:{flexDirection:'row',flexWrap:'wrap',gap:10},module:{width:'48%',minHeight:112,backgroundColor:'#fff',borderWidth:1,borderColor:'#e0e8ed',borderRadius:14,padding:14,justifyContent:'space-between'},moduleIcon:{fontSize:22,color:'#0789b5'},moduleTitle:{fontSize:14,fontWeight:'700',color:'#12344a'},moduleHint:{fontSize:11,color:'#0789b5',fontWeight:'700'},notice:{marginTop:17,padding:16,backgroundColor:'#eaf6fb',borderRadius:13,gap:5},noticeTitle:{fontSize:14,fontWeight:'800',color:'#123b54'},language:{alignSelf:'center',marginTop:18,padding:10}});
