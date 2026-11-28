import { useState, type PropsWithChildren } from 'react';
import { router } from 'expo-router';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useAuth } from '@/auth/auth-context';
import { STAFF_MODULES, canOpenStaffModule, hasStaffPermission, type StaffModuleKey } from '@/lib/staff-modules';
import { useMobileLanguage } from '@/lib/mobile-language';
import { useMobileMenu } from './mobile-menu-provider';
import { menuLabel, visibleNativeMenu, type NativeMenuKey } from '@/lib/mobile-menu';
import { BrandLogo } from './brand';
import { AppIcon, type AppIconName } from './app-icon';

type Tab = 'home' | NativeMenuKey | 'more';
const bn: Record<string, string> = { Home:'হোম', Billing:'বিলিং', Collection:'আদায়', Support:'সাপোর্ট', Menu:'মেনু', Account:'অ্যাকাউন্ট', 'Sign out':'লগ আউট', 'Close menu':'মেনু বন্ধ করুন', Clients:'গ্রাহক', 'Billing & collections':'বিলিং ও আদায়', 'Support tickets':'সাপোর্ট টিকিট', 'Network monitoring':'নেটওয়ার্ক মনিটরিং', 'Attendance & field work':'হাজিরা ও মাঠের কাজ', 'Branch / POP':'ব্রাঞ্চ / পপ', Reports:'রিপোর্ট', 'BTRC Reports':'বিটিআরসি রিপোর্ট', 'OLT Monitoring':'ওএলটি মনিটরিং', 'Network Accounting':'নেটওয়ার্ক অ্যাকাউন্টিং', 'Payment Settings':'পেমেন্ট সেটিংস' };
export function MobileShell({ title, subtitle, activeTab = 'more', children }: PropsWithChildren<{ title: string; subtitle?: string; activeTab?: Tab }>) {
  const { identity, logout } = useAuth();
  const { language, setLanguage } = useMobileLanguage();
  const {config,refresh} = useMobileMenu();
  const menuItems=visibleNativeMenu(identity,config);
  const [menuOpen, setMenuOpen] = useState(false);
  const t = (label: string) => language === 'bn' ? bn[label] || label : label;
  const navigate = (key: StaffModuleKey, tab?: string) => {
    const module = STAFF_MODULES.find(item => item.key === key);
    if (!module || !canOpenStaffModule(identity, module)) return;
    if (tab === 'invoices' && !hasStaffPermission(identity, 'billing.view')) return;
    if (tab === 'payments' && !hasStaffPermission(identity, 'payments.view')) return;
    setMenuOpen(false);
    if (key === 'hrm') router.push('/attendance');
    else router.replace({ pathname: '/operations', params: { module: key, language, ...(tab ? { tab } : {}) } });
  };
  const tabs: { key: Tab; title: string; icon: AppIconName; show: boolean; action(): void }[] = [
    { key: 'home', title: 'Home', icon: 'home', show: true, action: () => router.replace('/') },
    { key: 'billing', title: 'Billing', icon: 'billing', show: hasStaffPermission(identity, 'billing.view'), action: () => navigate('billing', 'invoices') },
    { key: 'collection', title: 'Collection', icon: 'collection', show: hasStaffPermission(identity, 'payments.view'), action: () => navigate('billing', 'payments') },
    { key: 'support', title: 'Support', icon: 'support', show: canOpenStaffModule(identity, STAFF_MODULES.find(item => item.key === 'support')!), action: () => navigate('support') },
    { key: 'more', title: 'Menu', icon: 'menu', show: true, action: () => setMenuOpen(true) },
  ];
  const shownTabs = !config ? [tabs[0],tabs[4]] : config.customNav ? [
    tabs[0],
    ...menuItems.slice(0,3).map(item=>({
      key:item.key as Tab,
      title:menuLabel(item,language,t(STAFF_MODULES.find(x=>x.key===item.key)?.label||'Collection')),
      icon:item.key as AppIconName,
      show:true,
      action:()=>item.key==='collection'?navigate('billing','payments'):
        navigate(item.key as StaffModuleKey)
    })),
    tabs[4]
  ] : tabs;
  // A published combined Billing item also opens for payments-only staff.
  // If Collection has its own visible tab, keep its existing selection.
  const selectedTab=activeTab==='collection' && config?.customNav && !shownTabs.some(tab=>tab.key==='collection') && shownTabs.some(tab=>tab.key==='billing') ? 'billing' : activeTab;
  const menuName=(key:NativeMenuKey,fallback:string)=>{
    const item=menuItems.find(x=>x.key===key);
    return config?.customNav && item ? menuLabel(item,language,t(fallback)) : t(fallback);
  };
  const tabName=(tab:{key:Tab;title:string})=>config?.customNav && tab.key!=='home' && tab.key!=='more' ? tab.title : t(tab.title);
  const drawerItems=config?.customNav ? menuItems : menuItems.filter(item=>item.key!=='collection');
  return <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
    <StatusBar style="light" />
    <View style={styles.header}>
      <Pressable onPress={() => setMenuOpen(true)} accessibilityRole="button" accessibilityLabel={t('Menu')} style={styles.iconButton}><AppIcon name="menu" color="#fff" /></Pressable>
      <View style={styles.heading}><Text numberOfLines={1} style={styles.title}>{title}</Text>{!!subtitle && <Text numberOfLines={1} style={styles.subtitle}>{subtitle}</Text>}</View>
      <Pressable onPress={() => setLanguage(language === 'en' ? 'bn' : 'en')} accessibilityRole="button" accessibilityLabel={language === 'en' ? 'বাংলা ভাষা' : 'English language'} style={styles.language}><Text style={styles.languageText}>{language === 'en' ? 'বাংলা' : 'EN'}</Text></Pressable>
    </View>
    <View style={styles.content}>{children}</View>
    <SafeAreaView edges={['bottom']} style={styles.bottomSafe}><View style={styles.bottomBar}>{shownTabs.filter(tab => tab.show).map(tab => <Pressable key={tab.key} onPress={tab.action} accessibilityRole="tab" accessibilityState={{ selected: selectedTab === tab.key }} accessibilityLabel={tabName(tab)} style={[styles.tab, selectedTab === tab.key && styles.activeTab]}><AppIcon name={tab.icon} color={selectedTab === tab.key ? '#315c91' : '#69788b'} size={24}/><Text numberOfLines={1} style={[styles.tabLabel, selectedTab === tab.key && styles.activeLabel]}>{tabName(tab)}</Text></Pressable>)}</View></SafeAreaView>
    <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
      <View style={styles.modalRoot}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('Close menu')} onPress={() => setMenuOpen(false)} style={styles.backdrop}/>
        <SafeAreaView style={styles.drawer}>
          <View style={styles.drawerBrand}><BrandLogo style={styles.logo}/><Pressable style={styles.closeButton} accessibilityRole="button" accessibilityLabel={t('Close menu')} onPress={() => setMenuOpen(false)}><AppIcon name="close"/></Pressable></View>
          <View style={styles.identity}><Text numberOfLines={2} style={styles.name}>{identity?.name}</Text><Text style={styles.role}>{identity?.role}</Text></View>
          <ScrollView contentContainerStyle={styles.menuList}>
            <Pressable onPress={() => { setMenuOpen(false); router.replace('/'); }} style={styles.menuItem}><AppIcon name="home"/><Text style={styles.menuText}>{t('Home')}</Text></Pressable>
            {!config && <Pressable onPress={()=>void refresh()} accessibilityRole="button" style={styles.menuItem}><Text style={styles.menuText}>{language==='bn'?'মেনু যাচাই করা যায়নি — আবার চেষ্টা করুন':'Menu not verified — retry'}</Text></Pressable>}
            {drawerItems.map(item => <Pressable key={item.key} onPress={() => item.key === 'collection' ? navigate('billing','payments') : navigate(item.key as StaffModuleKey)} accessibilityRole="button" style={styles.menuItem}><AppIcon name={item.key}/><Text style={styles.menuText}>{menuName(item.key,STAFF_MODULES.find(x=>x.key===item.key)?.label||'Collection')}</Text><AppIcon name="arrow" size={17}/></Pressable>)}
            <Pressable onPress={() => { setMenuOpen(false); router.push('/account'); }} accessibilityRole="button" style={styles.menuItem}><AppIcon name="person"/><Text style={styles.menuText}>{t('Account')}</Text><AppIcon name="arrow" size={17}/></Pressable>
          </ScrollView>
          <Pressable onPress={() => { setMenuOpen(false); void logout().finally(() => router.replace('/')); }} accessibilityRole="button" style={styles.signout}><AppIcon name="logout" color="#ba3343"/><Text style={styles.signoutText}>{t('Sign out')}</Text></Pressable>
        </SafeAreaView>
      </View>
    </Modal>
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  safe:{flex:1,backgroundColor:'#496f9d'},header:{minHeight:66,paddingHorizontal:10,flexDirection:'row',alignItems:'center',gap:8},iconButton:{width:48,height:48,alignItems:'center',justifyContent:'center'},heading:{flex:1},title:{fontSize:18,fontWeight:'800',color:'#fff'},subtitle:{fontSize:11,color:'#e1ebf5',marginTop:3},language:{minWidth:48,minHeight:44,paddingHorizontal:10,alignItems:'center',justifyContent:'center',borderRadius:20,backgroundColor:'#ffffff19'},languageText:{fontSize:12,fontWeight:'700',color:'#fff'},content:{flex:1,backgroundColor:'#f7f8fc'},bottomSafe:{backgroundColor:'#fff'},bottomBar:{flexDirection:'row',borderTopWidth:1,borderTopColor:'#e5eaf0',paddingHorizontal:5,paddingTop:4,paddingBottom:3},tab:{flex:1,minHeight:58,paddingVertical:6,alignItems:'center',justifyContent:'center',gap:3,borderRadius:12},activeTab:{backgroundColor:'#edf3fa'},tabLabel:{fontSize:10,fontWeight:'600',color:'#69788b'},activeLabel:{color:'#315c91',fontWeight:'800'},modalRoot:{flex:1,flexDirection:'row'},backdrop:{position:'absolute',top:0,right:0,bottom:0,left:0,backgroundColor:'#08182c88'},drawer:{width:'82%',maxWidth:340,backgroundColor:'#fff'},drawerBrand:{padding:18,paddingBottom:8,alignItems:'center'},logo:{width:166,height:126},closeButton:{position:'absolute',right:4,top:10,width:42,height:42,alignItems:'center',justifyContent:'center'},identity:{paddingHorizontal:22,paddingVertical:13,backgroundColor:'#f1f5fa'},name:{fontSize:17,fontWeight:'800',color:'#243952'},role:{fontSize:12,color:'#6d7c8c',marginTop:3},menuList:{paddingHorizontal:10,paddingVertical:8},menuItem:{minHeight:52,paddingHorizontal:12,paddingVertical:10,flexDirection:'row',alignItems:'center',gap:13,borderRadius:12},menuText:{flex:1,fontSize:13,fontWeight:'600',color:'#304761'},signout:{paddingHorizontal:24,paddingVertical:17,flexDirection:'row',alignItems:'center',gap:14,borderTopWidth:1,borderTopColor:'#edf0f4'},signoutText:{fontSize:14,fontWeight:'700',color:'#ba3343'},
});
