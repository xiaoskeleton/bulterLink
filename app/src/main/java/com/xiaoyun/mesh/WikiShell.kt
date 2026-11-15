package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject

internal object WikiShell {
 fun run(argv:JSONArray,route:(String,JSONObject)->JSONObject,staged:MutableMap<String,JSONObject>?):JSONObject{
  require(argv.length() in 1..5)
  val args=(0 until argv.length()).map{argv.get(it) as? String?:throw IllegalArgumentException("Wiki 命令需要字符串参数")}
  require(args.sumOf{it.length}<=12000)
  fun path(value:String):String{
   val name=value.removePrefix("/wiki/").trimEnd('/')
   require(name.isNotBlank()&&!name.startsWith('/')&&!name.contains('\\')&&!name.contains(':')&&name.split('/').none{it in listOf("",".","..")}){"请使用 Wiki 内的相对路径"}
   return name
  }
  fun read(name:String)=route("file.read",JSONObject().put("path",path(name)))
  val command=args[0]
  if(command=="git"&&args.getOrNull(1)=="resolve"&&args.size==3&&staged!=null)return route("wiki.git.resolve",JSONObject(args[2]))
  if(command=="git")return route("wiki.git.command",JSONObject().put("argv",JSONArray(args.drop(1))))
  if(command=="pwd"&&args.size==1)return JSONObject().put("cwd","/wiki")
  if(command=="find"&&args.size in 2..3){
   val prefix=if(args[1] in listOf(".","/wiki","/wiki/"))"" else path(args[1])
   val result=route("file.list",JSONObject().put("prefix",prefix).put("limit",100))
   val files=result.optJSONArray("files")?:JSONArray()
   return result.put("files",JSONArray((0 until files.length()).map{files.getString(it)}.filter{it.contains(args.getOrNull(2).orEmpty())}))
  }
  if(command in listOf("head","tail","wc","stat","test")&&args.size in 2..3){
   val result=read(if(command=="test"&&args[1]=="-e")args.getOrNull(2).orEmpty() else args[1])
   val text=result.optString("text");val lines=if(text.isEmpty())emptyList()else text.removeSuffix("\n").lines()
   if(command=="test")return JSONObject().put("exists",result.optBoolean("exists"))
   val response=JSONObject().put("path",result.optString("path")).put("clock",result.optString("clock"))
   if(command=="stat"||command=="wc")return response.put("exists",result.optBoolean("exists")).put("lines",lines.size).put("bytes",text.toByteArray().size)
   val count=(args.getOrNull(2)?.toIntOrNull()?:10).coerceIn(1,60)
   return response.put("text",(if(command=="head")lines.take(count)else lines.takeLast(count)).joinToString("\n").take(12000)).put("truncated",lines.size>count)
  }
  if(command=="diff"&&args.size==3){
   val x=read(args[1]);val y=read(args[2]);val before=x.optString("text").lines();val after=y.optString("text").lines()
   var start=0;var end=0
   while(start<before.size&&start<after.size&&before[start]==after[start])start++
   while(end<before.size-start&&end<after.size-start&&before[before.lastIndex-end]==after[after.lastIndex-end])end++
   return JSONObject().put("same",x.optString("text")==y.optString("text")).put("line",start+1)
    .put("before",JSONArray(before.subList(start,before.size-end).take(30).map{it.take(300)})).put("after",JSONArray(after.subList(start,after.size-end).take(30).map{it.take(300)}))
    .put("versions",JSONArray().put(x.optString("clock")).put(y.optString("clock")))
  }
  when(args[0]){
   "ls"->if(args.size<=2){val prefix=args.getOrNull(1).orEmpty();return route("file.list",JSONObject().put("prefix",if(prefix in listOf("","/wiki","/wiki/"))"" else path(prefix)).put("limit",100))}
   "cat"->if(args.size==2){val result=read(args[1]);val text=result.optString("text");return result.put("text",text.take(12000)).put("truncated",text.length>12000)}
   "grep"->if(args.size==3&&args[1].length in 1..200){val result=read(args[2]);val matches=result.optString("text").lineSequence().withIndex().filter{it.value.contains(args[1])}.take(30).map{JSONObject().put("line",it.index+1).put("text",it.value.take(300))}.toList();return JSONObject().put("path",result.optString("path")).put("clock",result.optString("clock")).put("matches",JSONArray(matches))}
  }
  require(staged!=null){"当前工具仅可读取 Wiki"}
  val target=path(args.getOrNull(if(command=="cp")2 else 1).orEmpty())
  require(staged.size<8||staged.containsKey(target)){"单批最多维护八份 Wiki 页面"}
  val update=JSONObject().put("path",target)
  when{
   command=="cp"&&args.size==3->{val source=read(args[1]);require(source.optBoolean("exists")){"来源页面不存在"};update.put("expected_clock","").put("text",source.getString("text"))}
   args[0]=="create"&&args.size==3->update.put("expected_clock","").put("text",args[2])
   args[0]=="append"&&args.size==4&&args[3].isNotBlank()->update.put("expected_clock",args[2]).put("append",args[3])
   args[0]=="replace"&&args.size==5&&args[3].isNotEmpty()&&args[3]!=args[4]->update.put("expected_clock",args[2]).put("replacements",JSONArray().put(JSONObject().put("before",args[3]).put("after",args[4])))
   else->throw IllegalArgumentException("请核对 Wiki 命令和 argv")
  }
  require(staged[target]?.toString()?.let{it==update.toString()}!=false){"该页面已有待提交动作，请在 finish_archive 中核对后统一提交"}
  staged[target]=update
  return JSONObject().put("staged",true).put("path",target).put("command",args[0]).put("instruction","完成时调用 finish_archive(no_changes=false)，程序统一提交")
 }
}
