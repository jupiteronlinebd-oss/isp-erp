import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ERP_ORIGIN } from '@/lib/api';
import { requestStaffRecovery } from '@/lib/staff-recovery';

const strings = {
  en: {
    title: 'Password recovery', staff: 'Staff', customer: 'Customer', close: 'Back to sign in', alternative: 'Other staff recovery options (browser)',
    staffHint: 'Enter your registered staff email. Complete recovery using the secure link in the email.',
    customerHint: 'Contact your ISP support to reset your customer password. Staff recovery does not reset customer accounts.',
    email: 'Registered staff email', submit: 'Request recovery email', invalid: 'Enter a valid email address.',
    notice: 'If your staff details match and email delivery is available, check your inbox for recovery instructions. If nothing arrives, contact your ISP support.',
  },
  bn: {
    title: 'পাসওয়ার্ড পুনরুদ্ধার', staff: 'স্টাফ', customer: 'গ্রাহক', close: 'লগইনে ফিরুন', alternative: 'স্টাফের অন্য রিকভারি অপশন (ব্রাউজার)',
    staffHint: 'স্টাফ অ্যাকাউন্টের নিবন্ধিত ইমেইল লিখুন। ইমেইলের নিরাপদ লিংক থেকে পাসওয়ার্ড পুনরুদ্ধার সম্পন্ন করুন।',
    customerHint: 'গ্রাহকের পাসওয়ার্ড পুনরুদ্ধারের জন্য আপনার আইএসপির সাপোর্টে যোগাযোগ করুন। স্টাফ অপশন দিয়ে গ্রাহকের পাসওয়ার্ড বদলানো যাবে না।',
    email: 'স্টাফের নিবন্ধিত ইমেইল', submit: 'পুনরুদ্ধারের ইমেইল চাই', invalid: 'সঠিক ইমেইল ঠিকানা লিখুন।',
    notice: 'স্টাফ অ্যাকাউন্টের তথ্য মিললে এবং ইমেইল পাঠানো সম্ভব হলে ইনবক্সে নির্দেশনা পাবেন। কিছু না এলে আপনার আইএসপির সাপোর্টে যোগাযোগ করুন।',
  },
};
export function PasswordRecovery({ language, onClose, onAlternativeRecovery }: { language: 'en' | 'bn'; onClose(): void; onAlternativeRecovery(): void }) {
  const t = strings[language];
  const [actor, setActor] = useState<'staff' | 'customer' | null>(null);
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<'instructions' | 'invalid' | null>(null);
  const current = useRef<AbortController | null>(null);
  const reset = () => {
    current.current?.abort();
    current.current = null;
    setPending(false);
    setEmail('');
    setResult(null);
  };
  useEffect(() => () => current.current?.abort(), []);
  const choose = (value: 'staff' | 'customer') => { reset(); setActor(value); };
  const close = () => { reset(); onClose(); };
  const send = async () => {
    if (actor !== 'staff' || current.current || result === 'instructions') return;
    const request = new AbortController();
    current.current = request;
    setPending(true);
    setResult(null);
    const next = await requestStaffRecovery(email, {
      origin: ERP_ORIGIN, isWeb: Platform.OS === 'web', signal: request.signal,
    });
    if (current.current !== request || request.signal.aborted) return;
    current.current = null;
    setPending(false);
    setResult(next);
    if (next === 'instructions') setEmail('');
  };
  return <Modal animationType="slide" visible onRequestClose={close}>
    <SafeAreaView style={styles.page}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          <Pressable accessibilityRole="button" onPress={close} style={styles.back}><Text style={styles.link}>‹ {t.close}</Text></Pressable>
          <Text accessibilityRole="header" style={styles.title}>{t.title}</Text>
          <View style={styles.roles}>
            {(['staff', 'customer'] as const).map(role => <Pressable key={role} onPress={() => choose(role)} accessibilityRole="button" accessibilityState={{ selected: actor === role }} style={[styles.role, actor === role && styles.selected]}>
              <Text style={styles.link}>{t[role]}</Text>
            </Pressable>)}
          </View>
          {actor === 'customer' && <Text style={styles.hint}>{t.customerHint}</Text>}
          {actor === 'staff' && <>
            <Text style={styles.hint}>{t.staffHint}</Text>
            {result === 'instructions' ? <Text accessibilityRole="alert" style={styles.notice}>{t.notice}</Text> : <>
              <Text style={styles.label}>{t.email}</Text>
              <TextInput accessibilityLabel={t.email} keyboardType="email-address" autoComplete="email" autoCapitalize="none" autoCorrect={false} maxLength={254} value={email} onChangeText={setEmail} onSubmitEditing={() => void send()} editable={!pending} style={styles.input}/>
              {result === 'invalid' && <Text accessibilityRole="alert" style={styles.error}>{t.invalid}</Text>}
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: pending, busy: pending }} disabled={pending} onPress={() => void send()} style={styles.submit}>
                {pending && <ActivityIndicator color="#fff"/>}<Text style={styles.submitText}>{t.submit}</Text>
              </Pressable>
            </>}
            <Pressable accessibilityRole="link" onPress={()=>{reset();onAlternativeRecovery();}} style={styles.back}><Text style={styles.link}>{t.alternative}</Text></Pressable>
          </>}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}
const styles = StyleSheet.create({
  fill:{flex:1},page:{flex:1,backgroundColor:'#f7f8fc'},content:{width:'100%',maxWidth:490,alignSelf:'center',padding:20,gap:14},
  back:{minHeight:44,justifyContent:'center',alignSelf:'flex-start'},link:{color:'#496f9d',fontWeight:'800'},
  title:{fontSize:25,fontWeight:'800',color:'#223b58'},roles:{flexDirection:'row',gap:10},
  role:{flex:1,minHeight:48,backgroundColor:'#fff',borderWidth:1,borderColor:'#dce4ed',borderRadius:12,alignItems:'center',justifyContent:'center',padding:8},
  selected:{backgroundColor:'#e6eef8',borderColor:'#496f9d'},hint:{color:'#51667f',lineHeight:21},
  label:{color:'#263d57',fontWeight:'700'},input:{minHeight:48,backgroundColor:'#fff',borderColor:'#dce4ed',borderWidth:1,borderRadius:12,paddingHorizontal:12,color:'#223b58'},
  submit:{minHeight:48,borderRadius:12,padding:10,backgroundColor:'#496f9d',alignItems:'center',justifyContent:'center',flexDirection:'row',gap:8},submitText:{color:'#fff',fontWeight:'800'},
  notice:{backgroundColor:'#e6eef8',color:'#2d4665',padding:12,borderRadius:12,lineHeight:21},error:{color:'#a21d3d'},
});
