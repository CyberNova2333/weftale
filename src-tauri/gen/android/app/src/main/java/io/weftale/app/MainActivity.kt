// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
package io.weftale.app

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  private var bridge: HostBridge? = null
  private external fun nativeActivityCreated()
  private external fun nativeActivityDestroyed(finishing: Boolean)

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    nativeActivityCreated()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    bridge?.close()
    bridge = HostBridge(this, webView).also { it.bind() }
  }

  override fun onDestroy() {
    bridge?.close()
    bridge = null
    // 配置重建由 Wry 保留原生窗口。后台回收则会删除窗口，须提前告知宿主。
    if (!isChangingConfigurations) nativeActivityDestroyed(isFinishing)
    super.onDestroy()
  }
}
