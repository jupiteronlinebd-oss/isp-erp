const assert=require('node:assert/strict');
const fs=require('node:fs');
const [path,variant]=process.argv.slice(2);
assert.ok(path&&['play','private-admin'].includes(variant),'usage: node verify-mfs-merged-manifest.cjs manifest.xml play|private-admin');
const xml=fs.readFileSync(path,'utf8'),priv=variant==='private-admin';
const tag=(kind,name)=>xml.match(new RegExp('<'+kind+'(?=\\s|/?>)[^>]*\\bandroid:name="'+name.replaceAll('.','\\.')+'"[^>]*>','g'))||[];
const P='expo.modules.mfslistener.';
const count=(kind,name,n)=>assert.equal(tag(kind,name).length,n,name);
for(const perm of ['READ_SMS','SEND_SMS','WRITE_SMS','RECEIVE_MMS','RECEIVE_WAP_PUSH','RECEIVE_SENSITIVE_NOTIFICATIONS']) {
  count('uses-permission','android.permission.'+perm,0);
  count('uses-permission-sdk-23','android.permission.'+perm,0);
}
count('uses-permission','android.permission.RECEIVE_SMS',priv?1:0);
count('uses-permission-sdk-23','android.permission.RECEIVE_SMS',0);
if(priv)count('uses-permission','android.permission.ACCESS_NETWORK_STATE',1);
for(const [type,id,exported,permission] of [
 ['receiver','MfsSmsReceiver',true,'BROADCAST_SMS'],
 ['service','MfsNotificationListener',false,'BIND_NOTIFICATION_LISTENER_SERVICE'],
 ['service','MfsWebhookWorker',false,'BIND_JOB_SERVICE'],
]){
 count(type,P+id,priv?1:0);
 if(priv){
   const entry=tag(type,P+id)[0];
   assert.ok(entry.includes('android:exported="'+exported+'"'));
   assert.ok(entry.includes('android:permission="android.permission.'+permission+'"'));
 }
}
if(!priv) for(const part of ['android.provider.Telephony.SMS_RECEIVED','android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',P+'TRUSTED_PACKAGES']) assert.ok(!xml.includes(part),part);
assert.ok(tag('meta-data',P+'ENABLED')[0]?.includes('android:value="'+priv+'"'));
console.log('Verified merged Android manifest:',variant);
