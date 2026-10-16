// Platform 大插件契约（设计文稿 §18 Platform、§24 Phase 0：宿主抽象双端骨架、capability 注入的平台侧）。
// 只登记 Phase 0 已有真实实现的名字（TBD 4 防漂移）；输入路由、性能分级、无障碍、离线模式随 Phase 4 补登，
// platform:resolve-asset-url 按 Phase 1 包内逻辑地址重定向方案登记（§18 Platform 六点契约，doc-v1.41.0）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'platform',
  contract: 'platform@1',
  services: [{ name: 'platform:host', policy: 'closed' }],
  mechanismSlots: [{ name: 'platform:resolve-asset-url', policy: 'trusted' }],
  notifySlots: [{ name: 'platform:on-capability-change' }, { name: 'platform:on-ui-request' }, { name: 'platform:on-asset-url-change' }],
  implSlots: [
    // boot 选定的宿主后端以固定名 builtin 作为内置条目（网页与 Tauri 各自一份，名字相同）
    { name: 'host:backend@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
  ],
})
