import { requireOptionalNativeModule } from 'expo-modules-core';
import { PermissionsAndroid, Platform } from 'react-native';

type NativeListener = {
  available(): Promise<boolean>;
  enabled(): Promise<boolean>;
  start(config: string): Promise<boolean>;
  stop(): Promise<boolean>;
  openNotificationAccess(): Promise<boolean>;
};
export type MfsReceiver={id:number;provider:string;allowed_senders:string[]};
export type MfsCaptureConfig = {
  origin:string;device_uuid:string;device_token:string;webhook_secret:string;receiver_id:number;
  allowed_senders:string[];provider:string;consent:boolean;sms:boolean;
  notification_source?:{package:string;sender:string};
};
const native=Platform.OS==='android'&&process.env.EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER==='true'
  ? requireOptionalNativeModule<NativeListener>('MfsListenerSettings'):null;
export const mfsNativeAvailable=()=>native?.available()??Promise.resolve(false);
export const mfsNativeEnabled=()=>native?.enabled()??Promise.resolve(false);
// Permission dialogs and native calls can finish after logout, revocation or
// navigation. Invalidate pending starts synchronously, and serialize mutations.
let generation=0;
let mutation:Promise<unknown>=Promise.resolve();
export const mfsNativeGeneration=()=>generation;
function serialize<T>(action:()=>Promise<T>):Promise<T>{
  const next=mutation.then(action);
  mutation=next.catch(()=>{});
  return next;
}
export async function stopMfsNative(){
  generation++;
  return serialize(async()=>{if(native&&!await native.stop())throw Error('Listener could not be stopped');});
}
export const openMfsNotificationAccess=()=>native?.openNotificationAccess()??Promise.resolve(false);
export async function startMfsNative(config:MfsCaptureConfig,expectedGeneration:number,isCurrent:()=>boolean){
  const valid=()=>expectedGeneration===generation&&isCurrent();
  if(!native||!valid()||!await native.available()||!valid())return false;
  if(config.sms){
    const result=await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,{
      title:'Capture payment receipts on this device?',
      message:'Only receipts matching the ERP receiver allowlist are parsed on this device. Raw messages, OTPs and PINs are not sent.',
      buttonPositive:'Continue',buttonNegative:'Cancel',
    });
    if(result!==PermissionsAndroid.RESULTS.GRANTED||!valid())return false;
  }
  return serialize(async()=>{
    if(!valid())return false;
    const started=await native.start(JSON.stringify(config));
    if(started&&!valid()){
      if(!await native.stop())throw Error('Listener could not be stopped');
      return false;
    }
    return started;
  });
}
