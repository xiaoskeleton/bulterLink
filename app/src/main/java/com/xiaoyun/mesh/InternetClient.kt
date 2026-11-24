package com.xiaoyun.mesh

import android.app.Activity
import android.app.Dialog
import android.net.Uri
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import com.easytier.jni.EasyTierJNI
import org.json.JSONObject

internal class InternetClient(private val activity: Activity) {
    private val profile = activity.getSharedPreferences("internet-client", Activity.MODE_PRIVATE)
    private val localUrl = "http://127.0.0.1:18968/"
    private var dialog: Dialog? = null
    @Volatile private var running = false

    @JavascriptInterface
    @Synchronized
    fun request(operation: String, payload: String): String = try {
        val saved = JSONObject(profile.getString("profile", "{}") ?: "{}")
        val result = when (operation) {
            "status" -> saved.apply {
                put("hasSecret", optString("networkSecret").isNotEmpty())
                remove("networkSecret")
            }
            "secret" -> JSONObject().put("networkSecret", saved.optString("networkSecret"))
            "open" -> {
                check(EasyTierJNI.available) { "本安装包缺少内置 EasyTier 内核" }
                val data = JSONObject(payload)
                endTunnel()
                check(EasyTierJNI.runNetworkInstance(data.getString("configuration").toByteArray(Charsets.UTF_8)) == 0) {
                    "家庭连接未能启动，请检查网络配置"
                }
                running = true
                profile.edit().putString("profile", data.getJSONObject("profile").toString()).apply()
                activity.runOnUiThread { if (!activity.isDestroyed) showPortal() else close() }
                JSONObject().put("opened", true)
            }
            else -> error("未知的互联网接入操作")
        }
        result.toString()
    } catch (failure: Exception) {
        JSONObject().put("error", failure.message ?: "互联网接入未完成").toString()
    }

    private fun showPortal() {
        if (dialog?.isShowing == true) return
        val panel = Dialog(activity, android.R.style.Theme_Material_NoActionBar)
        val web = WebView(activity)
        val layout = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        val back = Button(activity).apply { text = "返回管家"; setOnClickListener { panel.dismiss() } }
        layout.addView(back, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        layout.addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.allowFileAccess = false
        web.settings.allowContentAccess = false
        web.webViewClient = object : WebViewClient() {
            private var retries = 0
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !allows(request.url)
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame && allows(request.url) && retries++ < 8) {
                    view.postDelayed({ if (panel.isShowing) view.loadUrl(localUrl) }, 1100)
                }
            }
        }
        panel.setContentView(layout)
        panel.setOnDismissListener {
            dialog = null
            web.destroy()
            endTunnel()
        }
        dialog = panel
        panel.show()
        panel.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        web.loadUrl(localUrl)
    }

    private fun allows(url: Uri) = url.scheme == "http" && url.host == "127.0.0.1" && url.port == 18968

    @Synchronized
    private fun endTunnel() {
        if (!running) return
        EasyTierJNI.stopNetworkInstance()
        running = false
    }

    fun close() {
        dialog?.dismiss()
        endTunnel()
    }
}
