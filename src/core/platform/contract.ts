// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Platform 大插件契约（设计文稿 §18 Platform、§24 Phase 0：宿主抽象双端骨架、capability 注入的平台侧）。
// 只登记 Phase 0 已有真实实现的名字（TBD 4 防漂移）；首批输入路由提供只读动作判定，性能分级提供前台帧观测，无障碍首批提供系统减少动态效果偏好，离线模式待后续登记，
// platform:resolve-asset-url 按 Phase 1 包内逻辑地址重定向方案登记（§18 Platform 六点契约，doc-v1.41.0）。
// 界面层与皮肤（附录 D Q73／Q74，doc-v1.64.0）：ui:screen@1 以「注册＋选择」充当界面（L5），ui:navigator 管导航栈，ui:skins 登记皮肤。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'platform',
  contract: 'platform@1',
  services: [
    {
      name: 'platform:host',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'info', mode: 'read', policy: 'public' },
        { name: 'surface', mode: 'read', policy: 'public' },
        { name: 'language', mode: 'read', policy: 'public' },
        { name: 'fonts', mode: 'read', policy: 'public' },
        { name: 'resolveAssetUrl', mode: 'read', policy: 'public' },
        { name: 'select', mode: 'admin', policy: 'closed' },
      ],
    },
    { name: 'input:route', policy: 'closed', invokePolicy: 'public', methods: [{ name: 'resolve', mode: 'read', policy: 'public' }] },
    { name: 'perf:tier', policy: 'closed', invokePolicy: 'public', methods: [{ name: 'current', mode: 'read', policy: 'public' }] },
    { name: 'a11y:reduced-motion', policy: 'closed', invokePolicy: 'public', methods: [{ name: 'current', mode: 'read', policy: 'public' }] },
    {
      name: 'ui:navigator',
      policy: 'trusted',
      invokePolicy: 'public',
      methods: [
        { name: 'current', mode: 'read', policy: 'public' },
        { name: 'subscribe', mode: 'read', policy: 'public' },
        { name: 'open', mode: 'write', policy: 'trusted' },
        { name: 'back', mode: 'write', policy: 'trusted' },
      ],
    },
  ],
  mechanismSlots: [{ name: 'platform:resolve-asset-url', policy: 'trusted' }],
  notifySlots: [
    { name: 'platform:on-capability-change' },
    { name: 'platform:on-ui-request' },
    { name: 'platform:on-asset-url-change' },
    { name: 'ui:on-navigate' },
  ],
  implSlots: [
    // boot 选定的宿主后端以固定名 builtin 作为内置条目（网页与 Tauri 各自一份，名字相同）；select／restore 只属控制面，不开放数据包场景声明（doc-v1.127.0）
    { name: 'host:backend@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin', selectPolicy: 'never' },
    // 第三方剧情输入方案（§18 Platform、§28 Phase 4，doc-v1.126.0）：注册＋用户选择，不自动替换内置方案，select／restore 只属控制面
    { name: 'input:scheme@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin', selectPolicy: 'never' },
    // 条目以自己的实现名登记，声明所充当的界面名；同一界面名下按 TBD 6 选择，卸载即回落内置条目（Q74）
    { name: 'ui:screen@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
  ],
  registries: [
    // 皮肤：条目 { name, tokens?, slices? }，后两项为 assets/<ns>/skin/ 下的 VPath（Q74）
    { name: 'ui:skins', policy: 'public' },
    // 数据包声明某界面默认用哪个实现：条目 { screen, impl }，最后装载的为准（Q84）
    { name: 'ui:screen-defaults', policy: 'public' },
  ],
})
