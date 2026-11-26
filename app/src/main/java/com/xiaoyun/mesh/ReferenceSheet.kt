package com.xiaoyun.mesh
import android.graphics.*
import android.util.Base64
import org.json.JSONObject
import org.json.JSONArray
object ReferenceSheet{
 fun combine(photos:List<String>,objectGrid:Boolean=false):JSONObject{
  val images=ArrayList<Bitmap>();val indices=ArrayList<Int>();val size=if(objectGrid)160 else 300;var sheet:Bitmap?=null
  try{for((index,raw) in photos.take(if(objectGrid)12 else 6).withIndex())runCatching{val bytes=Base64.decode(raw,Base64.DEFAULT);val options=BitmapFactory.Options().apply{inJustDecodeBounds=true};BitmapFactory.decodeByteArray(bytes,0,bytes.size,options);require(options.outWidth>0&&options.outHeight>0);var scale=1;while(maxOf(options.outWidth,options.outHeight)/scale>1200)scale*=2;options.inJustDecodeBounds=false;options.inSampleSize=scale;BitmapFactory.decodeByteArray(bytes,0,bytes.size,options)?.let{images.add(it);indices.add(index)}};require(images.isNotEmpty()){ "没有可解码的成员参考照片" };val cols=minOf(if(objectGrid)4 else 3,images.size);sheet=Bitmap.createBitmap(cols*size,((images.size+cols-1)/cols)*size,Bitmap.Config.ARGB_8888);val canvas=Canvas(sheet);canvas.drawColor(Color.rgb(238,240,242));val paint=Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG);for((i,image)in images.withIndex()){val scale=minOf(size.toFloat()/image.width,size.toFloat()/image.height,1f);val w=image.width*scale;val h=image.height*scale;val x=(i%cols)*size+(size-w)/2;val y=(i/cols)*size+(size-h)/2;canvas.drawBitmap(image,null,RectF(x,y,x+w,y+h),paint)};val bytes=java.io.ByteArrayOutputStream();sheet.compress(Bitmap.CompressFormat.JPEG,85,bytes);return JSONObject().put("data",Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP)).put("photo_count",images.size).put("width",sheet.width).put("height",sheet.height).put("columns",cols).put("indices",JSONArray(indices))}finally{sheet?.recycle();images.forEach{it.recycle()}}
 }
}
