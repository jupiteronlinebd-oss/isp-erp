import {useCallback,useEffect,useState} from 'react';
import {AppState,Pressable,ScrollView,Text,TextInput,View} from 'react-native';
import * as Location from 'expo-location';
import {Redirect,router} from 'expo-router';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useAuth} from '@/auth/auth-context';
import {apiRequest} from '@/lib/api';
import {useMobilePresentation} from '@/lib/mobile-presentation';
type Task={id:number;customer:string;client_code:string;assigned_to:number;ticket_number:string|null;completed_at:string|null};
type Board={tasks:Task[];staffId:number;work:boolean;otpAvailable:boolean};
async function update(input:Record<string,unknown>){
 const r=await apiRequest('/api/field-tasks',{method:'POST',body:JSON.stringify(input)});
 if(!r.ok)throw Error((await r.text()).slice(0,160)||'Field request unavailable');
 return r.json() as Promise<{message:string;share?:string}>;
}
export default function FieldScreen(){
 const {identity,loading}=useAuth(),brand=useMobilePresentation();
 if(loading)return null;
 if(!brand.visible('staff.field')||identity?.kind!=='staff'||!identity.permissions.some(p=>p==='*'||p==='field.dispatch.work'))return <Redirect href="/"/>;
 return <Visits/>;
}
function Visits(){
 const [board,set]=useState<Board|null>(null),[msg,notice]=useState(''),[share,setShare]=useState(false),[codes,setCodes]=useState<Record<number,string>>({});
 const load=useCallback(async()=>{try{const r=await apiRequest('/api/field-tasks');if(!r.ok)throw Error('Field tasks unavailable');set(await r.json() as Board)}catch(e){notice(String(e))}},[]);
 useEffect(()=>{const init=setTimeout(()=>void load(),0);return()=>clearTimeout(init)},[load]);
 useEffect(()=>{
  if(!share)return;
  let active=true,sub:Location.LocationSubscription|undefined;
  const listener=AppState.addEventListener('change',s=>{if(s!=='active')setShare(false)});
  async function begin(){
   if(!(await Location.requestForegroundPermissionsAsync()).granted)throw Error('Location permission required');
   if(!active)return;
   const session=await update({op:'start'});
   if(!active){await update({op:'stop'});return}
   const handle=await Location.watchPositionAsync({accuracy:Location.Accuracy.High,timeInterval:20000,distanceInterval:15},p=>{
    if(active)void update({op:'position',share:session.share,latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy,stamp:p.timestamp}).catch(()=>{notice('Location unavailable');setShare(false)});
   });
   if(active)sub=handle;else handle.remove();
  }
  void begin().catch(e=>{if(active){notice(String(e));setShare(false)}});
  return ()=>{active=false;sub?.remove();listener.remove();void update({op:'stop'}).catch(()=>{})};
 },[share]);
 const action=async(task:number,op:string)=>{try{const data=await update({op,task,code:codes[task]||''});notice(data.message);setCodes(c=>({...c,[task]:''}));await load()}catch(e){notice(String(e))}};
 const tasks=board?.tasks.filter(t=>t.assigned_to===board.staffId)||[];
 return <SafeAreaView style={{flex:1}}><ScrollView contentContainerStyle={{padding:20,gap:18}}>
 <Pressable onPress={()=>router.replace('/')}><Text>Staff operations</Text></Pressable><Text accessibilityRole="header" style={{fontSize:24,fontWeight:'700'}}>Assigned field visits</Text>
 <Pressable onPress={()=>void load()}><Text>Refresh</Text></Pressable>{msg&&<Text accessibilityRole="alert">{msg}</Text>}
 {board?.work&&tasks.some(t=>!t.completed_at)&&<Pressable onPress={()=>setShare(!share)}><Text>{share?'Stop sharing location':'Share my location during this visit'}</Text></Pressable>}
 {tasks.map(t=><View key={t.id} style={{paddingVertical:12,gap:10}}><Text style={{fontWeight:'700'}}>{t.customer} · {t.client_code}</Text><Text>{t.ticket_number||'New connection'} · {t.completed_at||'Assigned'}</Text>{!t.completed_at&&board?.otpAvailable&&<><Pressable onPress={()=>void action(t.id,'send')}><Text>Send customer completion code</Text></Pressable><TextInput placeholder="4-digit customer code" accessibilityLabel="Customer completion code" value={codes[t.id]||''} onChangeText={v=>setCodes({...codes,[t.id]:v})} keyboardType="number-pad" maxLength={6}/><Pressable onPress={()=>void action(t.id,'complete')}><Text>Confirm completed visit</Text></Pressable></>}</View>)}
 </ScrollView></SafeAreaView>
}
