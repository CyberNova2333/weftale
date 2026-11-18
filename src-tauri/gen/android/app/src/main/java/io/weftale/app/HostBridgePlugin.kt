// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
package io.weftale.app

import android.app.Activity
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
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
@TauriPlugin
class HostBridgePlugin(activity: Activity) : Plugin(activity) {
    /** 基类的 activity 是 private，返回键注册要用自己的引用。 */
    private val hostActivity: Activity = activity

    // 与桌面相同：同时处理 8 个、排队 64 个，再多即答「宿主繁忙」（漏洞审计报告 P2-01，src-tauri/src/limits.rs）
    private val worker = ThreadPoolExecutor(8, 8, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue(64))
    // 排队与处理中的请求合计不超过 1 GiB（按消息字符数计，与 limits.rs 的 INFLIGHT_BODY_BYTES 相同，附录 D Q81）
    private val inflight = AtomicLong(0)
    private val inflightLimit = 1024L * 1024 * 1024
    private external fun nativeInvoke(sourceOrigin: String, message: String): String?

    // 物理返回键（附录 D Q84）：派发一次 Esc 给页面，路由与桌面一致——模态层先关自身、剧情里对话框隐藏时先恢复、
    // 否则开菜单、其余界面退栈；栈底静默吸收；准入裁决或信任管理页开着时由外壳转给信任页，效果同在信任页里按 Esc（Q95）。
    // 这里不退出应用，也不走 WebView 的 goBack。
    private var boundWebView: WebView? = null
    private var backBound = false

    /** 前端桥的消息以 {"id":<编号>, 开头：失败时据此作答，前端不会永远等着。 */
    private fun failure(message: String, error: String): String {
        val id = Regex("^\\{\"id\":(\\d+),").find(message)?.groupValues?.get(1) ?: "null"
        return "{\"id\":$id,\"ok\":false,\"error\":${JSONObject.quote(error)}}"
    }

    override fun load(webView: WebView) {
        boundWebView = webView
        // 缺少可靠来源信息时不建立通道，前端握手据此拒绝启动。
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        bindBackKey()
        WebViewCompat.addWebMessageListener(
            webView,
            "__ADV_ANDROID_HOST__",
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

    /**
     * 返回键只注册一次；按返回键时向当前页面派发一次 Esc，target 取播放区（剧情）或当前焦点元素。
     * 本插件实例随首个 Activity 创建、load 也只调一次（Tauri 的 PluginHandle.loaded），所以返回键、原生来源桥与请求池
     * 都跟着这一个 Activity 与 WebView。同一进程里 Activity 被重建时三者都不会重新接上：清单的 configChanges 已覆盖旋转、
     * 深浅色、系统字体大小与显示密度等配置变化（Q95），返回键也不再结束 Activity；其余重建情形（如开发者选项「不保留活动」）尚未处理。
     */
    private fun bindBackKey() {
        if (backBound) return
        val host = hostActivity as? AppCompatActivity ?: return
        backBound = true
        host.onBackPressedDispatcher.addCallback(host, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                boundWebView?.evaluateJavascript(BACK_SCRIPT, null)
            }
        })
    }

    override fun onDestroy(activity: AppCompatActivity) {
        // 排队中的任务不再执行：它们持有 WebView 与应答通道，WebView 销毁后不应继续占着（复核审计报告 P2-02）
        worker.shutdownNow()
    }
}
