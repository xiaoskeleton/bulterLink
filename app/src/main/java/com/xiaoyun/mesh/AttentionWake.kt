package com.xiaoyun.mesh
import org.json.JSONObject
import android.graphics.Bitmap
import android.graphics.BitmapFactory
/** Local face-facing heuristic, not identity recognition or proof of eye gaze. */
class AttentionWake(val node:MeshNode){
 fun check():JSONObject{
  val image=node.camera.snapshot(false);val jpeg=android.util.Base64.decode(image.getString("jpeg"),android.util.Base64.DEFAULT);val original=BitmapFactory.decodeByteArray(jpeg,0,jpeg.size)
  val height=(original.height*320.0/original.width).toInt().coerceAtLeast(2);val scaled=Bitmap.createScaledBitmap(original,320,height,true);val rgb=scaled.copy(Bitmap.Config.RGB_565,false)
  try{val faces=arrayOfNulls<android.media.FaceDetector.Face>(3);val count=android.media.FaceDetector(320,height,3).findFaces(rgb,faces);val facing=faces.take(count).any{it!=null&&it.confidence()>.65f&&it.eyesDistance()>18&&kotlin.math.abs(it.pose(android.media.FaceDetector.Face.EULER_Y))<22};return JSONObject().put("facing_terminal",facing).put("local_only",true)}finally{rgb.recycle();if(scaled!==original)scaled.recycle();original.recycle()}
 }
}
