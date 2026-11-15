package com.xiaoyun.mesh
import org.json.JSONObject
import android.util.Base64
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
class MeshCrypto(val secret:()->String){
 private val seen=java.util.Collections.synchronizedMap(object:LinkedHashMap<String,Boolean>(2048,.75f,true){override fun removeEldestEntry(e:MutableMap.MutableEntry<String,Boolean>?)=size>2048})
 fun token()=MessageDigest.getInstance("SHA-256").digest(("mesh-auth:"+secret()).toByteArray()).joinToString(""){"%02x".format(it)}
 fun seal(value:JSONObject,path:String):JSONObject{val iv=ByteArray(12);SecureRandom().nextBytes(iv);val cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.ENCRYPT_MODE,SecretKeySpec(MessageDigest.getInstance("SHA-256").digest(secret().toByteArray()),"AES"),GCMParameterSpec(128,iv));cipher.updateAAD(path.toByteArray());return JSONObject().put("sealed",Base64.encodeToString(iv+cipher.doFinal(value.toString().toByteArray()),Base64.NO_WRAP))}
 fun open(value:JSONObject,path:String,replayCheck:Boolean=false):JSONObject{val packed=Base64.decode(value.getString("sealed"),Base64.NO_WRAP);require(packed.size>=28);val iv=packed.copyOfRange(0,12);val nonce=Base64.encodeToString(iv,Base64.NO_WRAP);if(replayCheck)require(!seen.containsKey(nonce)){"重放请求"};val cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.DECRYPT_MODE,SecretKeySpec(MessageDigest.getInstance("SHA-256").digest(secret().toByteArray()),"AES"),GCMParameterSpec(128,iv));cipher.updateAAD(path.toByteArray());val decoded=JSONObject(String(cipher.doFinal(packed.copyOfRange(12,packed.size))));if(replayCheck)seen[nonce]=true;return decoded}
}
