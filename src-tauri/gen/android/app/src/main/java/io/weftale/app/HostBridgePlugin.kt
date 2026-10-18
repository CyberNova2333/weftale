package io.weftale.app

import android.app.Activity
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** 原生来源桥；不使用无法识别调用框架的 JavascriptInterface。 */
@TauriPlugin
class HostBridgePlugin(activity: Activity) : Plugin(activity) {
    // 与桌面相同：同时处理 8 个、排队 64 个，再多即答「宿主繁忙」（漏洞审计报告 P2-01，src-tauri/src/limits.rs）
    private val worker = ThreadPoolExecutor(8, 8, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue(64))
    // 排队与处理中的请求合计不超过 1 GiB（按消息字符数计，与 limits.rs 的 INFLIGHT_BODY_BYTES 相同，附录 D Q81）
    private val inflight = AtomicLong(0)
    private val inflightLimit = 1024L * 1024 * 1024
    private external fun nativeInvoke(sourceOrigin: String, message: String): String?

    /** 前端桥的消息以 {"id":<编号>, 开头：失败时据此作答，前端不会永远等着。 */
    private fun failure(message: String, error: String): String {
        val id = Regex("^\\{\"id\":(\\d+),").find(message)?.groupValues?.get(1) ?: "null"
        return "{\"id\":$id,\"ok\":false,\"error\":${JSONObject.quote(error)}}"
    }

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
            val size = payload.length.toLong()
            if (inflight.addAndGet(size) > inflightLimit) {
                inflight.addAndGet(-size)
                replyProxy.postMessage(failure(payload, "宿主繁忙，请稍后再试"))
                return@addWebMessageListener
            }
            try {
                worker.execute {
                    // sourceOrigin 来自 WebView 回调，不从 payload 提取；返回到原始发送框架。原生一侧出错也照样作答。
                    val reply = try {
                        nativeInvoke(origin, payload) ?: failure(payload, "宿主处理请求时出错")
                    } catch (error: Throwable) {
                        failure(payload, "宿主处理请求时出错")
                    } finally {
                        inflight.addAndGet(-size)
                    }
                    webView.post { replyProxy.postMessage(reply) }
                }
            } catch (error: RejectedExecutionException) {
                inflight.addAndGet(-size)
                replyProxy.postMessage(failure(payload, "宿主繁忙，请稍后再试"))
            }
        }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        // 排队中的任务不再执行：它们持有 WebView 与应答通道，WebView 销毁后不应继续占着（复核审计报告 P2-02）
        worker.shutdownNow()
    }
}
