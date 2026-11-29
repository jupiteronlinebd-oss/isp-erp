package expo.modules.mfslistener

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Telephony

class MfsSmsReceiver:BroadcastReceiver() {
  override fun onReceive(context:Context,intent:Intent) {
    if(intent.action!=Telephony.Sms.Intents.SMS_RECEIVED_ACTION ||
      context.checkSelfPermission(Manifest.permission.RECEIVE_SMS)!=PackageManager.PERMISSION_GRANTED)return
    val state=MfsEventQueue.settings(context) ?: return
    if(!state.optBoolean("sms"))return
    val first=runCatching { Telephony.Sms.Intents.getMessagesFromIntent(intent).toList() }.getOrNull() ?: return
    if(first.isEmpty() || first.size>16)return
    val sender=MfsDuplicateFilter.sender(first.first().originatingAddress.orEmpty()) ?: return
    if(first.any { MfsDuplicateFilter.sender(it.originatingAddress.orEmpty())!=sender })return
    val body=first.joinToString("") { it.messageBody.orEmpty() }
    MfsEventQueue.enqueue(context,sender,body,state.getString("generation"))
  }
}
