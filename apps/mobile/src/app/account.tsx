import Constants from 'expo-constants';
import { Redirect, router } from 'expo-router';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '@/auth/auth-context';
import { BrandLogo } from '@/components/brand';
import { AppIcon } from '@/components/app-icon';
import { MobileShell } from '@/components/mobile-shell';
import { useMobileLanguage } from '@/lib/mobile-language';

export default function AccountScreen() {
  const { identity, loading, logout } = useAuth();
  const { language } = useMobileLanguage();
  if (loading) return <View style={styles.center}><ActivityIndicator/></View>;
  if (!identity) return <Redirect href="/"/>;
  if (identity.kind === 'client') return <Redirect href="/client"/>;
  const version = Constants.expoConfig?.version || '—';
  const build = Platform.OS === 'android' ? Constants.platform?.android?.versionCode : Platform.OS === 'ios' ? Constants.platform?.ios?.buildNumber : null;
  const source = Constants.expoConfig?.extra?.sourceSha;
  const label = (en:string,bn:string) => language === 'bn' ? bn : en;
  return <MobileShell title={label('Your account','আপনার অ্যাকাউন্ট')} activeTab="more"><ScrollView contentContainerStyle={styles.page}>
    <View style={styles.profile}><BrandLogo/><Text style={styles.name}>{identity.name}</Text><View style={styles.role}><Text style={styles.roleText}>{identity.role}</Text></View></View>
    <View style={styles.card}><Text style={styles.heading}>{label('Account information','অ্যাকাউন্টের তথ্য')}</Text><View style={styles.row}><Text style={styles.muted}>{label('Name','নাম')}</Text><Text style={styles.value}>{identity.name}</Text></View><View style={styles.row}><Text style={styles.muted}>{label('Role','ভূমিকা')}</Text><Text style={styles.value}>{identity.role}</Text></View><View style={styles.row}><Text style={styles.muted}>{label('Staff ID','স্টাফ আইডি')}</Text><Text style={styles.value}>{identity.staffId ?? '—'}</Text></View></View>
    <View style={styles.card}><Text style={styles.heading}>{label('App information','অ্যাপের তথ্য')}</Text><View style={styles.row}><Text style={styles.muted}>{label('Version','সংস্করণ')}</Text><Text selectable style={styles.value}>{version}</Text></View><View style={styles.row}><Text style={styles.muted}>{label('Installed build','ইনস্টল করা বিল্ড')}</Text><Text selectable style={styles.value}>{build ? String(build) : label('Web / development','ওয়েব / ডেভেলপমেন্ট')}</Text></View>{typeof source === 'string' && /^[a-f0-9]{40}$/i.test(source) && <View style={styles.row}><Text style={styles.muted}>{label('Source','সোর্স')}</Text><Text selectable style={styles.value}>{source.slice(0,12)}</Text></View>}<Text style={styles.hint}>{label('Use the installed build number when checking an app update.','অ্যাপ হালনাগাদ হয়েছে কি না দেখতে ইনস্টল করা বিল্ড নম্বর মিলিয়ে নিন।')}</Text></View>
    {(identity.role === 'admin' || identity.role === 'super_admin') && (identity.permissions.includes('*') || identity.permissions.includes('ui.customize')) &&
      <Pressable accessibilityRole="button" style={styles.card} onPress={() => router.push('/app-text-settings' as never)}><Text style={styles.heading}>{label('App text settings','অ্যাপের লেখা সেটিংস')}</Text></Pressable>}
    <Pressable onPress={() => void logout().finally(() => router.replace('/'))} accessibilityRole="button" style={styles.logout}><AppIcon name="logout" color="#b62c43"/><Text style={styles.logoutText}>{label('Sign out','লগ আউট')}</Text></Pressable>
  </ScrollView></MobileShell>;
}
const styles = StyleSheet.create({center:{flex:1,alignItems:'center',justifyContent:'center'},page:{padding:18,paddingBottom:28,gap:16,maxWidth:720,width:'100%',alignSelf:'center'},profile:{alignItems:'center',paddingVertical:18},name:{fontSize:23,fontWeight:'800',color:'#263d59',marginTop:14},role:{borderRadius:18,backgroundColor:'#e3edf7',paddingHorizontal:14,paddingVertical:6,marginTop:8},roleText:{fontSize:12,color:'#496f9d',fontWeight:'700'},card:{backgroundColor:'#fff',borderRadius:20,padding:18,borderWidth:1,borderColor:'#e5ebf2'},heading:{fontSize:15,fontWeight:'800',color:'#273e5a',marginBottom:12},row:{flexDirection:'row',gap:12,paddingVertical:10,justifyContent:'space-between',borderTopWidth:1,borderTopColor:'#f1f3f7'},muted:{fontSize:13,color:'#768294'},value:{fontSize:13,fontWeight:'700',color:'#344b63',flexShrink:1,textAlign:'right'},hint:{fontSize:12,color:'#7b8798',lineHeight:18,marginTop:10},logout:{minHeight:54,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:10,backgroundColor:'#fff0f2',borderRadius:16},logoutText:{fontSize:15,fontWeight:'700',color:'#b62c43'}});
