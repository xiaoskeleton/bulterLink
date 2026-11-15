package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.time.Instant

internal class ModelTraces(private val dir:File) {
    private val maxBytes=64*1024*1024L
    private val validId=Regex("[a-fA-F0-9-]{36}")
    private val traceFile=Regex("[a-fA-F0-9-]{36}\\.json(?:\\.tmp)?")
    private data class Entry(val file:File,val bytes:Long,val capturedAt:Long)
    private var entries:LinkedHashMap<String,Entry>?=null
    private var bytesUsed=0L

    private fun prune(incoming:Long=0):LinkedHashMap<String,Entry>{
        val index=entries?:LinkedHashMap<String,Entry>().also{loaded->
            val files=dir.listFiles().orEmpty().filter{it.isFile&&traceFile.matches(it.name)}
            for(file in files.sortedBy{it.lastModified()}){
                if(file.name.endsWith(".tmp")){
                    check(file.delete()||!file.exists()){"trace 临时文件清理失败"}
                    continue
                }
                loaded[file.nameWithoutExtension]=Entry(file,file.length(),file.lastModified())
            }
            bytesUsed=loaded.values.sumOf{it.bytes}
            entries=loaded
        }
        val iterator=index.iterator()
        while(bytesUsed+incoming>maxBytes&&iterator.hasNext()){
            val entry=iterator.next().value
            check(entry.file.delete()||!entry.file.exists()){"trace 清理失败"}
            bytesUsed-=entry.bytes
            iterator.remove()
        }
        return index
    }

    @Synchronized fun maintain(){runCatching{prune()}}

    @Synchronized fun save(id:String,stage:String,model:String,body:ByteArray){
        if(!validId.matches(id)||body.size>maxBytes)return
        runCatching{
            val meta=JSONObject().put("call_id",id).put("stage",stage).put("model",model)
                .put("captured_at",Instant.now().toString())
            val start=("{\"trace\":"+meta+",\"request\":").toByteArray()
            val size=start.size.toLong()+body.size+1
            if(size>maxBytes)return
            dir.mkdirs()
            val index=prune()
            if(index.containsKey(id))return
            prune(size)
            val target=File(dir,"$id.json")
            val temporary=File(dir,"$id.json.tmp")
            try{
                temporary.outputStream().buffered().use{out->out.write(start);out.write(body);out.write('}'.code)}
                check(temporary.renameTo(target)){"trace 写入失败"}
            }finally{temporary.delete()}
            index[id]=Entry(target,size,target.lastModified())
            bytesUsed+=size
        }
    }

    @Synchronized fun saveResponse(id:String,response:JSONObject){
        runCatching {
            val index=prune()
            val entry=index[id]?:return
            val suffix=(",\"response\":"+response+"}").toByteArray()
            val size=entry.bytes-1+suffix.size
            if(size>maxBytes)return
            val temporary=File(dir,"$id.json.tmp")
            try{
                temporary.outputStream().buffered().use{out->
                    entry.file.inputStream().buffered().use{input->
                        val buffer=ByteArray(65536)
                        var remaining=entry.bytes-1
                        while(remaining>0){
                            val read=input.read(buffer,0,minOf(remaining,buffer.size.toLong()).toInt())
                            check(read>0)
                            out.write(buffer,0,read);remaining-=read
                        }
                    }
                    out.write(suffix)
                }
                check(temporary.renameTo(entry.file)){"trace 响应写入失败"}
            }finally{temporary.delete()}
            index[id]=entry.copy(bytes=size)
            bytesUsed+=size-entry.bytes
            prune()
        }
    }

    @Synchronized fun list(args:JSONObject=JSONObject()):JSONObject{
        val index=prune()
        val offset=args.optInt("offset").coerceAtLeast(0)
        val limit=args.optInt("limit",50).coerceIn(1,200)
        val rows=index.entries.toList().asReversed().drop(offset).take(limit).map{(id,entry)->
            JSONObject().put("call_id",id).put("bytes",entry.bytes)
                .put("captured_at",Instant.ofEpochMilli(entry.capturedAt).toString())
        }
        return JSONObject().put("traces",JSONArray(rows)).put("total",index.size)
            .put("next_offset",offset.toLong()+rows.size)
    }

    @Synchronized fun read(args:JSONObject):JSONObject{
        val id=args.getString("call_id")
        val offset=args.optLong("offset")
        require(validId.matches(id)&&offset>=0){"无效的 trace 编号或读取位置"}
        val file=prune()[id]?.file?:error("trace 不存在或已清理")
        require(file.isFile){"trace 不存在或已清理"}
        val size=file.length()
        require(offset<=size){"无效的 trace 读取位置"}
        val bytes=ByteArray(minOf(512*1024L,size-offset).toInt())
        RandomAccessFile(file,"r").use{it.seek(offset);it.readFully(bytes)}
        return JSONObject().put("call_id",id).put("offset",offset).put("total",size)
            .put("data",Base64.encodeToString(bytes,Base64.NO_WRAP)).put("next_offset",offset+bytes.size)
    }
}
