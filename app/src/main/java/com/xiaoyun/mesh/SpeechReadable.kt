package com.xiaoyun.mesh
object SpeechReadable{
 private fun number(s:String)=if(s.startsWith("-"))"零下"+s.drop(1)else s
 fun text(raw:String):String{var s=raw.replace(Regex("(?<![\\d.-])(-?\\d+(?:\\.\\d+)?)\\s*[~～]\\s*(-?\\d+(?:\\.\\d+)?)")){number(it.groupValues[1])+"到"+number(it.groupValues[2])};s=s.replace(Regex("(?<![\\d.-])(-?\\d+(?:\\.\\d+)?)\\s*[-—–]\\s*(-?\\d+(?:\\.\\d+)?)(?=\\s*(?:℃|°[Cc]|摄氏度|度|分钟|小时|秒|天|个|米|公里|元|%|％|岁|级))")){number(it.groupValues[1])+"到"+number(it.groupValues[2])};return s.replace(Regex("℃|°[Cc]"),"摄氏度").replace(Regex("(?<!\\d)-(\\d+(?:\\.\\d+)?)(?=摄氏度)"),"零下$1").replace(Regex("[~～]+"),"").replace(Regex("[—–]{2,}|\\s+[—–-]\\s+"),"，").replace(Regex("(?<=[\\u4e00-\\u9fff])[-—–](?=[\\u4e00-\\u9fff])"),"，").replace("**","").trim()}
}
