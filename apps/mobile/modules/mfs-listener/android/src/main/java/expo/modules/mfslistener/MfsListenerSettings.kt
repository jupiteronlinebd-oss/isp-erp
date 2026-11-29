package expo.modules.mfslistener

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.Locale

class MfsListenerSettings:Module() {
  override fun definition()=ModuleDefinition {
    Name("MfsListenerSettings")
    AsyncFunction<Boolean>("available") { appContext.reactContext?.let(::isPrivate)==true }
    AsyncFunction<Boolean>("enabled") { appContext.reactContext?.let { MfsEventQueue.settings(it)!=null }==true }
    AsyncFunction<Boolean>("stop") {
      val context=appContext.reactContext ?: return@AsyncFunction false
      if(!isPrivate(context))return@AsyncFunction true
      val stopped=MfsEventQueue.stop(context)
      MfsWebhookWorker.cancel(context)
      stopped
    }
    AsyncFunction<Boolean>("openNotificationAccess") {
      val context=appContext.reactContext ?: return@AsyncFunction false
      if(!isPrivate(context))return@AsyncFunction false
      runCatching { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));true }.getOrDefault(false)
    }
    AsyncFunction("start") { raw:String ->
      val context=appContext.reactContext ?: return@AsyncFunction false
      if(!isPrivate(context) || raw.length>8192)return@AsyncFunction false
      val config=runCatching { validate(context,JSONObject(raw)) }.getOrNull() ?: return@AsyncFunction false
      MfsWebhookWorker.cancel(context)
      MfsEventQueue.install(context,config)
    }
  }

  private fun validate(context:Context,v:JSONObject):JSONObject? {
    if(!v.optBoolean("consent"))return null
    val origin=v.getString("origin")
    val uri=URI(origin)
    if(uri.scheme!="https"||uri.host.isNullOrEmpty()||uri.rawUserInfo!=null||uri.rawPath.isNotEmpty()||uri.rawQuery!=null||uri.rawFragment!=null)return null
    val device=v.getString("device_uuid")
    val token=v.getString("device_token")
    val secret=v.getString("webhook_secret")
    val receiver=v.getLong("receiver_id")
    if(!device.matches(UUID)||!token.matches(HEX)||!secret.matches(HEX)||receiver<1)return null
    val ids=v.getJSONArray("allowed_senders")
    if(ids.length() !in 1..64)return null
    val senders=(0 until ids.length()).map { MfsDuplicateFilter.sender(ids.getString(it)) ?: return null }.distinct()
    val sms=v.optBoolean("sms") && context.checkSelfPermission(android.Manifest.permission.RECEIVE_SMS)==PackageManager.PERMISSION_GRANTED
    val source=v.optJSONObject("notification_source")
    val notifications=source?.let {
      val pkg=it.getString("package")
      val approved=trustedPackages(context).optJSONObject(pkg) ?: return null
      val pin=approved.getString("sha256").lowercase(Locale.ROOT)
      if(approved.optString("provider")!=v.optString("provider"))return null
      val sender=MfsDuplicateFilter.sender(it.getString("sender")) ?: return null
      if(!pkg.matches(PACKAGE)||!pin.matches(HEX)||sender !in senders||!notificationAllowed(context))return null
      JSONObject().put("package",pkg).put("sha256",pin).put("sender",sender)
    }
    if(!sms&&notifications==null)return null
    return JSONObject().put("origin",origin).put("device_uuid",device).put("device_token",token)
      .put("webhook_secret",secret).put("receiver_id",receiver).put("allowed_senders",JSONArray(senders))
      .put("sms",sms).put("notification_source",notifications?:JSONObject.NULL)
      .put("expires_at",System.currentTimeMillis()+12*60*60*1000L)
  }
  companion object {
    private const val KEY="expo.modules.mfslistener.ENABLED"
    private val UUID=Regex("[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
    private val HEX=Regex("[0-9a-f]{64}")
    private val PACKAGE=Regex("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+")
    fun isPrivate(context:Context):Boolean = runCatching {
      @Suppress("DEPRECATION")
      val info=context.packageManager.getApplicationInfo(context.packageName,PackageManager.GET_META_DATA)
      info.metaData?.getBoolean(KEY,false)==true
    }.getOrDefault(false)
    private fun trustedPackages(context:Context):JSONObject = runCatching {
      @Suppress("DEPRECATION")
      val info=context.packageManager.getApplicationInfo(context.packageName,PackageManager.GET_META_DATA)
      JSONObject(info.metaData?.getString("expo.modules.mfslistener.TRUSTED_PACKAGES") ?: "{}")
    }.getOrDefault(JSONObject())
    private fun notificationAllowed(context:Context):Boolean {
      val component=ComponentName(context,MfsNotificationListener::class.java)
      if(Build.VERSION.SDK_INT>=27)
        return context.getSystemService(NotificationManager::class.java)?.isNotificationListenerAccessGranted(component)==true
      val enabled=Settings.Secure.getString(context.contentResolver,"enabled_notification_listeners").orEmpty()
      return enabled.split(':').mapNotNull(ComponentName::unflattenFromString).contains(component)
    }
  }
}
