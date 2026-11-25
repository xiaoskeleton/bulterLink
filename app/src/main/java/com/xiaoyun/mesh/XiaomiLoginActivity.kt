package com.xiaoyun.mesh

import android.app.Activity
import android.os.Bundle
import android.webkit.*
import android.widget.*
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/** Isolated official account page: no Native bridge, password collection or TLS bypass. */
class XiaomiLoginActivity:Activity(){
 private lateinit var web:WebView
 private lateinit var notice:TextView
 private val checking=AtomicBoolean(false)
 @Volatile private var closed=false
 override fun onCreate(state:Bundle?){super.onCreate(state);window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);val column=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL};notice=TextView(this).apply{text=InterfaceLanguage.text(this@XiaomiLoginActivity,"登录小米账号 · 完成后点击同步。密码仅输入小米页面。","Sign in to Xiaomi, then connect your account. Enter your password only on the Xiaomi page.");setPadding(16,12,16,12)};column.addView(notice);val buttons=LinearLayout(this);buttons.addView(Button(this).apply{text=InterfaceLanguage.text(this@XiaomiLoginActivity,"登录完成，连接米家","Connect Xiaomi Home");setOnClickListener{complete(true)}});buttons.addView(Button(this).apply{text=InterfaceLanguage.text(this@XiaomiLoginActivity,"返回管家","Back to ButlerLink");setOnClickListener{finish()}});column.addView(buttons);web=WebView(this);web.isFocusableInTouchMode=true;web.settings.useWideViewPort=true;web.settings.loadWithOverviewMode=true;web.settings.javaScriptEnabled=true;web.settings.domStorageEnabled=true;web.settings.mixedContentMode=WebSettings.MIXED_CONTENT_NEVER_ALLOW;MeshService.obtain(applicationContext).prefs.edit().putString("xiaomiWebAgent",web.settings.userAgentString).apply();CookieManager.getInstance().setAcceptCookie(true);CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);web.webViewClient=object:WebViewClient(){override fun shouldOverrideUrlLoading(view:WebView,request:WebResourceRequest):Boolean{return !XiaomiCloud.allowed(request.url.toString())};override fun onPageFinished(view:WebView,url:String){if(XiaomiCloud.allowed(url)&&CookieManager.getInstance().getCookie("https://account.xiaomi.com")?.contains("passToken=")==true)complete(false)}};column.addView(web,LinearLayout.LayoutParams(-1,0,1f));setContentView(column);web.loadUrl("https://account.xiaomi.com/pass/serviceLogin?sid=xiaomiio")}
 private fun complete(explicit:Boolean){if(!checking.compareAndSet(false,true))return;val node=MeshService.obtain(applicationContext);node.pool.submit{try{
  val connected=XiaomiAuth(node).connect();val warning=if(connected.optString("sync_error").isBlank())""else InterfaceLanguage.text(this,"，设备同步失败，请在设置中重试",". Device sync failed. Try again in settings.")
  runOnUiThread{if(!closed){Toast.makeText(this,InterfaceLanguage.text(this,"米家已连接","Xiaomi Home connected")+warning,Toast.LENGTH_LONG).show();finish()}}
 }catch(e:Exception){if(explicit)runOnUiThread{if(!closed)notice.text=e.message?:InterfaceLanguage.text(this,"登录失败","Sign-in failed")}}finally{checking.set(false)}}}
 override fun onDestroy(){closed=true;web.stopLoading();web.destroy();super.onDestroy()}
}
