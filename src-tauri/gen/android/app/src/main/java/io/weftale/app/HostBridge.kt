// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
package io.weftale.app

import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** 返回键合成的那次 Esc：剧情在播时以播放区为 target（对话框隐藏时也能先恢复），否则取当前焦点元素。 */
private const val BACK_SCRIPT = """(function () {
  var surface = document.querySelector('.playback-stage')
  var active = document.activeElement
  var target = surface && !surface.hasAttribute('hidden')
    ? (active && (active === surface || surface.contains(active)) ? active : surface)
    : (active && active !== document.body ? active : document.body)
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
})()"""

/** 原生来源桥；不使用无法识别调用框架的 JavascriptInterface。 */
internal class HostBridge(private val host: AppCompatActivity, private val webView: WebView) {
    companion object {
        // 同一进程共用请求额度，页面重建期间也不突破同时处理 8 个、排队 64 个的上限。
        private val worker = ThreadPoolExecutor(8, 8, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue(64))
        private val inflight = AtomicLong(0)
        private const val INFLIGHT_LIMIT = 1024L * 1024 * 1024
        private const val CHANNEL = "__ADV_ANDROID_HOST__"
    }

    private external fun nativeInvoke(sourceOrigin: String, message: String): String?
    private val ui = Handler(Looper.getMainLooper())
    private val pending = mutableMapOf<Runnable, Long>()
    private var bound = false
    private val back = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            webView.evaluateJavascript(BACK_SCRIPT, null)
        }
    }

    /** 前端桥的消息以 {"id":<编号>, 开头：失败时据此作答，前端不会永远等着。 */
    private fun failure(message: String, error: String): String {
        val id = Regex("^\\{\"id\":(\\d+),").find(message)?.groupValues?.get(1) ?: "null"
        return "{\"id\":$id,\"ok\":false,\"error\":${JSONObject.quote(error)}}"
    }

    fun bind() {
        // 缺少可靠来源信息时不建立通道，前端握手据此拒绝启动。
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(
            webView, CHANNEL, setOf("http://tauri.localhost", "http://trust.localhost"),
        ) { _, message, sourceOrigin, isMainFrame, replyProxy ->
            if (!bound) return@addWebMessageListener
            val payload = message.data ?: return@addWebMessageListener
            val origin = sourceOrigin.toString()
            // 主壳（tauri.localhost）仅允许顶层主框架访问原生桥，防止同源子帧越权（M-4）；独立信任页（trust.localhost）运行于受控跨源 iframe。
            if (origin == "http://tauri.localhost" && !isMainFrame) {
                replyProxy.postMessage(failure(payload, "拒绝非主框架来源访问外壳原生桥"))
                return@addWebMessageListener
            }
            val size = payload.length.toLong()
            if (inflight.addAndGet(size) > INFLIGHT_LIMIT) {
                inflight.addAndGet(-size)
                replyProxy.postMessage(failure(payload, "宿主繁忙，请稍后再试"))
                return@addWebMessageListener
            }
            val request = object : Runnable {
                override fun run() {
                    // 来源取自原生回调。已开始的操作执行一次，结果只交给仍在使用的原页面。
                    val reply = try {
                        nativeInvoke(origin, payload) ?: failure(payload, "宿主处理请求时出错")
                    } catch (error: Throwable) {
                        failure(payload, "宿主处理请求时出错")
                    } finally {
                        inflight.addAndGet(-size)
                    }
                    ui.post {
                        pending.remove(this)
                        if (bound) replyProxy.postMessage(reply)
                    }
                }
            }
            pending[request] = size
            try {
                worker.execute(request)
            } catch (error: RejectedExecutionException) {
                pending.remove(request)
                inflight.addAndGet(-size)
                replyProxy.postMessage(failure(payload, "宿主繁忙，请稍后再试"))
            }
        }
        bound = true
        host.onBackPressedDispatcher.addCallback(host, back)
    }

    fun close() {
        if (bound) {
            bound = false
            back.remove()
            WebViewCompat.removeWebMessageListener(webView, CHANNEL)
            // 成功移出队列的请求在这里退还额度，已被工作线程取走的由它自己退还。
            for ((request, size) in pending) {
                if (worker.remove(request)) inflight.addAndGet(-size)
            }
            pending.clear()
        }
        // Wry 只清理原生映射。显式释放退役的页面，结束其中的脚本和媒体。
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
    }
}
