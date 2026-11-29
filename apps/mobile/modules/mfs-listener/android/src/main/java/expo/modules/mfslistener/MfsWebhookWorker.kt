package expo.modules.mfslistener

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import org.json.JSONObject
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.Future
import javax.net.ssl.HttpsURLConnection

class MfsWebhookWorker:JobService() {
  private val executor=Executors.newSingleThreadExecutor()
  @Volatile private var task:Future<*>?=null
  @Volatile private var connection:HttpsURLConnection?=null
  override fun onStartJob(params:JobParameters):Boolean {
    val config=MfsEventQueue.settings(this) ?: return false
    val generation=config.getString("generation")
    task=executor.submit {
      var retry=false
      try {
        for(attempt in 0 until 24) {
          if(Thread.currentThread().isInterrupted)break
          val event=MfsEventQueue.first(this,generation) ?: break
          val id=event.getString("event_id")
          val endpoint=URL(config.getString("origin")+"/api/mfs-personal-webhook")
          val conn=(if(Build.VERSION.SDK_INT>=28)params.network?.openConnection(endpoint) else null)
            ?.let { it as HttpsURLConnection } ?: (endpoint.openConnection() as HttpsURLConnection)
          connection=conn
          try {
            conn.instanceFollowRedirects=false
            conn.connectTimeout=8_000
            conn.readTimeout=8_000
            conn.requestMethod="POST"
            conn.doOutput=true
            conn.setRequestProperty("Content-Type","application/json")
            conn.setRequestProperty("X-Device-UUID",config.getString("device_uuid"))
            conn.setRequestProperty("X-Device-Token",config.getString("device_token"))
            conn.setRequestProperty("X-Webhook-Secret",config.getString("webhook_secret"))
            conn.setRequestProperty("X-MFS-Config-ID",config.getLong("receiver_id").toString())
            val bytes=event.toString().toByteArray(Charsets.UTF_8)
            conn.setFixedLengthStreamingMode(bytes.size)
            if(MfsEventQueue.settings(this)?.optString("generation")!=generation)break
            conn.outputStream.use { it.write(bytes) }
            when(val status=conn.responseCode) {
              200,201,202 -> {
                val buffer=ByteArray(4097)
                val count=conn.inputStream.use { input ->
                  var size=0
                  while(size<buffer.size) {
                    val n=input.read(buffer,size,buffer.size-size)
                    if(n<=0)break
                    size+=n
                  }
                  size
                }
                val response=if(count<=4096)runCatching { JSONObject(String(buffer,0,count,Charsets.UTF_8)) }.getOrNull() else null
                if(response?.optBoolean("success")!=true || response.optString("ack")!=id){retry=true;break}
              }
              401 -> { MfsEventQueue.stopIfCurrent(this,generation);break }
              403 -> {
                val rejected=conn.errorStream?.use { stream ->
                  val buffer=ByteArray(4097)
                  var size=0
                  while(size<buffer.size) {
                    val n=stream.read(buffer,size,buffer.size-size)
                    if(n<=0)break
                    size+=n
                  }
                  size<=4096 && runCatching { JSONObject(String(buffer,0,size,Charsets.UTF_8)).optString("status")=="REJECTED_SPOOF" }.getOrDefault(false)
                } ?: false
                if(!rejected){MfsEventQueue.stopIfCurrent(this,generation);break}
              }
              400,409,422 -> Unit // terminal rejected evidence, never converted into posting
              else -> { retry=status==408||status==429||status>=500;break }
            }
            if(!MfsEventQueue.remove(this,generation,id)) {
              // A failed durable removal may leave an acknowledged row pending.
              // The final generation-fenced check prevents retrying a retired enrollment.
              retry=true
              break
            }
            // New receipts can arrive while draining the bounded batch.
            if(attempt==23)retry=true
          } finally { connection=null;conn.disconnect() }
        }
      } catch (_:Exception) { retry=true }
      finally { if(!Thread.currentThread().isInterrupted)jobFinished(params,retry && MfsEventQueue.first(this,generation)!=null) }
    }
    return true
  }
  override fun onStopJob(params:JobParameters):Boolean {
    task?.cancel(true)
    connection?.disconnect()
    return true
  }
  override fun onDestroy(){executor.shutdownNow();connection?.disconnect();super.onDestroy()}
  companion object {
    private const val JOB=704122
    fun schedule(context:Context) {
      val service=context.getSystemService(JobScheduler::class.java) ?: return
      if(service.getPendingJob(JOB)!=null)return
      service.schedule(JobInfo.Builder(JOB,ComponentName(context,MfsWebhookWorker::class.java))
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setBackoffCriteria(15_000,JobInfo.BACKOFF_POLICY_EXPONENTIAL).build())
    }
    fun cancel(context:Context){ context.getSystemService(JobScheduler::class.java)?.cancel(JOB) }
  }
}
