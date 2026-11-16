package com.xiaoyun.mesh
import org.json.*
/** Short utterance arbitration across microphones. No audio or voiceprint is broadcast. */
class VoiceArbiter(val node:MeshNode){
 private data class Offer(val body:JSONObject,val result:java.util.concurrent.CompletableFuture<JSONObject>)
 private val pending=ArrayList<Offer>()
 private var collecting=false

 fun offer(body:JSONObject):JSONObject{
  require(node.running&&body.getString("owner")==body.optString("_sender")){"语音认领来源无效"}
  require(kotlin.math.abs(System.currentTimeMillis()-body.getLong("started_ms"))<120000){"语音认领已过期"}
  val result=java.util.concurrent.CompletableFuture<JSONObject>()
  synchronized(this){
   require(pending.size<32){"语音认领繁忙"}
   pending.add(Offer(body,result))
   if(!collecting){
    collecting=true
    node.pool.submit{
     Thread.sleep(260)
     synchronized(this){
      collecting=false
      val batch=pending.sortedWith(compareByDescending<Offer>{it.body.optInt("quality").coerceIn(0,7)}.thenBy{it.body.getString("owner")}.thenBy{it.body.optString("input_device")})
      pending.clear()
      for(candidate in batch)try{candidate.result.complete(vote(candidate.body))}catch(e:Exception){candidate.result.completeExceptionally(e)}
     }
    }
   }
  }
  return result.get(2,java.util.concurrent.TimeUnit.SECONDS)
 }
 init{node.store.db.execSQL("CREATE TABLE IF NOT EXISTS voice_claims(fingerprint TEXT PRIMARY KEY,owner TEXT,request_id TEXT,started INTEGER,seen INTEGER)");runCatching{node.store.db.execSQL("ALTER TABLE voice_claims ADD COLUMN normalized TEXT NOT NULL DEFAULT ''")};runCatching{node.store.db.execSQL("ALTER TABLE voice_claims ADD COLUMN input_device TEXT NOT NULL DEFAULT ''")};node.store.db.execSQL("CREATE INDEX IF NOT EXISTS voice_claims_recent ON voice_claims(started,seen)")}
 @Synchronized fun vote(b:JSONObject):JSONObject{
  val hash=b.getString("fingerprint");require(hash.matches(Regex("[a-f0-9]{64}")));val owner=b.getString("owner");require(owner in (node.prefs.getStringSet("members",setOf(node.id))!!+node.id));val request=b.getString("request_id");require(request.length in 1..80);val started=b.getLong("started_ms");val now=System.currentTimeMillis()
  val input=b.optString("input_device").take(128);val normalized=b.optString("normalized").take(512);val config=node.store.get("config/voice")?.optJSONObject("value");val window=(config?.optLong("dedupWindowMs",3500)?:3500).coerceIn(500,10000);val threshold=(config?.optDouble("dedupSimilarity",.84)?:.84).coerceIn(.75,1.0)
  if(normalized.isNotBlank())node.store.db.rawQuery("SELECT owner,normalized FROM voice_claims WHERE (owner<>? OR (?<>'' AND input_device<>'' AND input_device<>?)) AND started BETWEEN ? AND ? AND seen>? ORDER BY seen DESC LIMIT 32",arrayOf(owner,input,input,(started-window).toString(),(started+window).toString(),(now-120000).toString())).use{c->while(c.moveToNext())if(c.getString(1).isNotBlank()&&VoiceSimilarity.matches(normalized,c.getString(1),threshold))return JSONObject().put("granted",false).put("owner",c.getString(0)).put("similar",true)}
  val old=node.store.db.rawQuery("SELECT owner,request_id,started,seen FROM voice_claims WHERE fingerprint=?",arrayOf(hash)).use{c->if(c.moveToFirst())JSONObject().put("owner",c.getString(0)).put("request_id",c.getString(1)).put("started_ms",c.getLong(2)).put("seen",c.getLong(3))else null}
  if(old!=null&&now-old.getLong("seen")<120000&&old.getString("owner")!=owner&&kotlin.math.abs(started-old.getLong("started_ms"))<2500)return JSONObject().put("granted",false).put("owner",old.getString("owner"))
  node.store.db.execSQL("INSERT OR REPLACE INTO voice_claims(fingerprint,owner,request_id,started,seen,normalized,input_device) VALUES(?,?,?,?,?,?,?)",arrayOf(hash,owner,request,started,now,normalized,input));node.store.db.execSQL("DELETE FROM voice_claims WHERE seen<?",arrayOf(now-120000));return JSONObject().put("granted",true)
 }
 fun claim(text:String,started:Long,input:String="",quality:Int=0):Boolean{
  val peers=node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000&&it.optJSONObject("resources")?.optBoolean("voice_claim_vote",true)!=false}.distinctBy{it.optString("id")};if(peers.isEmpty()&&node.voiceDialogues().size==1)return true
  val keyword=node.wakeKeyword();val normalized=VoiceSimilarity.normalize(text,keyword).ifBlank{"__wake__"}
  val hash=java.security.MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray()).joinToString(""){"%02x".format(it)};val ids=(listOf(node.id)+peers.map{it.optString("id")}).sorted()
  val b=JSONObject().put("purpose","voice").put("fingerprint",hash).put("normalized",normalized.take(512)).put("owner",node.id).put("request_id",java.util.UUID.randomUUID().toString()).put("started_ms",started).put("input_device",input)
  if(peers.all{it.optJSONObject("resources")?.optInt("voice_coordination")==1}){
   b.put("purpose","voice.offer").put("quality",quality)
   return try{
    val coordinator=ids.first()
    val answer=if(coordinator==node.id)offer(b.put("_sender",node.id))else node.http(peers.first{it.optString("id")==coordinator}.getString("url")+"/lease",b,node.key())
    answer.optBoolean("granted")
   }catch(e:Exception){node.record("voice_coordination_error",JSONObject().put("input_device",input).put("error",e.message));false}
  }
  Thread.sleep((ids.indexOf(node.id)*120).toLong());var grants=0;var denied=false
  fun accept(r:JSONObject){if(r.optBoolean("granted"))grants++ else denied=true};for(voter in ids){if(voter==node.id)accept(vote(b))else{val peer=peers.firstOrNull{it.optString("id")==voter}?:continue;try{accept(node.http(peer.getString("url")+"/lease",b,node.key()))}catch(_:Exception){}};if(denied)return false}
  val majority=(node.prefs.getStringSet("members",setOf(node.id))!!.size/2)+1
  if(grants>=majority)return true
  // A network partition may still answer locally; hardware writes retain their separate quorum guard.
  return !denied
 }
}
