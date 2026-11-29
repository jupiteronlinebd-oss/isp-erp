package expo.modules.mfslistener

import android.app.Notification
import android.content.pm.PackageManager
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import java.security.MessageDigest

class MfsNotificationListener:NotificationListenerService() {
  override fun onNotificationPosted(sbn:StatusBarNotification) {
    val state=MfsEventQueue.settings(this) ?: return
    val source=state.optJSONObject("notification_source") ?: return
    val packageName=source.optString("package")
    if(sbn.packageName!=packageName || packageName.isBlank() || sbn.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0)return
    val digest=runCatching { source.getString("sha256").chunked(2).map { it.toInt(16).toByte() }.toByteArray() }.getOrNull() ?: return
    // The receiver never accepts an Android display label or package alone.
    val trusted=runCatching {
      if(Build.VERSION.SDK_INT>=28)packageManager.hasSigningCertificate(packageName,digest,PackageManager.CERT_INPUT_SHA256)
      else {
        @Suppress("DEPRECATION") val signatures=packageManager.getPackageInfo(packageName,PackageManager.GET_SIGNATURES).signatures
        signatures?.any { MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(it.toByteArray()),digest) }==true
      }
    }.getOrDefault(false)
    if(!trusted)return
    val extras=sbn.notification.extras ?: return
    val title=extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
    val main=extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
      ?: extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
    MfsEventQueue.enqueue(this,source.getString("sender"),"$title\n$main",state.getString("generation"))
  }
}
