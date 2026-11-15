package com.xiaoyun.mesh
import org.json.*
/** Generated, disabled configurations only. Never touches physical household devices. */
class HomePageChecks(val node:MeshNode){
 fun run():JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val patches=ReceiptOverlay();val request=JSONArray().put(JSONObject().put("did","fixture-purifier").put("siid",2).put("piid",1).put("value",true));val ack=JSONObject().put("result",JSONArray().put(JSONObject().put("did","fixture-purifier").put("siid",2).put("piid",1).put("code",0)))
  require(patches.accept("fixture-purifier",request,ack,1000).length()==1)
  fun fields(v:Boolean)=JSONArray().put(JSONObject().put("siid",2).put("piid",1).put("key","on").put("code",0).put("value",v))
  val stale=fields(false);require(patches.apply("fixture-purifier",stale,true,900,1100)&&stale.getJSONObject(0).getBoolean("value"));val match=fields(true);require(!patches.apply("fixture-purifier",match,true,1100,1200));require(!patches.active("fixture-purifier",1200))
  val rejected=JSONObject(ack.toString());rejected.getJSONArray("result").getJSONObject(0).put("code",-704042011);require(patches.accept("fixture-purifier",request,rejected,1300).length()==0);require(patches.accept("different-device",request,ack,1300).length()==0)
  patches.accept("fixture-purifier",request,ack,2000);val expired=fields(false);require(!patches.apply("fixture-purifier",expired,true,24000,24000)&&!expired.getJSONObject(0).getBoolean("value"))
  val at=java.time.Instant.now().toString();val key="events/fixture-monitor-"+java.util.UUID.randomUUID();node.route("put",JSONObject().put("key",key).put("value",JSONObject().put("kind","video_observation").put("camera","fixture-camera").put("at",at).put("timestamp",at).put("observation",JSONObject().put("caption","隔离生成画面记录 "+key).put("changes",JSONArray().put("蓝色方块移动")).toString())))
  val records=node.monitoring.records(JSONObject().put("query",key.substringAfterLast('/')));require(records.getJSONArray("records").length()==1&&records.getJSONArray("records").getJSONObject(0).getJSONObject("analysis").has("caption"))
  val rule=node.rules.save(JSONObject().put("condition","仅隔离测试，无实际事件").put("enabled",false).put("action",JSONObject().put("type","speak").put("text","不会执行")));val id=rule.getJSONObject("rule").getString("id");require(node.monitoring.tasks().getJSONObject("rules").has("rules/$id"));node.monitoring.removeRule(JSONObject().put("id",id));require(!node.rules.list().has("rules/$id"))
  val watchRule=node.rules.save(JSONObject().put("condition","隔离验证静止复核").put("enabled",false)
   .put("stillness",JSONObject().put("seconds",10).put("motionBudget",.12))
   .put("action",JSONObject().put("type","speak").put("text","不会执行"))).getJSONObject("rule")
  val watchId=watchRule.getString("id")
  require(node.monitoring.tasks().getJSONObject("rules").has("stillness-rules/$watchId")&&node.rules.operation(watchId,false)==null)
  node.monitoring.removeRule(JSONObject().put("id",watchId))
  require(node.rules.operation(watchId,true)==null)
  val decisions=mutableListOf<String>()
  val watches=StillnessWatches{decisions.add(it.getString("status"))}
  val requestWatch=JSONObject().put("reason","核对是否起身").put("seconds",10)
   .put("motionBudget",.12).put("bbox_2d",JSONArray(listOf(0,0,500,500))).put("event_id","fixture-event")
  watches.arm(JSONObject().put("stillness_watch",requestWatch),JSONArray(),10000,1,null,setOf("fixture-event"))
  watches.resolve(JSONObject().put("event_operations",JSONArray().put(JSONObject().put("action","end").put("event_id","fixture-event"))),12000)
  require(!watches.hasActive()&&decisions==listOf("event_resolved"))
  val member="fixture-import-"+java.util.UUID.randomUUID();node.route("member.create",JSONObject().put("memberId",member).put("name","隔离导入测试"));val v=JSONObject().put("memberId",member).put("legacy_member_id","fixture-old-id").put("origin","legacy-pc-v1").put("kind","voice").put("model","eres2netv2-common").put("embedding",JSONArray(List(192){if(it==0)1.0 else 0.0})).put("recorded_at",JSONObject.NULL).put("input_device_id","fixture-original-mic")
  val first=MemberMigration(node).importAsset(v);val second=MemberMigration(node).importAsset(v);require(second.getBoolean("deduplicated")&&first.getString("id")==second.getString("id"));val sample=node.voiceSamples.profile(member).getJSONArray("samples").getJSONObject(0);require(sample.isNull("recorded_at")&&sample.getString("input_device_id")=="fixture-original-mic");node.voiceSamples.remove(member,first.getString("id"));require(MemberMigration(node).importAsset(v).getBoolean("skipped_deleted"))
  val bitmap=android.graphics.Bitmap.createBitmap(32,32,android.graphics.Bitmap.Config.ARGB_8888);bitmap.eraseColor(android.graphics.Color.BLUE);val image=java.io.ByteArrayOutputStream();bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,90,image);bitmap.recycle();val bytes=image.toByteArray();val sha=java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){"%02x".format(it)}
  val picture=JSONObject().put("memberId",member).put("legacy_member_id","fixture-old-id").put("origin","legacy-pc-v1").put("kind","image").put("data",android.util.Base64.encodeToString(bytes,android.util.Base64.NO_WRAP)).put("sha256",sha).put("captured_at",at).put("input_device_id","fixture-original-camera").put("tier","tier_a");val imported=MemberMigration(node).importAsset(picture);require(imported.getBoolean("imported"));require(MemberMigration(node).importAsset(picture).getBoolean("deduplicated"));require(node.memberAssets.list(JSONObject().put("memberId",member)).getJSONArray("media").length()==1)
  return JSONObject().put("passed",true).put("generatedOnly",true).put("receiptImmediate",true).put("staleCloudReadDoesNotRollBack",true).put("failedReceiptRejected",true).put("confirmedReadClearsPending",true).put("expiresToActualState",true).put("analysisHistoryParsed",true).put("disabledRuleCrud",true).put("stillnessRuleCrudAndEventEnd",true).put("imageImportConvertsAndDeduplicates",true).put("voiceImportDeduplicates",true).put("unknownDateAndOriginalDevicePreserved",true).put("deletedImportNotResurrected",true)
 }
}
