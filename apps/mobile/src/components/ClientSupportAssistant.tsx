import { useEffect,useRef,useState } from 'react';
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import { apiRequest,ERP_ORIGIN } from '@/lib/api';

type Palette={primary:string;ink:string;onPrimary:string;surface:string;background:string;border:string};
type SupportTheme={mode:string;light:Palette;dark:Palette;font:string};
type Message={request_id:string;sender:string;original_message:string;revision?:number;edited_message?:string|null};
export function ClientSupportAssistant() {
  const scheme=useColorScheme(),[theme,setTheme]=useState<SupportTheme|null>(null);
  const colors=theme?.[theme.mode==="dark"||theme.mode==="system"&&scheme==="dark"?"dark":"light"];
  const ink={color:colors?.ink,fontFamily:theme?.font==="system-ui"?undefined:theme?.font};
  const action=colors?{backgroundColor:colors.primary}:undefined,buttonInk=colors?{color:colors.onPrimary}:undefined;
  const surface=colors?{backgroundColor:colors.surface,borderColor:colors.border}:undefined;
  const [name,setName]=useState(''),[open,setOpen]=useState(false),[draft,setDraft]=useState(''),[busy,setBusy]=useState(false);
  const [chat,setChat]=useState<Message[]>([]),[notice,setNotice]=useState(''),[moving,setMoving]=useState(false),[address,setAddress]=useState('');
  const [coords,setCoords]=useState<{lat:number;lon:number}|null>(null);
  const key=useRef<{id:string;text:string}|null>(null),active=useRef(false);
  const api='/api/mobile/support-assistant';
  useEffect(()=>{let live=true;void apiRequest(api+'?availability=1').then(async r=>r.ok?await r.json():null).then(d=>{
    if(live&&d?.enabled){setName(d.name);setTheme(d.theme);}
  }).catch(()=>{});return()=>{live=false};},[]);
  useEffect(()=>{if(!open)return;let live=true;const refresh=async()=>{try{const r=await apiRequest(api);if(r.status===404){if(live){setOpen(false);setName('')}return;}if(r.ok){const d=await r.json();if(live)setChat(d.messages);}}catch{if(live)setNotice('Chat unavailable');}};
    void refresh();const timer=setInterval(refresh,30000);return()=>{live=false;clearInterval(timer)};},[open]);
  async function send(text:string){
    if(active.current||!text.trim())return;
    active.current=true;setBusy(true);setNotice('');
    try{
      if(key.current?.text!==text){
        // The API issues the opaque client request ID using the platform CSPRNG.
        const response=await apiRequest(api+'?request-id=1');
        const body=await response.json();if(!response.ok||typeof body.requestId!=='string')throw Error('Could not start request');
        key.current={id:body.requestId,text};
      }
      const id=key.current.id;
      const r=await apiRequest(api,{method:'POST',body:JSON.stringify({requestId:id,message:text,language:/[\u0980-\u09ff]/.test(text)?'bn':'en',address,...coords})});
      const d=await r.json();if(!r.ok)throw Error(d.error||'Support unavailable');
      if(d.needsAddress||d.pending){setMoving(!!d.needsAddress);setDraft(text);setNotice(d.answer);return;}
      setChat(old=>[...old.filter(m=>m.request_id!==id),{request_id:id,sender:'customer',original_message:text},{request_id:id,sender:'system',original_message:d.answer}]);
      setDraft('');setMoving(false);setAddress('');setCoords(null);key.current=null;
    }catch(e){setNotice(e instanceof Error?e.message:'Request failed');}finally{active.current=false;setBusy(false);}
  }
  if(!name)return null;
  return <><Pressable accessibilityRole="button" onPress={()=>setOpen(true)} style={[styles.launch,action]}><Text style={[styles.buttonText,buttonInk]}>{name}</Text></Pressable>
  <Modal visible={open} onRequestClose={()=>setOpen(false)} animationType="slide"><SafeAreaView style={[styles.screen,colors&&{backgroundColor:colors.background}]}>
    <View style={styles.row}><Text style={[styles.title,ink]}>{name}</Text><Pressable onPress={()=>setOpen(false)} accessibilityLabel="Close support chat"><Text style={ink}>✕</Text></Pressable></View>
    <ScrollView contentContainerStyle={styles.stack}><View style={styles.pills}>{['Bill and expiry','Network status','WiFi Password Change','Fiber cable cut','Room shifting','Home shifting'].map(item=><Pressable disabled={busy} key={item} onPress={()=>void send(item)} style={[styles.pill,surface]}><Text style={ink}>{item}</Text></Pressable>)}</View>
    {chat.map(m=><View key={m.request_id+m.sender} style={[styles.card,surface]}><Text style={[styles.author,ink]}>{m.sender==='customer'?'You':m.sender==='staff'?'Support team':name}</Text><Text style={ink}>{m.revision?(m.edited_message??'Message removed'):m.original_message}</Text></View>)}
    {moving&&<><TextInput style={[styles.input,surface,ink]} placeholderTextColor={colors?.ink} placeholder="New service address" value={address} onChangeText={setAddress}/><Pressable onPress={async()=>{try{if((await Location.requestForegroundPermissionsAsync()).status!=='granted')return setNotice('Location permission is required');const p=await Location.getCurrentPositionAsync({});setCoords({lat:p.coords.latitude,lon:p.coords.longitude});}catch{setNotice('Location unavailable');}}}><Text style={ink}>{coords?'GPS selected':'Share GPS location'}</Text></Pressable></>}
    <Pressable accessibilityRole="link" onPress={()=>void Linking.openURL(ERP_ORIGIN+'/client/jos-ai').catch(()=>setNotice('Browser unavailable'))}><Text style={ink}>Voice input / Listen · open browser chat</Text></Pressable>
    <TextInput multiline maxLength={1600} value={draft} onChangeText={setDraft} placeholder="Message · keep passwords and OTPs private" style={[styles.input,surface,ink]} placeholderTextColor={colors?.ink}/>
    <Pressable disabled={busy||!draft.trim()||moving&&(!coords||!address.trim())} style={[styles.send,action]} onPress={()=>void send(draft)}><Text style={[styles.buttonText,buttonInk]}>Send</Text></Pressable>
    {!!notice&&<Text style={ink} accessibilityLiveRegion="polite">{notice}</Text>}</ScrollView></SafeAreaView></Modal></>;
}
const styles=StyleSheet.create({
  launch:{position:'absolute',right:14,bottom:82,borderRadius:24,paddingHorizontal:14,paddingVertical:12,backgroundColor:'#21465e'},
  buttonText:{color:'white',fontWeight:'700'},screen:{flex:1,padding:16},row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
  title:{fontSize:19,fontWeight:'700',flex:1},stack:{paddingVertical:16,gap:12},pills:{flexDirection:'row',flexWrap:'wrap',gap:8},pill:{backgroundColor:'#e7eef2',padding:9,borderRadius:16},card:{borderWidth:1,borderColor:'#cad5de',padding:12,borderRadius:10},author:{fontWeight:'700'},input:{padding:10,borderWidth:1,borderColor:'#94a3b8',borderRadius:8},send:{padding:10,borderRadius:8,alignItems:'center',backgroundColor:'#21465e'}
});
