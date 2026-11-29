const assert=require('node:assert/strict');
const Module=require('node:module');
const orig=Module._load;
Module._load=function(id,...args) {
  if(id==='expo/config-plugins')return {withAndroidManifest:(config, apply)=>apply(config)};
  return orig.call(this,id,...args);
};
const plugin=require('../plugins/withMfsListener.cjs');
const A='expo.modules.mfslistener.';
const base=()=>({modResults:{manifest:{application:[{}]}}});
const check=(profile,flag,js,enabled)=>{
  Object.assign(process.env,{EAS_BUILD_PROFILE:profile,ENABLE_MFS_SMS_LISTENER:flag,EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER:js});
  const m=plugin(base()).modResults.manifest,a=m.application[0],attr=(r,k)=>r.$[k];
  const rx=a.receiver.find(r=>attr(r,'android:name')===A+'MfsSmsReceiver');
  const s=a.service.find(r=>attr(r,'android:name')===A+'MfsNotificationListener');
  const sms=m['uses-permission'].find(r=>attr(r,'android:name')==='android.permission.RECEIVE_SMS');
  assert.equal(attr(a['meta-data'][0],'android:value'),String(enabled));
  if(!enabled) {
    for(const entry of [rx,s,sms])assert.equal(attr(entry,'tools:node'),'remove');
  } else {
    assert.equal(attr(rx,'android:permission'),'android.permission.BROADCAST_SMS');
    assert.equal(attr(s,'android:permission'),'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE');
    assert.equal(attr(sms,'tools:node'),undefined);
    assert.equal(attr(m['uses-permission'].find(r=>attr(r,'android:name')==='android.permission.RECEIVE_SENSITIVE_NOTIFICATIONS'),'tools:node'),'remove');
  }
};
delete process.env.MFS_TRUSTED_NOTIFICATION_PACKAGES;
check('production','false','false',false);
check('production','true','true',false);
check('private-admin','false','true',false);
check('private-admin','true','false',false);
check('private-admin','true','true',true);
console.log('Native manifest policy fixtures passed (not Gradle merged manifest)');
