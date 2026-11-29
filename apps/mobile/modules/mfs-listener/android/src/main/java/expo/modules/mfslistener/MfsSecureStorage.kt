package expo.modules.mfslistener

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class MfsSecureStorage(context: Context) {
  private val prefs = context.getSharedPreferences("mfs_listener_local_v1",Context.MODE_PRIVATE)
  private val alias = "MfsListener_local_v1"
  private fun key(): SecretKey {
    val ks=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getKey(alias,null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run {
      init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true).build())
      generateKey()
    }
  }
  fun read(name:String): JSONObject? = synchronized(lock) {
    runCatching {
      val raw=Base64.decode(prefs.getString(name,null) ?: return@synchronized null,Base64.NO_WRAP)
      require(raw.size>28)
      val cipher=Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,raw.copyOfRange(0,12)))
      cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
      JSONObject(String(cipher.doFinal(raw,12,raw.size-12),Charsets.UTF_8))
    }.getOrNull()
  }
  fun write(name:String,value:JSONObject): Boolean = synchronized(lock) {
    runCatching {
      val cipher=Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE,key())
      require(cipher.iv.size==12)
      cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
      val raw=cipher.iv+cipher.doFinal(value.toString().toByteArray(Charsets.UTF_8))
      prefs.edit().putString(name,Base64.encodeToString(raw,Base64.NO_WRAP)).commit()
    }.getOrDefault(false)
  }
  fun clear(): Boolean = synchronized(lock) {
    if(runCatching { prefs.edit().clear().commit() }.getOrDefault(false))return@synchronized true
    // A failed preference commit can leave ciphertext on disk after restart.
    // Invalidate only this listener's dedicated key, not the ERP session store.
    // Old ciphertext cannot be decrypted using a subsequently generated key.
    runCatching {
      val ks=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      if(ks.containsAlias(alias))ks.deleteEntry(alias)
      !ks.containsAlias(alias)
    }.getOrDefault(false)
  }
  companion object { private val lock=Any() }
}
