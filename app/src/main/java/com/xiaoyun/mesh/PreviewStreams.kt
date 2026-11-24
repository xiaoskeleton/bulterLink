package com.xiaoyun.mesh

import android.util.Base64
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.net.Socket
import java.nio.ByteBuffer
import java.time.Instant
import org.json.JSONObject

internal const val meshPreviewPath = "/preview/stream"
internal const val clientViewerPath = "/household-client/v1/preview"

internal fun MeshNode.serveCameraStream(socket: Socket, request: JSONObject) {
    val source = request.getString("source")
    val sender = request.getString("_sender")
    require(sender in prefs.getStringSet("members",setOf(id))!! && !membership.removed(sender))
    val feed = externalInputs.feeds[source]
    if(source != id && feed == null){
        socket.getOutputStream().write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
        return
    }
    val out = socket.getOutputStream().buffered()
    out.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".toByteArray())
    out.flush()
    val initialKey = key()
    var delivered = 0L
    var sentAt = System.currentTimeMillis()
    while(running && key()==initialKey && !membership.removed(sender)){
        val frame=if(source==id)capture.latestPreview(delivered)else feed?.latestPreview(delivered)
        if(frame!=null){
            delivered=frame.time
            sentAt=System.currentTimeMillis()
            val packet=JSONObject().put("jpeg",Base64.encodeToString(frame.jpeg,Base64.NO_WRAP))
                .put("captured_at",Instant.ofEpochMilli(frame.time).toString()).put("camera",source).put("source",source)
            out.write((crypto.seal(packet,"$meshPreviewPath:frame").toString()+"\n").toByteArray())
            out.flush()
        } else if(System.currentTimeMillis()-sentAt>5000) break
        Thread.sleep(65)
    }
}

internal fun sealedCameraStream(base:String,path:String,key:MeshCrypto,selection:JSONObject,authorization:Boolean):InputStream {
    val http=URL(base+path).openConnection(Proxy.NO_PROXY) as HttpURLConnection
    try{
        http.connectTimeout=4000
        http.readTimeout=10000
        http.instanceFollowRedirects=false
        http.doOutput=true
        http.requestMethod="POST"
        http.setRequestProperty("Content-Type","application/json")
        if(authorization)http.setRequestProperty("Authorization","Bearer "+key.token())
        http.outputStream.use{it.write(key.seal(selection,path).toString().toByteArray())}
        check(http.responseCode==200){"该机位的视频流暂未就绪"}
        val input=http.inputStream.bufferedReader()
        return object:InputStream(){
            private var frame=ByteArray(0)
            private var offset=0
            private val single=ByteArray(1)
            override fun read():Int=if(read(single,0,1)<0)-1 else single[0].toInt() and 255
            override fun read(buffer:ByteArray,start:Int,length:Int):Int{
                if(length==0)return 0
                if(offset>=frame.size){
                    val line=input.readLine()?:return -1
                    require(line.length<=750000)
                    val packet=key.open(JSONObject(line),"$path:frame")
                    val source=packet.optString("source").ifBlank{packet.optString("camera").ifBlank{packet.optString("source_device_id")}}
                    require(source==selection.optString("source")){"视频帧机位与请求不符"}
                    val jpeg=Base64.decode(packet.getString("jpeg"),Base64.DEFAULT)
                    require(jpeg.size in 1..400000)
                    frame=ByteBuffer.allocate(4+jpeg.size).putInt(jpeg.size).put(jpeg).array()
                    offset=0
                }
                val count=minOf(length,frame.size-offset)
                frame.copyInto(buffer,start,offset,offset+count)
                offset+=count
                return count
            }
            override fun close(){http.disconnect();input.close()}
        }
    }catch(e:Exception){http.disconnect();throw e}
}

internal fun MeshNode.openCameraStream(source:String):InputStream {
    if(source==id)return capture.previewStream()
    externalInputs.feeds[source]?.let{feed->return lengthPrefixedPreview(feed::latestPreview){running&&feed.running}}
    val owner=if(externalInputs.source(source)!=null)externalInputs.ownerId(source)else source
    val candidate=peers.values.firstOrNull{it.optString("id")==owner&&it.optBoolean("trusted")&&
        System.currentTimeMillis()-it.optLong("seenAt")<8000&&it.optJSONObject("resources")?.optInt("preview_stream")==1}
        ?:throw IllegalStateException("来源终端需要更新后才能查看实时流")
    return sealedCameraStream(candidate.getString("url"),meshPreviewPath,crypto,
        JSONObject().put("_sender",id).put("source",source),true)
}
