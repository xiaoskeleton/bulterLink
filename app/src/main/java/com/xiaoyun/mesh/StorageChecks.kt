package com.xiaoyun.mesh
import org.json.*
class StorageChecks(val node:MeshNode){fun run():JSONObject{
 require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
 val name="cache-test-"+java.util.UUID.randomUUID();val key="rooms/$name";for(k in node.store.prefix("rooms/cache-test-").keys())node.route("put",JSONObject().put("key",k).put("deleted",true))
 fun put(v:String){node.route("put",JSONObject().put("key",key).put("value",JSONObject().put("id",name).put("name",v)))}
 try{put("书房");node.store.get(key)!!.getJSONObject("value").put("name","污染")
 require(node.store.get(key)!!.getJSONObject("value").getString("name")=="书房"){"cached value mutated"}
 node.store.prefix("rooms/");put("卧室")
 require(node.store.prefix("rooms/").getJSONObject(key).getString("name")=="卧室"){"cached prefix not invalidated"}
 val path="memory/$name.md";node.route("file.write",JSONObject().put("path",path).put("text","原文"))
 val files=node.route("file.list",JSONObject().put("prefix","memory")).getJSONArray("files")
 require((0 until files.length()).any{files.getString(it)==path}){"indexed Wiki filename missing"}
 val before=node.route("file.read",JSONObject().put("path",path));node.route("file.write",JSONObject().put("path",path).put("text","更新内容").put("expected_clock",before.getString("clock")))
 require(node.route("file.read",JSONObject().put("path",path)).getString("text")=="更新内容"){"Wiki content cache not invalidated"}
 return JSONObject().put("passed",true).put("cacheCopiesIsolated",true).put("writeInvalidation",true).put("wikiNamesIndexed",true).put("wikiReadInvalidated",true).put("syntheticOnly",true)
 }finally{for(k in listOf(key,"wiki/memory/$name.md"))node.route("put",JSONObject().put("key",k).put("deleted",true))}
}}
