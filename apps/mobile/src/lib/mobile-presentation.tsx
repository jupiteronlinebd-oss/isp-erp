import Constants from 'expo-constants';
import {createContext,useCallback,useContext,useEffect,useRef,useState,type PropsWithChildren} from 'react';
import {ActivityIndicator,AppState,Image,Linking,Platform,Pressable,Text,View} from 'react-native';
import {ERP_ORIGIN} from './api';

type Profile={name:string;logo:string;splash:string;primary:string;secondary:string;hidden:string[];minimum:string;release:string;android:string;ios:string};
const Presentation=createContext<Profile|null>(null);
export function useMobilePresentation(){
  const profile=useContext(Presentation);
  if(!profile)throw Error('Mobile presentation not ready');
  return {...profile,visible:(key:string)=>!profile.hidden.includes(key)};
}
function readProfile(value:unknown):Profile{
  if(!value||typeof value!=='object')throw Error('Invalid app settings');
  const p=value as Profile;
  for(const key of ['name','logo','splash','primary','secondary','minimum','release','android','ios'] as const){
    if(typeof p[key]!=='string')throw Error('Invalid app setting '+key);
  }
  if(!Array.isArray(p.hidden)||!p.hidden.every(k=>typeof k==='string'))throw Error('Invalid menu settings');
  function asset(path:string){
    if(!path)return '';
    if(/^\/ui-assets\/a[\da-f-]{36}$/.test(path))return new URL(path,ERP_ORIGIN).href;
    const url=new URL(path);if(url.protocol!=='https:'||url.username||url.password)throw Error('Invalid image URL');
    return url.href;
  }
  return {...p,logo:asset(p.logo),splash:asset(p.splash)};
}
function versionNumber(s:string){return s.split('.').slice(0,3).reduce((n,v)=>n*10000+Number(v),0)}
export function MobilePresentationProvider({children}:PropsWithChildren){
  const [profile,setProfile]=useState<Profile|null>(null),[error,setError]=useState(false),[splash,setSplash]=useState(true);
  const controller=useRef<AbortController|null>(null);
  const refresh=useCallback(async()=>{
    controller.current?.abort();
    const request=new AbortController();controller.current=request;
    const timer=setTimeout(()=>request.abort(),8000);
    try{
      const r=await fetch(ERP_ORIGIN+'/api/mobile/presentation',{signal:request.signal,credentials:'omit',headers:{Accept:'application/json'}});
      if(!r.ok)throw Error('Settings unavailable');
      const p=readProfile(await r.json());if(controller.current===request){setProfile(p);setError(false)}
    }catch{if(controller.current===request)setError(true)}finally{clearTimeout(timer)}
  },[]);
  useEffect(()=>{
    const startup=setTimeout(()=>void refresh(),0);const sub=AppState.addEventListener('change',s=>{if(s==='active')void refresh()});
    return ()=>{clearTimeout(startup);sub.remove();const r=controller.current;controller.current=null;r?.abort()};
  },[refresh]);
  useEffect(()=>{if(!profile||!splash)return;const timer=setTimeout(()=>setSplash(false),profile.splash?750:0);return()=>clearTimeout(timer)},[profile,splash]);
  const centered={flex:1,alignItems:'center' as const,justifyContent:'center' as const,padding:24,gap:16};
  if(!profile)return <View style={centered}>{error?<Pressable accessibilityRole="button" onPress={()=>void refresh()}><Text>App settings unavailable · Retry</Text></Pressable>:<ActivityIndicator/>}</View>;
  const store=Platform.OS==='ios'?profile.ios:Platform.OS==='android'?profile.android:'';
  if(store&&profile.minimum&&versionNumber(Constants.expoConfig?.version||'0.0.0')<versionNumber(profile.minimum)){
    return <View style={centered}><Text accessibilityRole="header">App update required</Text><Text>{profile.name} · {profile.minimum}</Text>{/^https:\/\//.test(store)&&<Pressable accessibilityRole="link" onPress={()=>void Linking.openURL(store)}><Text>Update app</Text></Pressable>}<Pressable onPress={()=>void refresh()}><Text>Check again</Text></Pressable></View>;
  }
  if(splash&&profile.splash)return <View style={[centered,{backgroundColor:profile.secondary||undefined}]}><Image source={{uri:profile.splash}} resizeMode="contain" accessibilityLabel={profile.name} style={{width:'85%',height:'60%'}} onError={()=>setSplash(false)}/></View>;
  return <Presentation.Provider value={profile}>{children}</Presentation.Provider>;
}
