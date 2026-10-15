package io.weftale.app

import android.app.Activity
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Plugin
import java.util.concurrent.Executors

/** 原生来源桥；不使用无法识别调用框架的 JavascriptInterface。 */
@TauriPlugin
class HostBridgePlugin(activity: Activity) : Plugin(activity) {
    private val worker = Executors.newSingleThreadExecutor()
    private external fun nativeInvoke(sourceOrigin: String, message: String): String

    override fun load(webView: WebView) {
        // 缺少可靠来源信息时不建立通道，前端握手据此拒绝启动。
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(
            webView,
            "__MR_ANDROID_HOST__",
            setOf("http://tauri.localhost", "http://trust.localhost"),
        ) { _, message, sourceOrigin, _, replyProxy ->
            val payload = message.data ?: return@addWebMessageListener
            val origin = sourceOrigin.toString()
            worker.execute {
                // sourceOrigin 来自 WebView 回调，不从 payload 提取；返回到原始发送框架。
                val reply = nativeInvoke(origin, payload)
                webView.post { replyProxy.postMessage(reply) }
            }
        }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        worker.shutdown()
    }
}
