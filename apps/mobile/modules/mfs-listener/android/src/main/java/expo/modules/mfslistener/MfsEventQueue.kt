package expo.modules.mfslistener

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal object MfsEventQueue {
  const val MAX_AGE=270_000L
  private const val CAPACITY=24
  private const val KEY="state"
  private const val QUEUE="queue"
  // Stop fails closed for this process, even if the disk or Keystore is unavailable.
  // Only an explicit successful installation can lift this gate.
  private var captureBlocked=false

  @Synchronized fun install(context:Context,config:JSONObject):Boolean {
    captureBlocked=true
    val storage=MfsSecureStorage(context)
    if(!storage.clear()) return false
    val installed=storage.write(KEY,config.put("generation",UUID.randomUUID().toString()))
    if(installed)captureBlocked=false
    return installed
  }
  @Synchronized fun stop(context:Context):Boolean {
    captureBlocked=true
    return MfsSecureStorage(context).clear()
  }
  // A delayed server rejection may retire only its own enrollment, atomically.
  @Synchronized fun stopIfCurrent(context:Context,generation:String):Boolean {
    val storage=MfsSecureStorage(context)
    if(storage.read(KEY)?.optString("generation")!=generation)return false
    captureBlocked=true
    return storage.clear()
  }
  @Synchronized fun settings(context:Context):JSONObject? {
    if(captureBlocked||!MfsListenerSettings.isPrivate(context))return null
    val state=MfsSecureStorage(context).read(KEY) ?: return null
    if(state.optLong("expires_at")<=System.currentTimeMillis()){ stop(context);return null }
    return state
  }
  private fun rows(storage:MfsSecureStorage,generation:String,now:Long):List<JSONObject> {
    val stored=storage.read(QUEUE) ?: return emptyList()
    if(stored.optString("generation")!=generation)return emptyList()
    val arr=stored.optJSONArray("rows") ?: return emptyList()
    return (0 until arr.length()).mapNotNull(arr::optJSONObject).filter { now-it.optLong("captured_at") in 0..MAX_AGE }
  }
  private fun save(storage:MfsSecureStorage,generation:String,rows:List<JSONObject>):Boolean =
    storage.write(QUEUE,JSONObject().put("generation",generation).put("rows",JSONArray(rows)))
  @Synchronized fun enqueue(context:Context,sender:String,raw:String,sourceGeneration:String) {
    val state=settings(context) ?: return
    val generation=state.getString("generation")
    if(generation!=sourceGeneration)return
    val normalized=MfsDuplicateFilter.sender(sender) ?: return
    val senders=state.getJSONArray("allowed_senders")
    if((0 until senders.length()).none { senders.getString(it)==normalized })return
    val receipt=MfsDuplicateFilter.parse(raw) ?: return
    val now=System.currentTimeMillis()
    val storage=MfsSecureStorage(context)
    val queue=rows(storage,generation,now)
    if(queue.size>=CAPACITY || queue.any { it.optJSONObject("receipt")?.optString("trx_id")==receipt.trxId })return
    val compact=JSONObject().put("trx_id",receipt.trxId).put("amount_minor",receipt.amountMinor)
      .put("sender_mobile",receipt.mobile ?: JSONObject.NULL).put("reference",receipt.reference)
      .put("invalid_reference",receipt.invalidReference)
    val envelope=JSONObject().put("event_id",UUID.randomUUID().toString())
      .put("captured_at",now).put("sender_id",normalized).put("receipt",compact)
    if(save(storage,generation,queue+envelope)) MfsWebhookWorker.schedule(context)
  }
  @Synchronized fun first(context:Context,generation:String):JSONObject? {
    if(settings(context)?.optString("generation")!=generation)return null
    return rows(MfsSecureStorage(context),generation,System.currentTimeMillis()).firstOrNull()
  }
  @Synchronized fun remove(context:Context,generation:String,eventId:String):Boolean {
    if(settings(context)?.optString("generation")!=generation)return false
    val storage=MfsSecureStorage(context)
    return save(storage,generation,rows(storage,generation,System.currentTimeMillis()).filterNot { it.optString("event_id")==eventId })
  }
}
