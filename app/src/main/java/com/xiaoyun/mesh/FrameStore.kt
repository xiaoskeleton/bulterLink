package com.xiaoyun.mesh
import java.io.File
import java.time.Instant
/** Observation thumbnails are bounded separately; original audio/video remains in RecordingStore. */
class FrameStore(val node:MeshNode){
 val dir=File(node.app.filesDir,"frames").apply{mkdirs()};private var lastPrune=0L
 @Synchronized fun save(time:Long,jpeg:ByteArray,source:String=node.id):File{val prefix=if(source==node.id)""else source.hashCode().toUInt().toString(16)+"-";val file=File(dir,prefix+Instant.ofEpochMilli(time).toString().replace(':','-')+".jpg");if(!file.exists()){file.writeBytes(jpeg);file.setLastModified(time)};if(System.currentTimeMillis()-lastPrune>60000){prune();lastPrune=System.currentTimeMillis()};return file}
 @Synchronized fun prune(){val files=dir.listFiles()?.filter{it.extension=="jpg"}?.sortedBy{it.lastModified()}?:emptyList();var size=files.sumOf{it.length()};val cutoff=System.currentTimeMillis()-7*86400000L;for(f in files)if(size>256L*1024*1024||f.lastModified()<cutoff){val n=f.length();if(f.delete())size-=n}}
}
