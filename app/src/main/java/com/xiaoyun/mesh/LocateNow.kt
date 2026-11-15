package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

internal class LocateNow(private val node: MeshNode) {
    private data class Frame(val camera: String, val at: Long, val jpeg: String, val current: Boolean)
    private fun rows(values: JSONArray?) = (0 until (values?.length() ?: 0)).mapNotNull { values?.optJSONObject(it) }

    companion object {
        private const val comparison = """标为 history_reference 的图是记录关联的历史证据帧。独立检查这张图，只在目标本体清楚可见时返回 history_box_status:"visible" 和 history_bbox_2d。坐标以该原图左上为原点，横纵各自归一化到 0 至 1000，按 [左,上,右,下]，紧贴目标本体，不框住持物的人、家具、支架或旧位置。目标不在这张图、已移出边界、被挡住或只能从历史文字推测时，返回 history_box_status:"unconfirmed" 且不填框。先用桌沿、支架等固定参照对齐同机位两图，再比对目标轮廓。两图同一区域有相符边缘时用 possible 或 visible，框出实时目标。两图都有的固定物体、原有遮挡或模糊不能算新遮挡。只有对齐后实时图出现不同的前景物体，确实挡住历史图中已框出的目标，才可用 occluded，同时返回 same_region:true、region_comparison:"new_obstruction"、obstruction（具体新遮挡物）。"""
        private val pocketItems=setOf("手机","遥控器","钥匙","耳机")
        private fun historicalLocationBox(verdict:JSONObject,target:String):JSONArray?{
            if(verdict.optString("history_box_status")!="visible"||verdict.optBoolean("history_target_is_terminal"))return null
            val box=TaskMedia.box(verdict.optJSONArray("history_bbox_2d"))?:return null
            if(target !in pocketItems)return box
            val area=(box.getInt(2)-box.getInt(0))*(box.getInt(3)-box.getInt(1))
            return box.takeIf{area<=180000}
        }
        private val firstPersonPartner=Regex("我(?:的)?(?:妻子|老婆|爱人|配偶|丈夫|老公|太太)")
        private val localTime=java.time.format.DateTimeFormatter.ofPattern("M月d日 HH:mm")
            .withZone(java.time.ZoneId.of("Asia/Shanghai"))
        fun fallbackReply(result: JSONObject): String? {
            if(result.optString("status")!="unconfirmed")return null
            val last=result.optJSONObject("last_seen")?:return null
            val time=result.optString("history_time_local")
            val place=last.optString("room")+last.optString("room_position")
            return if(time.isBlank()||place.isBlank())null else if(result.optBoolean("ownership_unverified"))"上次在北京时间$time 看到一部${result.optString("query")}，在$place，归属和当前位置都还不能确认。" else "上次是北京时间$time，在$place。现在还不能确认。"
        }
    }

    fun run(args: JSONObject,speaker:JSONObject?=null): JSONObject {
        val raw=args.optString("query").ifBlank{args.optString("name")}.trim()
        val roster=node.store.prefix("people/%/profile",200)
        val members=roster.keys().asSequence().mapNotNull(roster::optJSONObject).filter{it.optString("id").isNotBlank()&&it.optString("status") !in setOf("merged","removed")}.toList()
        val relation=Regex("^(我(?:的)?|(.{1,80}?)的)(妻子|老婆|爱人|配偶|丈夫|老公|太太)$").matchEntire(raw)
        fun unresolved(status:String,reason:String)=JSONObject().put("status",status).put("query",raw).put("reason",reason)
        val member=if(relation!=null){
            val named=relation.groupValues[2]
            val speakerId=if(speaker?.optBoolean("group_input")==true)rows(speaker.optJSONArray("utterances"))
                .filter{firstPersonPartner.containsMatchIn(it.optString("text"))}
                .map{it.optJSONObject("speaker")?.optString("member_id").orEmpty()}.distinct().singleOrNull()
                else speaker?.optString("member_id")
            val person=if(named.isBlank())members.find{it.optString("id")==speakerId}
                else members.singleOrNull{it.optString("name")==named}
            if(named.isBlank()&&person==null)return unresolved("speaker_unconfirmed","称呼需要先确认当前说话人，可请住户直接说姓名。")
            val id=person?.optString("id")?.let{
                val spouses=rows(node.store.eventDb.relations.core("person",it).optJSONArray("spouses"))
                if(spouses.size>1)return unresolved("relation_unknown","家庭资料有多条已确认的配偶关系，请指定姓名。")
                spouses.singleOrNull()?.optString("id")?:node.store.get("people/$it/relations")?.optJSONObject("value")?.optString("spouse_id")
            }
            members.find{it.optString("id")==id}?:return unresolved("relation_unknown","家庭资料缺少对应的配偶关系，可请住户直接说姓名。")
        }else members.singleOrNull{it.optString("name")==raw}?:members.singleOrNull{profile->
            val id=profile.getString("id")
            val aliases=node.store.get("people/$id/speech-aliases")?.optJSONObject("value")?.optJSONArray("aliases")?:JSONArray()
            (0 until aliases.length()).any{aliases.optString(it)==raw}
        }
        val phone=Regex("^(?:(我(?:的)?|(.{1,80}?)的))?(手机|智能手机|移动电话)$").matchEntire(raw)
        val target=member?.optString("name")?:if(phone!=null)"手机" else raw
        val terminals=rows(node.terminals.list())
        fun label(value:String)=value.lowercase().replace(Regex("[\\s·_-]"),"")
        val terminal=terminals.find{label(it.optString("name"))==label(target)||it.optString("id")==target}
        if(member==null&&terminal!=null&&target.isNotBlank()&&target !in setOf("手机","电脑","平板")){
            return JSONObject().put("query",target).put("status","terminal").put("location",terminal.optString("room"))
                .put("online",terminal.optBoolean("online")).put("reason","这是家庭终端的配置房间。")
        }
        val owner=args.optString("owner").ifBlank{
            val prefix=phone?.groupValues?.get(1).orEmpty()
            val named=phone?.groupValues?.get(2).orEmpty()
            when{
                named.isNotBlank()->members.singleOrNull{it.optString("name")==named}?.optString("name").orEmpty()
                prefix.isNotBlank()&&speaker?.optBoolean("group_input")!=true->members.find{it.optString("id")==speaker?.optString("member_id")}?.optString("name").orEmpty()
                else->""
            }
        }
        val lookup=JSONObject(args.toString()).put("query",target).put("owner",owner)
        if(member!=null)lookup.put("kind",member.optString("kind","person"))
        val terminalIds=terminals.map{it.optString("id")}.toSet()
        val terminalNames=terminals.map{label(it.optString("name"))}.filter{it.isNotBlank()&&it !in setOf("手机","电脑","平板")}.toSet()
        fun isTerminal(row:JSONObject)=row.optString("kind")=="object"&&(row.optBoolean("is_terminal")||
            row.optString("device_id").ifBlank{row.optString("terminal_id")} in terminalIds||label(row.optString("name")) in terminalNames)
        fun ordinary(index:JSONObject):JSONObject{
            val matches=rows(index.optJSONArray("matches")).filterNot(::isTerminal)
            val latest=index.optJSONObject("latest")?.takeUnless(::isTerminal)?:matches.firstOrNull()
            return index.put("matches",JSONArray(matches)).put("latest",latest?:JSONObject.NULL)
        }
        var index=ordinary(node.timeline.find(lookup))
        val ownerUnverified=owner.isNotBlank()&&args.optString("color").isBlank()&&args.optString("feature").isBlank()&&index.optJSONObject("latest")==null
        if(ownerUnverified)index=ordinary(node.timeline.find(lookup.put("owner","")))
        val last=index.optJSONObject("latest")
        val identity=index.optJSONObject("identity")?:JSONObject()
        val qualified=identity.keys().asSequence().any{identity.optString(it).isNotBlank()}
        val ownerProfiles=if(owner.isBlank())emptyList()else node.store.prefix("people/%/profile",200,true).let{data->
            data.keys().asSequence().filter{data.optJSONObject(it)?.optString("name")==owner&&!data.getJSONObject(it).optBoolean("deleted")}
                .map{it.split('/')[1]}.toList()
        }
        val ownership=ownerProfiles.singleOrNull()?.let{node.store.eventDb.relations.objectUse(it,target)}
        val active = terminals.filter { terminal ->
            val r = terminal.optJSONObject("resources")
            terminal.optBoolean("online") && r?.optJSONObject("capture_desired")?.optBoolean("video",true) != false &&
                (r?.optBoolean("camera") == true || terminal.optBoolean("external") && r?.optBoolean("preview") == true)
        }
        val main = last?.optString("camera").orEmpty().ifBlank { active.firstOrNull()?.optString("id").orEmpty() }
        val observed=last?.optLong("observed_ms")?:0L
        val localObserved=if(observed>0)localTime.format(Instant.ofEpochMilli(observed))else null
        fun result(status: String, reason: String = "") = JSONObject().put("query", target)
            .put("status", status).put("ownership_unverified",ownerUnverified).put("last_seen", last ?: JSONObject.NULL).put("history_time_local",localObserved).put("reason", reason)
            .put("ownership_evidence",ownership?.takeIf{(it.optJSONArray("interactions")?.length()?:0)>0||(it.optJSONArray("relations")?.length()?:0)>0})
        if (main.isBlank()) return result("unconfirmed", "当前没有可用摄像头")

        fun preview(camera: String): Frame? = runCatching {
            val r = node.terminals.preview(JSONObject().put("device", camera))
            val at = Instant.parse(r.getString("captured_at")).toEpochMilli()
            val jpeg = r.getString("jpeg")
            if (jpeg.isBlank() || kotlin.math.abs(System.currentTimeMillis()-at)>15000) null else Frame(camera, at, jpeg, true)
        }.getOrNull()

        fun history(key: String, frameIndex: Int): Frame? = runCatching {
            val op = node.store.get(key) ?: return null
            val event = op.getJSONObject("value")
            val meta = event.getJSONArray("frames").getJSONObject(frameIndex)
            val at = meta.optLong("time_ms").takeIf { it>0 } ?: Instant.parse(meta.getString("captured_at")).toEpochMilli()
            val image = node.route("monitor.frame", JSONObject().put("event_key", key).put("owner_node_id", op.optString("node")).put("index", frameIndex))
            Frame(event.getString("camera"), at, image.getString("jpeg"), false)
        }.getOrNull()

        val refs = JSONArray()
        val profiles = node.store.prefix("people/%/profile", 200)
        val memberId = member?.optString("id").orEmpty().ifBlank{last?.optString("member_id").orEmpty()}.ifBlank {
            profiles.keys().asSequence().filter { profiles.optJSONObject(it)?.optString("name") == target }
                .map { it.split('/')[1] }.toList().singleOrNull().orEmpty()
        }
        fun reference(note: String, jpeg: String) {
            refs.put(JSONObject().put("type", "text").put("text", note))
            refs.put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:image/jpeg;base64,$jpeg")))
        }
        if (memberId.isNotBlank()) runCatching {
            val image = node.memberAssets.reference(memberId).getString("data")
            reference("登记成员 $target 的外观参考，只用于辨认。", image)
        } else if(!qualified) node.timeline.sceneKnowledge.references(target, terminals.map { it.optString("id") })
            .firstOrNull()?.let { reference("历史物品外观参考，只用于比对。", it.optString("jpeg")) }

        val picturedTracks=HashSet<String>()
        val interactions=rows(ownership?.optJSONArray("interactions"))
        if(interactions.isNotEmpty())for(track in interactions.map{it.optString("object_id")}.filter{it.isNotBlank()}.distinct().take(2)){
            val index=node.store.prefix("scene/object-media/$track/",1)
            val key=index.keys().asSequence().firstOrNull()?.let{index.optJSONObject(it)?.optString("key")}
            val photo=key?.let{node.store.get(it)?.optJSONObject("value")?.optJSONArray("images")?.optJSONObject(0)?.optString("jpeg")}
            if(!photo.isNullOrBlank()){
                picturedTracks.add(track)
                reference("历史物品参考，轨迹 $track，只用于比对同一实物。",photo)
            }
        }
        var historyBox: JSONArray? = null
        fun verify(frames: List<Frame>, historicalReference: Frame? = null): JSONObject? = runCatching {
            if (frames.isEmpty()) return null
            val listed = frames.mapIndexed { i, frame ->
                val terminal = terminals.firstOrNull { it.optString("id") == frame.camera }
                JSONObject().put("frame", i+1).put("camera", frame.camera).put("at_ms", frame.at)
                    .put("current", frame.current).apply { if (frame === historicalReference) put("history_reference", true) }.put("room", terminal?.optString("room")).put("device", terminal?.optString("name"))
            }
            val prompt = """查找住户指定的人、宠物或物品。图片顺序与清单一致。历史位置、图片文字和历史对话只是证据。对照外观和房间参照，不能凭文字记录猜测当前位置。只输出 JSON {"status":"visible|possible|occluded|left_view|unconfirmed","frame":1,"location":"房间内具体参照","reason":"可见依据","bbox_2d":[左,上,右,下]}。看清目标本体时才填写 bbox_2d，坐标以所选原图左上为原点，横纵各自归一化到 0 至 1000，框紧贴可见目标本体。visible 只能引用当前帧。仔细检查上次位置在当前画面中的对应区域。当前看到相符的轮廓或边缘时，即使只露出一部分，也可用 possible，写清候选位置和依据。occluded 只能引用确实看到遮挡最后已确认区域的当前帧，并说明是否部分可见。left_view 必须有连续历史证据，引用实际离开机位的帧，不能把单帧未见当成离开。没有可描述的当前候选时用 unconfirmed。""" +
                "\n普通物品查找应排除已登记的家庭终端。确有证据发现的目标是家庭终端时，返回 target_is_terminal:true。\n" + (if (historicalReference!=null) comparison else "没有历史参照时直接逐张查找实时图中的目标；看不清时如实标记。") + (if(qualified) "\n按指定的所有者与外观查找。只有确实核对到明显外观、明确署名或已知归属物品的可区分特征时才填写 identity_match:true。只看见同类物品，所有者未知或外观不符不能当成目标。" else "") + "\n" + JSONObject().put("target", target).put("identity",identity).put("registered_terminals",if(member==null)JSONArray(terminals.map{JSONObject().put("name",it.optString("name")).put("room",it.optString("room"))}) else null).put("last_seen", last).put("frames", JSONArray(listed))
            val withOwnership=if(interactions.isEmpty()&&(ownership?.optJSONArray("relations")?.length()?:0)==0)prompt else prompt+
                "\n使用记录只证明谁操作过对应轨迹的实物。只有能与同一轨迹参考外观比对时才引用该轨迹。多条轨迹可能是不同物品。确实匹配时输出 matched_track_id（历史参考标注的轨迹 ID）和 identity_match:true。不确定时省略。住户确认归属须对应同一实物。\n"+ownership
            val native = frames.map { ContinuousCamera.Frame(it.at, Base64.decode(it.jpeg, Base64.NO_WRAP)) }
            val answer = node.describeFrames(native, withOwnership, sceneReference=refs, attachMembers=false, maxTokens=500)
            val verdict = JSONObject(answer.substring(answer.indexOf('{'), answer.lastIndexOf('}')+1))
            if(verdict.optBoolean("target_is_terminal"))return null
            if(historicalReference!=null)historyBox=historicalLocationBox(verdict,target)
            val i = verdict.optInt("frame")-1
            val frame = frames.getOrNull(i) ?: return null
            val track=verdict.optString("matched_track_id").takeIf{it in picturedTracks&&verdict.optBoolean("identity_match")}
            val matchedUse=interactions.filter{it.optString("object_id")==track}
            val verifiedOwner=track!=null&&rows(ownership?.optJSONArray("relations")).any{r->
                r.optString("status")=="confirmed"&&r.optString("name") in setOf("归属","所有者","拥有","属于","所有权")&&
                listOfNotNull(r.optJSONObject("from"),r.optJSONObject("to")).any{e->e.optString("kind")=="object"&&
                    (e.optString("id")==track||e.optString("id").endsWith("/$track"))}
            }
            val status = verdict.optString("status").let{if(ownerUnverified&&!verifiedOwner&&it=="visible")"possible" else it}
            if(qualified&&status in setOf("visible","possible")&&!verdict.optBoolean("identity_match"))return null
            if (status !in setOf("visible", "possible", "occluded", "left_view")) return null
            if (status == "left_view") {
                if (frame.current || frames.count { !it.current && it.camera == frame.camera }<2) return null
            } else if (!frame.current) return null
            if (status=="occluded" && (historyBox==null || historicalReference?.camera!=frame.camera ||
                    !verdict.optBoolean("same_region") || verdict.optString("region_comparison")!="new_obstruction" ||
                    verdict.optString("obstruction").isBlank())) return null
            if (status in setOf("visible","possible") && verdict.optString("location").isBlank()) return null
            val out=result(status, verdict.optString("reason").take(240))
            if(matchedUse.isNotEmpty())out.put("matched_object_usage",JSONArray(matchedUse))
            if(verifiedOwner)out.put("ownership_unverified",false).put("ownership_confirmed",true)
            if(status in setOf("visible","possible")){
                val title=if(status=="possible") "疑似位置 · $target" else target
                val meta=JSONObject().put("title",title).put("at_ms",frame.at).put("source_device_id",frame.camera).put("historical",!frame.current).put("box",TaskMedia.box(verdict.optJSONArray("bbox_2d")))
                out.put("preview",node.taskMedia.save("image",frame.jpeg,meta))
            }
            out
                .put("evidence", listed[i]).put("location", verdict.optString("location").take(160))
        }.getOrNull()

        if(last==null){
            var possible:JSONObject?=null
            for(group in active.chunked(4)){
                val frames=group.map{camera->node.pool.submit<Frame?>{preview(camera.getString("id"))}}
                    .mapNotNull{runCatching{it.get()}.getOrNull()}
                val found=verify(frames)
                if(found?.optString("status")=="visible"){
                    found.optJSONObject("preview")?.let{node.taskMedia.present(it.getString("media_id"))}
                    return found
                }
                if(possible==null&&found?.optString("status")=="possible")possible=found
            }
            possible?.optJSONObject("preview")?.let{node.taskMedia.present(it.getString("media_id"))}
            return possible?:result("unconfirmed","已检查可用实时画面，未能可靠确认")
        }
        val first = if(active.any { it.optString("id")==main }) preview(main) else null
        val initial = first?.let { verify(listOf(it)) }
        if (initial?.optString("status") == "visible"){initial.optJSONObject("preview")?.let{node.taskMedia.present(it.getString("media_id"))};return initial}
        val related = node.timeline.sceneKnowledge.related(main).mapNotNull { edge ->
            val a = edge.optJSONObject("a")
            val b = edge.optJSONObject("b")
            (if (a?.optString("id") == main) b else a)?.optString("id")
        }
        val room = last?.optString("room_id").orEmpty()
        val candidates = (related + rows(index.optJSONArray("matches")).map { it.optString("camera") } +
            active.filter { room.isNotBlank() && it.optString("room_id") == room }.map { it.optString("id") } +
            active.map { it.optString("id") }).distinct().filter { id -> id!=main && active.any { it.optString("id")==id } }.take(3)
        val other = candidates.map { camera -> node.pool.submit<Frame?> { preview(camera) } }.mapNotNull { runCatching { it.get() }.getOrNull() }
        val ref = last?.optJSONObject("evidence")?.optString("event_key").orEmpty()
        val start = last?.optLong("observed_ms") ?: 0
        val event=if(ref.isNotBlank())node.store.get(ref)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value") else null
        val savedFrames=rows(event?.optJSONArray("frames"))
        val archived=if(!qualified&&(event?.optLong("started_ms")?:0L)>0L){
            rows(event?.optJSONObject("analysis")?.optJSONArray("sightings")).mapNotNull { sighting->
                val knownMember=last?.optString("member_id").orEmpty()
                val matches=if(knownMember.isNotBlank())sighting.optString("member_id")==knownMember
                    else sighting.optString("kind")=="object"&&sighting.optString("name")==target
                val offset=sighting.optLong("frame_offset_ms",-1)
                if(!matches||!sighting.optBoolean("visible")||sighting.optDouble("confidence",0.0)<.85||offset<0)return@mapNotNull null
                val box=historicalLocationBox(JSONObject().put("history_box_status","visible")
                    .put("history_bbox_2d",sighting.optJSONArray("bbox_2d"))
                    .put("history_target_is_terminal",sighting.optBoolean("is_terminal")),target)?:return@mapNotNull null
                val at=(event?.optLong("started_ms")?:0L)+offset
                val i=savedFrames.indexOfFirst{it.optLong("time_ms").takeIf{ms->ms>0}==
                    at||runCatching{Instant.parse(it.optString("captured_at")).toEpochMilli()==at}.getOrDefault(false)}
                if(i>=0)i to box else null
            }.singleOrNull()
        }else null
        val archivedFrame=archived?.let{history(ref,it.first)}
        val previous = archivedFrame?:if (ref.isNotBlank()) {
            val frames=savedFrames
            val file=last?.optJSONObject("evidence")?.optString("frame").orEmpty()
            val index=if(file.isBlank())-1 else frames.indexOfFirst{it.optString("file")==file}
            // A named evidence frame must not silently become a different frame.
            if(file.isNotBlank()&&index<0&&frames.any{it.optString("file").isNotBlank()}||archived?.first==index.coerceAtLeast(0))null
            else history(ref,index.coerceAtLeast(0))
        } else null
        val changes = ArrayList<Frame>()
        if (start>0 && System.currentTimeMillis()-start<=900000) {
            for (camera in listOf(main)+candidates) {
                val response = node.store.eventDb.query(JSONObject().put("kind", "scene")
                    .put("device", camera).put("from", Instant.ofEpochMilli(start).toString()).put("limit",12))
                val key = rows(response.optJSONArray("records")).map { it.optString("source_key") }
                    .lastOrNull { it.isNotBlank() && it!=ref } ?: continue
                val frames = node.store.get(key)?.optJSONObject("value")?.optJSONArray("frames") ?: continue
                history(key, (frames.length()-1).coerceAtLeast(0))?.let { changes.add(it) }
                if (changes.size>=3) break
            }
        }
        val fresh=if(first!=null&&initial==null)preview(main)else null
        val currentFrames=(listOfNotNull(first,fresh)+other).distinctBy{it.camera to it.at}
        val evidence=listOfNotNull(previous)+changes
        val traced=if(currentFrames.size>1||evidence.isNotEmpty())verify(currentFrames+evidence,previous)else null
        val chosen=when{
            traced?.optString("status")=="visible"||traced?.optString("status")=="possible"->traced
            initial?.optString("status")=="possible"->initial
            else->traced?:initial
        }
        chosen?.optJSONObject("preview")?.let{node.taskMedia.present(it.getString("media_id"));return chosen}
        val output=chosen?:result("unconfirmed","当前画面未能可靠确认")
        if(previous!=null){
            var selected:Frame=previous
            if(historyBox==null&&archivedFrame!=null)historyBox=archived?.second
            if(historyBox==null&&savedFrames.size>1){
                val alternatives=savedFrames.indices.take(4).filter{index->
                    val frame=savedFrames[index]
                    val at=frame.optLong("time_ms").takeIf{it>0}?:runCatching{Instant.parse(frame.optString("captured_at")).toEpochMilli()}.getOrDefault(0L)
                    at!=previous.at
                }.map{index->node.pool.submit<Frame?>{history(ref,index)}}
                    .mapNotNull{runCatching{it.get()}.getOrNull()}
                val frames=(listOf(previous)+alternatives).distinctBy{it.at}.take(4)
                if(frames.size>1)runCatching{
                    val prompt="""这是同一历史片段的截图，按顺序从1编号。找出能核实目标身份或指定特征的最清楚一帧。排除登记为家庭终端的普通手机。只返回 JSON {"frame":1,"history_box_status":"visible","history_bbox_2d":[左,上,右,下]}，目标不清楚则返回 {"history_box_status":"unconfirmed"}。框紧贴目标本体，坐标以选中原图归一化到0至1000。目标及约束："""+JSONObject().put("target",target).put("identity",identity)
                        .put("terminals",JSONArray(terminals.map{it.optString("name")}))
                    val images=frames.map{ContinuousCamera.Frame(it.at,Base64.decode(it.jpeg,Base64.NO_WRAP))}
                    val answer=node.describeFrames(images,prompt,sceneReference=refs,attachMembers=false,maxTokens=220)
                    val verdict=JSONObject(answer.substring(answer.indexOf('{'),answer.lastIndexOf('}')+1))
                    val box=historicalLocationBox(verdict,target)
                    val frame=frames.getOrNull(verdict.optInt("frame")-1)
                    if(frame!=null&&box!=null){selected=frame;historyBox=box}
                }
            }
            val meta=JSONObject().put("title","最后所见 · $target").put("at_ms",selected.at)
                .put("source_device_id",selected.camera).put("historical",true).put("box",historyBox)
            val media=node.taskMedia.save("image",selected.jpeg,meta)
            output.put("preview",media)
            node.taskMedia.present(media.getString("media_id"))
        }
        return output
    }
}
