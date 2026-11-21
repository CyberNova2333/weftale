// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
package io.weftale.app

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

/** 在原生测试包中请系统重建或释放页面，检查新实例的握手与返回分发。 */
class ActivityRecoveryCheck : Instrumentation() {
    @Volatile private var current: Activity? = null

    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        start()
    }

    override fun callActivityOnResume(activity: Activity) {
        super.callActivityOnResume(activity)
        if (activity is MainActivity) current = activity
    }

    override fun callActivityOnDestroy(activity: Activity) {
        super.callActivityOnDestroy(activity)
        if (current === activity) current = null
    }

    override fun onStart() {
        val report = Bundle()
        try {
            val launch = targetContext.packageManager.getLaunchIntentForPackage(targetContext.packageName)!!
            targetContext.startActivity(launch)
            val first = checkPage(null)
            runOnMainSync { first.recreate() }
            var activity = checkPage(first)
            repeat(2) {
                targetContext.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                // releaseInstance 由系统检查页面已停止并保存状态，再发起真实的非 finishing 销毁。
                await("系统未释放后台页面") {
                    var released = false
                    runOnMainSync { released = activity.isDestroyed || activity.releaseInstance() }
                    released
                }
                await("未收到后台页面销毁回调") { current !== activity }
                targetContext.startActivity(launch)
                activity = checkPage(activity)
            }
            report.putString("结果", "首次启动、配置重建、后台释放后回到原任务均通过")
            finish(Activity.RESULT_OK, report)
        } catch (error: Throwable) {
            report.putString("错误", error.stackTraceToString())
            finish(Activity.RESULT_CANCELED, report)
        }
    }

    private fun checkPage(previous: Activity?): Activity {
        await("未创建新的前台页面") { current != null && current !== previous }
        val activity = current!!
        await("新页面未完成宿主握手") {
            evaluate(activity, "document.documentElement?.dataset.advBoot === 'ready'") == "true"
        }
        evaluate(activity, """window.backCount = 0
            document.addEventListener('keydown', e => { if (e.key === 'Escape') window.backCount++ }, true)
            document.querySelector('[data-skin="home.button.save"]').click()""")
        await("存读档面板未打开") { evaluate(activity, "!!document.querySelector('.save-card')") == "true" }
        sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        await("返回键未只关闭一个面板") {
            evaluate(activity, "window.backCount === 1 && !document.querySelector('.modal')") == "true"
        }
        return activity
    }

    private fun evaluate(activity: Activity, script: String): String? {
        val replies = ArrayBlockingQueue<String>(1)
        runOnMainSync {
            val view = findWebView(activity.window.decorView)
            if (view == null) replies.offer("null")
            else view.evaluateJavascript(script) { replies.offer(it ?: "null") }
        }
        return replies.poll(2, TimeUnit.SECONDS)
    }

    private fun findWebView(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) {
            for (index in 0 until view.childCount) {
                findWebView(view.getChildAt(index))?.let { return it }
            }
        }
        return null
    }

    private fun await(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 20000
        while (!condition()) {
            check(SystemClock.elapsedRealtime() < deadline) { message }
            SystemClock.sleep(100)
        }
    }
}
