import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiRequest } from '../lib/api';
import { RECEIVE_METHODS, receiveStatus, scopedInvoiceChoices, sendReceiptForApproval, type InvoiceChoice } from '../lib/receive-bill';

type Props = { customerId: number; preferredInvoiceId?: number; t: (label: string) => string; onClose: () => void; onSaved: () => void };
export function ReceiveBill({customerId, preferredInvoiceId, t, onClose, onSaved}: Props) {
 const locked=useRef(false), active=useRef(false), terminal=useRef(false);
 const [choices,setChoices]=useState<InvoiceChoice[]>([]), [selected,setSelected]=useState<number>();
 const [load,setLoad]=useState('loading'), [busy,setBusy]=useState(false), [result,setResult]=useState('');
 const [amount,setAmount]=useState(''), [method,setMethod]=useState<string>('cash'), [reference,setReference]=useState('');
 useEffect(()=>{
  const controller=new AbortController();
  active.current=true;
  void (async()=>{
   try {
    const response=await apiRequest('/api/invoices?receive_customer_id='+customerId,{signal:controller.signal});
    const body=await response.json();
    if(!response.ok||body?.success!==true) throw Error();
    if(controller.signal.aborted) return;
    const rows=scopedInvoiceChoices(body,customerId);
    setChoices(preferredInvoiceId?rows.filter(i=>i.id===preferredInvoiceId):rows);
    setSelected(preferredInvoiceId&&rows.some(i=>i.id===preferredInvoiceId)?preferredInvoiceId:undefined);
    setLoad('ready');
   } catch { if(!controller.signal.aborted)setLoad('failed'); }
  })();
  return ()=>{active.current=false;controller.abort();};
 },[customerId,preferredInvoiceId]);
 const invoice=choices.find(i=>i.id===selected);
 const blocked=['pending','uncertain','review','rejected'].includes(result);
 const close=()=>{if(!locked.current)(result==='pending'?onSaved:onClose)();};
 const submit=async()=>{
  if(locked.current||terminal.current||!invoice||blocked)return;
  locked.current=true;setBusy(true);setResult('');
  const next=await sendReceiptForApproval(apiRequest,true,{customerId,invoice,amount:amount.trim(),method,reference});
  terminal.current=next!=='invalid';
  locked.current=false;
  if(active.current){setBusy(false);setResult(next);}
 };
 const notice=result==='pending'?'Receipt submitted for approval. It is not settled.':
  result==='uncertain'||result==='review'?'Receipt not confirmed. Check this reference in Collections before creating another receipt.':
  result==='rejected'?'Receipt was not accepted. Refresh and review the invoice.':
  result==='invalid'?'Enter a valid amount and a unique receipt or transaction reference.':'';
 return <Modal visible animationType="slide" onRequestClose={close}><SafeAreaView style={s.safe}><ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
  <Text accessibilityRole="header" style={s.title}>{t('Receive Bill')}</Text>
  <Pressable disabled={busy} accessibilityRole="button" onPress={close} style={s.field}><Text>{t(result==='pending'?'Done':'Close')}</Text></Pressable>
  {load==='loading'?<Text>{t('Loading invoice choices…')}</Text>:load==='failed'?<Text accessibilityRole="alert">{t('Invoice choices temporarily unavailable.')}</Text>:!choices.length?<Text>{t('No eligible invoice for this customer.')}</Text>:<>
   <Text>{t('Choose invoice')}</Text>
   {choices.map(i=><Pressable key={i.id} accessibilityRole="button" accessibilityState={{selected:selected===i.id}} disabled={busy||blocked} onPress={()=>setSelected(i.id)} style={[s.field,selected===i.id&&s.active]}><Text>{i.invoice_number} · {t(receiveStatus(i.status)||'Status unavailable')}</Text></Pressable>)}
   {invoice&&<>
    <Text>{invoice.remaining_paisa===0?t('Advance · no outstanding amount on this invoice'):t('Amount still available to receive')+': ৳'+(invoice.remaining_paisa/100).toFixed(2)}</Text>
    <TextInput accessibilityLabel={t('Amount')} value={amount} onChangeText={setAmount} placeholder={t('Amount')} keyboardType="decimal-pad" maxLength={12} editable={!busy&&!blocked} style={s.field}/>
    <TextInput accessibilityLabel={t('Unique receipt or transaction reference')} value={reference} onChangeText={setReference} placeholder={t('Unique receipt or transaction reference')} autoCorrect={false} maxLength={100} editable={!busy&&!blocked} style={s.field}/>
    <View style={s.methods}>{RECEIVE_METHODS.map(m=><Pressable key={m} accessibilityRole="button" accessibilityState={{selected:method===m}} disabled={busy||blocked} onPress={()=>setMethod(m)} style={[s.field,method===m&&s.active]}><Text>{t(m)}</Text></Pressable>)}</View>
    <Pressable accessibilityRole="button" disabled={busy||blocked} onPress={()=>void submit()} style={[s.send,(busy||blocked)&&s.disabled]}><Text style={s.white}>{t(busy?'Submitting…':'Submit for approval')}</Text></Pressable>
   </>}
  </>}
  {notice?<Text accessibilityRole="alert">{t(notice)}</Text>:null}
 </ScrollView></SafeAreaView></Modal>;
}
const s=StyleSheet.create({safe:{flex:1,backgroundColor:'#f7f8fc'},page:{padding:20,gap:12},title:{fontWeight:'800',fontSize:22,color:'#3c2565'},field:{borderRadius:12,borderWidth:1,borderColor:'#d9d1e5',backgroundColor:'#fff',padding:12,minHeight:44},active:{borderColor:'#634394',backgroundColor:'#f2eafd'},methods:{flexDirection:'row',flexWrap:'wrap',gap:6},send:{backgroundColor:'#523380',minHeight:48,borderRadius:12,alignItems:'center',justifyContent:'center'},disabled:{opacity:.48},white:{color:'#fff',fontWeight:'800'}});
