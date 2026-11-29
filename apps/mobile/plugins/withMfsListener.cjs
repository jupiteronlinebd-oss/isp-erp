const { withAndroidManifest } = require('expo/config-plugins');
const P = 'expo.modules.mfslistener.';
const KEY = 'expo.modules.mfslistener.ENABLED';
const TRUSTED = 'expo.modules.mfslistener.TRUSTED_PACKAGES';
const RESTRICTED = ['READ_SMS','RECEIVE_SMS','SEND_SMS','WRITE_SMS','RECEIVE_MMS','RECEIVE_WAP_PUSH','RECEIVE_SENSITIVE_NOTIFICATIONS'];
const names = {receiver:[P+'MfsSmsReceiver'],service:[P+'MfsNotificationListener', P+'MfsWebhookWorker']};

function mergeMfsManifest(manifest, enabled, trusted = {}) {
  const app = manifest.application?.[0];
  if (!app) throw Error('MFS manifest requires the application declaration');
  const node = (a) => ({ $: a });
  const name = (v) => v.$?.['android:name'];
  manifest.$ ??= {};
  manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
  for (const tag of ['uses-permission', 'uses-permission-sdk-23']) {
    manifest[tag] = (manifest[tag] || []).filter(x => !RESTRICTED.some(p => name(x) === 'android.permission.'+p));
    for(const p of RESTRICTED) {
      const include = enabled && tag === 'uses-permission' && p === 'RECEIVE_SMS';
      manifest[tag].push(node({'android:name':'android.permission.'+p,...(include?{}:{'tools:node':'remove'})}));
    }
  }
  app['meta-data'] = (app['meta-data'] || []).filter(x => name(x) !== KEY && name(x) !== TRUSTED);
  app['meta-data'].push(node({'android:name':KEY,'android:value':String(enabled)}));
  for (const [tag, ids] of Object.entries(names)) app[tag] = (app[tag] || []).filter(x => !ids.includes(name(x)));
  if (enabled) {
    const networking='android.permission.ACCESS_NETWORK_STATE';
    if(!manifest['uses-permission'].some(x=>name(x)===networking))manifest['uses-permission'].push(node({'android:name':networking}));
    if(Object.keys(trusted).length) {
      app['meta-data'].push(node({'android:name':TRUSTED,'android:value':JSON.stringify(trusted)}));
      manifest.queries ??= [{}];
      manifest.queries[0].package ??= [];
      for(const pkg of Object.keys(trusted)) if(!manifest.queries[0].package.some(x=>name(x)===pkg)) manifest.queries[0].package.push(node({'android:name':pkg}));
    }
    const component=(id,p,exported,action)=>({
      $:{'android:name':P+id,'android:exported':String(exported),'android:permission':'android.permission.'+p},
      ...(action?{'intent-filter':[{action:[node({'android:name':action})]}]}:{})
    });
    app.receiver.push(component('MfsSmsReceiver','BROADCAST_SMS',true,'android.provider.Telephony.SMS_RECEIVED'));
    app.service.push(component('MfsNotificationListener','BIND_NOTIFICATION_LISTENER_SERVICE',false,'android.service.notification.NotificationListenerService'));
    app.service.push(component('MfsWebhookWorker','BIND_JOB_SERVICE',false));
  } else {
    for (const [tag, ids] of Object.entries(names)) {
      for (const id of ids) app[tag].push(node({'android:name':id,'tools:node':'remove'}));
    }
  }
  return manifest;
}

module.exports = function withMfsListener(config) {
  // Both values are needed, so a stray public bundle flag cannot turn capture on.
  const enabled = process.env.ENABLE_MFS_SMS_LISTENER === 'true'
    && process.env.EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER === 'true'
    && process.env.EAS_BUILD_PROFILE === 'private-admin';
  const trusted=enabled?JSON.parse(process.env.MFS_TRUSTED_NOTIFICATION_PACKAGES||'{}'):{};
  if(!trusted||Array.isArray(trusted)||typeof trusted!=='object'||Object.keys(trusted).length>8||Object.entries(trusted).some(([k,v])=>!/^([A-Za-z][A-Za-z0-9_]*\.)+[A-Za-z][A-Za-z0-9_]*$/.test(k)||!v||typeof v!=='object'||!['bkash_personal','bkash_merchant_sms','nagad_personal','nagad_merchant_sms','rocket_personal','upay_personal'].includes(v.provider)||typeof v.sha256!=='string'||!/^([0-9a-f]{64})$/.test(v.sha256))) throw Error('Invalid trusted private MFS notification packages');
  return withAndroidManifest(config, c => {
    mergeMfsManifest(c.modResults.manifest, enabled, trusted);
    return c;
  });
};
module.exports.mergeMfsManifest = mergeMfsManifest;
