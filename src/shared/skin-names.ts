// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置界面的皮肤名表（设计文稿附录 D Q85、Q87）：内置界面里每个可见控件、容器与装饰元素都以 data-skin 标出这里的名字，
// 契约用例逐个挂载内置界面核对；以后新增控件先在这里登记。
// 主体由放行的 Phase 3 设计稿生成（skin-names.generated.ts，勿手改）；设计稿漏列、实现时才补上的名字写在下面的 SUPPLEMENT。
// kind：control 带交互的固定控件；container 固定容器；element 固定的装饰或文字元素；list 按数据生成的列表项（只有同类名，不接受 position，Q87）。
// states：该控件实际会出现的状态（Q74 的六种之内）。
import type { SKIN_STATES } from './skin'
import { GENERATED_SKIN_NAMES } from './skin-names.generated'

export type SkinNameKind = 'control' | 'container' | 'element' | 'list'
export interface SkinNameEntry {
  readonly kind: SkinNameKind
  readonly states: ReadonlyArray<(typeof SKIN_STATES)[number]>
  /** 所属界面（设计稿分组，供核对与文档用）。 */
  readonly group: string
}

/** 设计稿里只作示意、实际按数据生成的名字（语言列表由已装载资源包的 lang 表决定，Q88）：不进表，改用列表项同类名。 */
const DEMO_ONLY: ReadonlySet<string> = new Set(['settings.lang.opt.zh-cn', 'settings.lang.opt.en-us'])

/** 设计稿画了、但第 3 节的表漏列的元素（实现时补上）。 */
const SUPPLEMENT: ReadonlyArray<readonly [string, SkinNameEntry]> = [
  ['shell.meta.label.offline', { kind: 'element', states: [], group: '外壳常驻区' }],
  ['shell.meta.value.offline', { kind: 'element', states: [], group: '外壳常驻区' }],
  ['battle.frame', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 战斗界面整体容器
  ['battle.field', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 战场（舞台独立场景与其上的血条层）
  ['battle.banner', { kind: 'element', states: [], group: '战斗界面 (`core:battle`)' }], // 独奏、三连、接力等提示横幅
  ['battle.unit', { kind: 'list', states: ['hover', 'pressed', 'active', 'disabled'], group: '战斗界面 (`core:battle`)' }], // 战场上单位的名牌与血条（敌方可点选作目标）
  ['battle.unit.hp', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 单位血条
  ['battle.unit.hp.fill', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 血条里剩余血量的那一段
  ['battle.unit.placeholder', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 没有立绘时名牌上的字头占位
  ['battle.unit.barrier', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 血条上叠着的屏障剩余量（Q100）
  ['battle.unit.status', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 名牌上的一个状态图标（增减益与异常，Q99）
  ['battle.unit.status.turns', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 状态图标角上的剩余回合数
  ['battle.detail', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 状态明细（点名牌查看该单位的全部状态）
  ['battle.detail.item', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 状态明细里的一条
  ['battle.popup', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 伤害数字
  ['battle.info', { kind: 'element', states: [], group: '战斗界面 (`core:battle`)' }], // 回合与操作提示
  ['battle.team', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 我方状态栏
  ['battle.member', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 我方一名单位的状态（HP、MP、蓄势、接力槽）
  ['battle.member.finisher', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '战斗界面 (`core:battle`)' }], // 秘技／化身技按钮
  ['battle.member.skill', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '战斗界面 (`core:battle`)' }], // 单位主动技能按钮
  ['battle.skill.targets', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 单体主动技能的目标选择层
  ['battle.skill.targets.title', { kind: 'element', states: [], group: '战斗界面 (`core:battle`)' }], // 主动技能目标选择标题
  ['battle.skill.target', { kind: 'list', states: ['hover', 'pressed'], group: '战斗界面 (`core:battle`)' }], // 单体主动技能的一个目标
  ['battle.skill.target.cancel', { kind: 'control', states: ['hover', 'pressed'], group: '战斗界面 (`core:battle`)' }], // 取消主动技能目标选择
  ['battle.hand', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 手牌区
  ['battle.card', { kind: 'list', states: ['hover', 'pressed', 'active', 'disabled'], group: '战斗界面 (`core:battle`)' }], // 手牌里的一张行动卡
  ['battle.picked', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 已选的三张
  ['battle.picked.slot', { kind: 'list', states: [], group: '战斗界面 (`core:battle`)' }], // 已选的一格
  ['battle.picked.card', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '战斗界面 (`core:battle`)' }], // 已选的一张（点击撤回）
  ['battle.relay', { kind: 'list', states: ['hover', 'pressed', 'active', 'disabled'], group: '战斗界面 (`core:battle`)' }], // 接力按钮（点按依次换接力对象）
  ['battle.button.go', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '战斗界面 (`core:battle`)' }], // 「出击」
  ['battle.button.menu', { kind: 'control', states: ['hover', 'pressed'], group: '战斗界面 (`core:battle`)' }], // 「菜单」
  ['battle.menu', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 战斗菜单
  ['battle.menu.button', { kind: 'list', states: ['hover', 'pressed'], group: '战斗界面 (`core:battle`)' }], // 战斗菜单里的按钮
  ['battle.result', { kind: 'container', states: [], group: '战斗界面 (`core:battle`)' }], // 结算画面
  ['battle.result.title', { kind: 'element', states: [], group: '战斗界面 (`core:battle`)' }], // 胜利／败北
  ['battle.button.continue', { kind: 'control', states: ['hover', 'pressed'], group: '战斗界面 (`core:battle`)' }], // 结算后的「继续」
  ['home.empty.title', { kind: 'element', states: [], group: '主页 (`core:home`)' }], // 空状态标题
  ['home.empty.desc', { kind: 'element', states: [], group: '主页 (`core:home`)' }], // 空状态说明
  ['home.button.import', { kind: 'control', states: ['hover', 'pressed'], group: '主页 (`core:home`)' }], // 空状态「打开离线导入面板」
  ['home.button.trust', { kind: 'control', states: ['hover', 'pressed'], group: '主页 (`core:home`)' }], // 空状态「查看扩展单元信任状态」
  ['settings.lang.opt', { kind: 'list', states: ['checked'], group: '独立设置界面' }], // 界面语言下拉里按 lang 表列出的语言项（Q88）
  ['settings.label.skin', { kind: 'element', states: [], group: '独立设置界面' }], // 界面皮肤设置项标签文字
  ['settings.group.head', { kind: 'container', states: [], group: '独立设置界面' }], // 分组标题栏（标题、说明与「恢复本组默认」）
  ['settings.impl.screen', { kind: 'list', states: [], group: '独立设置界面' }], // 「界面实现」里按界面分的一组候选
  ['settings.impl.radio', { kind: 'list', states: ['checked'], group: '独立设置界面' }], // 候选前的单选钮
  ['settings.tag.declared', { kind: 'element', states: [], group: '独立设置界面' }], // 「由数据包指定」
  ['settings.tag.unloaded', { kind: 'element', states: [], group: '独立设置界面' }], // 「已卸载」
  ['settings.tag.active', { kind: 'element', states: [], group: '独立设置界面' }], // 「当前已生效」
  ['settings.tag.unavailable', { kind: 'element', states: [], group: '独立设置界面' }], // 「暂未提供」
  ['shell.capsule.count', { kind: 'element', states: [], group: '外壳顶栏' }], // 日志胶囊里的条数
  ['shell.frame', { kind: 'container', states: [], group: '外壳常驻区' }], // 外壳底板（顶栏、主卡片与底栏的容器）
  ['slots.item.bar.fill', { kind: 'list', states: [], group: '外壳常驻区' }], // 任务槽进度条的填充
  ['dock.bar.fill', { kind: 'element', states: [], group: '外壳常驻区' }], // 停靠栏总进度条的填充
  ['history.capacity', { kind: 'element', states: [], group: '历史面板 (`history`)' }], // 「最近 500 条」容量说明
  ['history.list', { kind: 'container', states: [], group: '历史面板 (`history`)' }], // 台词列表滚动区
  // 模态层里的动作按钮：同类名 modal.button，按用途给实例名（与表里的 modal.button.cancel／confirm 同一写法）
  ['modal.button.close', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 通用「关闭」
  ['modal.button.home', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 播放菜单与结束提示的「返回主页」
  ['modal.button.continue', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 播放菜单「继续」
  ['modal.button.save', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 播放菜单「存读档」
  ['modal.button.settings', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 播放菜单「设置」
  ['modal.button.copy', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 剧本停止提示「复制错误日志」
  ['modal.button.load', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 「加载存档」「仍然读取」
  ['modal.button.pick-zip', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 离线导入「选择 ZIP 文件…」
  ['modal.button.pick-directory', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 离线导入「选择目录…」
  ['import.pack.button', { kind: 'list', states: ['hover', 'pressed'], group: '离线导入' }], // 已保存的包逐项「装载」
  ['save.tab.manual', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '存读档模态 (`save`)' }], // 「手动 · 01—20」页签
  ['save.tab.auto', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '存读档模态 (`save`)' }], // 「自动」页签
  ['save.tab.quick', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '存读档模态 (`save`)' }], // 「快速」页签
  ['degrade.button.export', { kind: 'control', states: ['hover', 'pressed'], group: '降级记录看板' }], // 降级记录「导出清单」
  // 离线翻译看板（设计稿只列了框体、拖放区、步骤与产物等 8 个名字，其余控件按实现补上）
  ['translate.pills', { kind: 'container', states: [], group: '离线翻译看板' }], // 顶部胶囊行
  ['translate.pill.worker', { kind: 'element', states: [], group: '离线翻译看板' }], // 「处理器：隔离 Worker」
  ['translate.pill.budget', { kind: 'element', states: [], group: '离线翻译看板' }], // 「预算：…」
  ['translate.button.close', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 「关闭看板」
  ['translate.left', { kind: 'container', states: [], group: '离线翻译看板' }], // 左侧作业信息栏
  ['translate.meta', { kind: 'container', states: [], group: '离线翻译看板' }], // 作业信息列表
  ['translate.meta.toggle', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 竖屏折叠的「作业信息」
  ['translate.foot', { kind: 'container', states: [], group: '离线翻译看板' }], // 底部进度栏
  ['translate.button.pick-zip', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 「选择 ZIP 文件…」
  ['translate.button.pick-directory', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 「选择目录…」
  ['translate.detect', { kind: 'list', states: ['hover', 'pressed', 'active'], group: '离线翻译看板' }], // 探测结果卡片
  ['translate.detect.format', { kind: 'list', states: [], group: '离线翻译看板' }], // 探测结果的格式名
  ['translate.button.change', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 「换一个输入」
  ['translate.button.retry-emit', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 「只重试写出」
  ['translate.button.discard', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 「放弃」
  ['translate.warning', { kind: 'element', states: [], group: '离线翻译看板' }], // 置信度、预算与失败的提示
  ['translate.budget', { kind: 'container', states: [], group: '离线翻译看板' }], // 超出预算卡片
  ['translate.input.time', { kind: 'control', states: [], group: '离线翻译看板' }], // 时间上限
  ['translate.input.input-bytes', { kind: 'control', states: [], group: '离线翻译看板' }], // 输入上限
  ['translate.input.output-bytes', { kind: 'control', states: [], group: '离线翻译看板' }], // 输出上限
  ['translate.button.back', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 预算卡片「返回」
  ['translate.button.budget', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 「应用新预算并重试」
  ['translate.products', { kind: 'container', states: [], group: '离线翻译看板' }], // 产物区
  ['translate.product.button', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '离线翻译看板' }], // 产物逐个「装载」
  ['playback.button.back', { kind: 'control', states: ['hover', 'pressed'], group: '播放栏与演出' }], // 内置剧情和选项的返回动作
  ['playback.view', { kind: 'container', states: [], group: '播放栏与演出' }], // 对话与选项所在的可聚焦播放区（键盘推进）
  ['playback.stage', { kind: 'container', states: [], group: '播放栏与演出' }], // 播放区底板（舞台合成器画的剧情画面不在皮肤范围内）
  ['playback.backdrop', { kind: 'element', states: [], group: '播放栏与演出' }], // 16:9 舞台底板
  ['shell.log.entry', { kind: 'list', states: [], group: '外壳顶栏' }], // 运行日志的一条
  ['playback.export', { kind: 'control', states: [], group: '播放栏与演出' }], // 剪贴板不可用时供手动复制的文本框
  ['scale.modal.slider', { kind: 'control', states: [], group: '外壳顶栏' }], // 比例弹窗滑动条
  ['scale.modal.button', { kind: 'control', states: ['hover', 'pressed'], group: '外壳顶栏' }], // 比例弹窗调节按钮
  ['settings.select.story-key', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.button.save-keys', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.button.reset-keys', { kind: 'control', states: ['hover', 'pressed'], group: '独立设置界面' }],
  ['settings.nav.keyboard', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }],
  ['settings.group.keyboard', { kind: 'container', states: [], group: '独立设置界面' }],
  ['settings.label.input-scheme', { kind: 'element', states: [], group: '独立设置界面' }], // 剧情输入方案标题
  ['settings.scheme.list', { kind: 'container', states: [], group: '独立设置界面' }], // 剧情输入方案候选框
  ['settings.scheme.opt', { kind: 'list', states: [], group: '独立设置界面' }], // 剧情输入方案候选项
  ['settings.scheme.radio', { kind: 'list', states: ['checked'], group: '独立设置界面' }], // 剧情输入方案单选钮
  ['settings.nav.storage', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 存储与清理分组按钮
  ['settings.group.storage', { kind: 'container', states: [], group: '独立设置界面' }], // 存储与清理分组容器
  ['settings.nav.platform', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 宿主与平台分组按钮
  ['settings.group.platform', { kind: 'container', states: [], group: '独立设置界面' }], // 宿主与平台分组容器
  ['settings.label.host-backend', { kind: 'element', states: [], group: '独立设置界面' }], // 宿主后端标题
  ['settings.host.list', { kind: 'container', states: [], group: '独立设置界面' }], // 宿主后端候选框
  ['settings.host.opt', { kind: 'list', states: [], group: '独立设置界面' }], // 宿主后端候选项
  ['settings.host.radio', { kind: 'list', states: ['checked'], group: '独立设置界面' }], // 宿主后端单选钮
  ['settings.button.reset-storage', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }], // 存储与清理恢复默认按钮
  ['settings.gc.toggle', { kind: 'control', states: ['checked', 'disabled'], group: '独立设置界面' }], // 孤儿自动提醒总开关
  ['settings.gc.age', { kind: 'list', states: ['hover', 'pressed', 'active', 'disabled'], group: '独立设置界面' }], // 孤儿时长阈值选项
  ['settings.gc.bytes', { kind: 'list', states: ['hover', 'pressed', 'active', 'disabled'], group: '独立设置界面' }], // 孤儿空间阈值选项
  ['settings.gc.cooldown', { kind: 'list', states: ['hover', 'pressed', 'active', 'disabled'], group: '独立设置界面' }], // 孤儿提醒频率选项
  ['settings.gc.button.scan', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }], // 立即扫描并管理孤儿数据按钮
  ['settings.gc.warning', { kind: 'element', states: [], group: '独立设置界面' }], // 关闭孤儿自动提醒后的风险告知
  ['gc.frame', { kind: 'container', states: [], group: '孤儿垃圾清理模态窗' }], // 孤儿清理窗口容器
  ['gc.warning', { kind: 'element', states: [], group: '孤儿垃圾清理模态窗' }], // 孤儿清理告警横幅
  ['gc.summary', { kind: 'element', states: [], group: '孤儿垃圾清理模态窗' }], // 孤儿清理统计摘要
  ['gc.list', { kind: 'container', states: [], group: '孤儿垃圾清理模态窗' }], // 孤儿候选清单列表
  ['gc.item', { kind: 'list', states: ['checked'], group: '孤儿垃圾清理模态窗' }], // 孤儿候选单项行
  ['gc.item.checkbox', { kind: 'list', states: ['checked'], group: '孤儿垃圾清理模态窗' }], // 孤儿候选复选框
  ['gc.tag.reason', { kind: 'element', states: [], group: '孤儿垃圾清理模态窗' }], // 超时或空间超限原因标签
  ['gc.tag.info', { kind: 'element', states: [], group: '孤儿垃圾清理模态窗' }], // 未达自动阈值说明标签
  ['gc.tag.protected', { kind: 'element', states: [], group: '孤儿垃圾清理模态窗' }], // 受保护进度块（closed）标签
  ['gc.tag.cleanable', { kind: 'element', states: [], group: '孤儿垃圾清理模态窗' }], // 可清理数据块（public）标签
  ['gc.tag.remote', { kind: 'element', states: [], group: '孤儿垃圾清理模态窗' }], // 另一设备清理建议标签
  ['gc.button.dismiss-remote', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '孤儿垃圾清理模态窗' }], // 忽略跨端清理建议按钮
  ['gc.button.skip', { kind: 'control', states: ['hover', 'pressed'], group: '孤儿垃圾清理模态窗' }], // 暂不处理并跳过本批按钮
  ['gc.button.purge', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '孤儿垃圾清理模态窗' }], // 清理所选项按钮
  ['save.inheritance.rule', { kind: 'control', states: ['disabled'], group: '存读档弹窗' }], // 继承方案
  ['save.inheritance.target', { kind: 'control', states: ['disabled'], group: '存读档弹窗' }], // 新槽编号
  ['save.button.inherit', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '存读档弹窗' }], // 从原槽开始新周目
  ['save.button.sync', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '存读档弹窗' }], // 立即云同步按钮
  ['save.button.conflicts', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '存读档弹窗' }], // 解决冲突按钮
  ['save.button.export', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '存读档弹窗' }], // 导出跨端存档包按钮
  ['save.button.import', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '存读档弹窗' }], // 导入跨端存档包按钮
  ['settings.cloud.body', { kind: 'container', states: [], group: '独立设置界面' }], // 云同步与跨端存档包分组容器
  ['settings.cloud.sync', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }], // 独立设置立即云同步按钮
  ['settings.cloud.conflicts', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }], // 独立设置裁决冲突按钮
  ['settings.cloud.export', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }], // 独立设置导出存档包按钮
  ['settings.cloud.import', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }], // 独立设置导入存档包按钮
  ['cloud.conflict.frame', { kind: 'container', states: [], group: '云存档与跨端包模态窗' }], // 冲突裁决弹窗容器
  ['cloud.conflict.list', { kind: 'container', states: [], group: '云存档与跨端包模态窗' }], // 冲突条目列表
  ['cloud.conflict.item', { kind: 'list', states: [], group: '云存档与跨端包模态窗' }], // 单个冲突槽位行
  ['cloud.conflict.keep-local', { kind: 'control', states: ['hover', 'pressed'], group: '云存档与跨端包模态窗' }], // 保留本地版本按钮
  ['cloud.conflict.use-remote', { kind: 'control', states: ['hover', 'pressed'], group: '云存档与跨端包模态窗' }], // 采用云端版本按钮
  ['cloud.conflict.keep-both', { kind: 'control', states: ['hover', 'pressed'], group: '云存档与跨端包模态窗' }], // 两份都保留存副本槽按钮
  ['cloud.import.frame', { kind: 'container', states: [], group: '云存档与跨端包模态窗' }], // 导入／导出存档包弹窗容器
  ['cloud.import.file', { kind: 'control', states: ['hover', 'pressed'], group: '云存档与跨端包模态窗' }], // 选择存档包文件按钮
  ['cloud.import.textarea', { kind: 'control', states: [], group: '云存档与跨端包模态窗' }], // 存档包 JSON 粘贴框
  ['cloud.import.apply', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '云存档与跨端包模态窗' }], // 开始校验并导入按钮
  ['cloud.warning', { kind: 'element', states: [], group: '云存档与跨端包模态窗' }], // 导入或裁决错误提示条
  // Phase 5 第 1 批：独立设置界面「下载线路」与「账号」分组（doc-v1.129.0）
  ['settings.route.status', { kind: 'element', states: [], group: '独立设置界面' }],
  ['settings.route.url', { kind: 'control', states: [], group: '独立设置界面' }],
  ['settings.route.save', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.route.clear', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.route.probe', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.route.list', { kind: 'container', states: [], group: '独立设置界面' }],
  ['settings.route.opt', { kind: 'list', states: [], group: '独立设置界面' }],
  ['settings.route.radio', { kind: 'list', states: ['checked'], group: '独立设置界面' }],
  ['settings.transport.list', { kind: 'container', states: [], group: '独立设置界面' }],
  ['settings.transport.opt', { kind: 'list', states: [], group: '独立设置界面' }],
  ['settings.transport.radio', { kind: 'list', states: ['checked'], group: '独立设置界面' }],
  ['settings.account.isolation', { kind: 'element', states: [], group: '独立设置界面' }],
  ['settings.account.summary', { kind: 'element', states: [], group: '独立设置界面' }],
  ['settings.account.username', { kind: 'control', states: [], group: '独立设置界面' }],
  ['settings.account.password', { kind: 'control', states: [], group: '独立设置界面' }],
  ['settings.account.login', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.account.transfer-code', { kind: 'control', states: [], group: '独立设置界面' }],
  ['settings.account.transfer-pass', { kind: 'control', states: [], group: '独立设置界面' }],
  ['settings.account.transfer-redeem', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.account.refresh', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.account.logout', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.account.transfer-issue', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.account.transfer-result', { kind: 'element', states: [], group: '独立设置界面' }],
  ['settings.account.realname-name', { kind: 'control', states: [], group: '独立设置界面' }],
  ['settings.account.realname-id', { kind: 'control', states: [], group: '独立设置界面' }],
  ['settings.account.realname-submit', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.account.realname-sync', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  ['settings.account.feedback', { kind: 'element', states: [], group: '独立设置界面' }],
  // Phase 5 第 2 批：分发与热更新操作栏及设置检查入口（doc-v1.130.0）
  ['hotfix.bar', { kind: 'container', states: [], group: '外壳常驻区' }],
  ['hotfix.summary', { kind: 'element', states: [], group: '外壳常驻区' }],
  ['hotfix.button.check', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳常驻区' }],
  ['hotfix.button.apply', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳常驻区' }],
  ['hotfix.button.cancel', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳常驻区' }],
  ['settings.route.check-hotfix', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }],
  // Phase 5 第 3 批：顶栏「在线中心」胶囊与活动／公告／邮箱／社交三页签弹窗（doc-v1.131.0）
  ['shell.capsule.online-hub', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳顶栏' }],
  ['shell.capsule.online-hub.badge', { kind: 'element', states: [], group: '外壳顶栏' }],
  ['online-hub.frame', { kind: 'container', states: [], group: '在线中心弹窗' }],
  ['online-hub.tabs', { kind: 'container', states: [], group: '在线中心弹窗' }],
  ['online-hub.tab.liveops', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '在线中心弹窗' }],
  ['online-hub.tab.mail', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '在线中心弹窗' }],
  ['online-hub.tab.social', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '在线中心弹窗' }],
  ['online-hub.body', { kind: 'container', states: [], group: '在线中心弹窗' }],
  ['online-hub.status', { kind: 'element', states: [], group: '在线中心弹窗' }],
  ['online-hub.feedback', { kind: 'element', states: [], group: '在线中心弹窗' }],
  ['online-hub.button.refresh', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.event.item', { kind: 'list', states: [], group: '在线中心弹窗' }],
  ['online-hub.announcement.item', { kind: 'list', states: [], group: '在线中心弹窗' }],
  ['online-hub.announcement.read', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.mail.claim-all', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.mail.delete-read', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.mail.item', { kind: 'list', states: [], group: '在线中心弹窗' }],
  ['online-hub.mail.read', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.mail.claim', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.profile.card', { kind: 'container', states: [], group: '在线中心弹窗' }],
  ['online-hub.profile.name', { kind: 'control', states: [], group: '在线中心弹窗' }],
  ['online-hub.profile.bio', { kind: 'control', states: [], group: '在线中心弹窗' }],
  ['online-hub.profile.support-unit', { kind: 'control', states: [], group: '在线中心弹窗' }],
  ['online-hub.profile.support-label', { kind: 'control', states: [], group: '在线中心弹窗' }],
  ['online-hub.profile.save', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.social.search-input', { kind: 'control', states: [], group: '在线中心弹窗' }],
  ['online-hub.social.search-btn', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.social.search-item', { kind: 'list', states: [], group: '在线中心弹窗' }],
  ['online-hub.social.request-send', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.social.request-item', { kind: 'list', states: [], group: '在线中心弹窗' }],
  ['online-hub.social.request-accept', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.social.request-reject', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.social.request-cancel', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.social.friend-item', { kind: 'list', states: [], group: '在线中心弹窗' }],
  ['online-hub.social.friend-remove', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.social.friend-block', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  ['online-hub.social.blocked-item', { kind: 'list', states: [], group: '在线中心弹窗' }],
  ['online-hub.social.unblock', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '在线中心弹窗' }],
  // Phase 5 第 4 批：顶栏独立「扭蛋」「商城」胶囊、弹窗与设置提供方切换（doc-v1.132.0）
  ['shell.capsule.gacha', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳顶栏' }],
  ['shell.capsule.payment', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳顶栏' }],
  ['settings.gacha.rng.list', { kind: 'container', states: [], group: '独立设置界面' }],
  ['settings.gacha.rng.opt', { kind: 'list', states: [], group: '独立设置界面' }],
  ['settings.gacha.rng.radio', { kind: 'list', states: ['checked'], group: '独立设置界面' }],
  ['settings.payment.provider.list', { kind: 'container', states: [], group: '独立设置界面' }],
  ['settings.payment.provider.opt', { kind: 'list', states: [], group: '独立设置界面' }],
  ['settings.payment.provider.radio', { kind: 'list', states: ['checked'], group: '独立设置界面' }],
  ['gacha.frame', { kind: 'container', states: [], group: '扭蛋弹窗' }],
  ['gacha.status', { kind: 'element', states: [], group: '扭蛋弹窗' }],
  ['gacha.feedback', { kind: 'element', states: [], group: '扭蛋弹窗' }],
  ['gacha.button.refresh', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '扭蛋弹窗' }],
  ['gacha.pools.list', { kind: 'container', states: [], group: '扭蛋弹窗' }],
  ['gacha.pool.item', { kind: 'list', states: ['active'], group: '扭蛋弹窗' }],
  ['gacha.pool.select', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '扭蛋弹窗' }],
  ['gacha.pool.rates', { kind: 'element', states: [], group: '扭蛋弹窗' }],
  ['gacha.pool.pity', { kind: 'element', states: [], group: '扭蛋弹窗' }],
  ['gacha.actions', { kind: 'container', states: [], group: '扭蛋弹窗' }],
  ['gacha.draw.one', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '扭蛋弹窗' }],
  ['gacha.draw.ten', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '扭蛋弹窗' }],
  ['gacha.draw.simulate', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '扭蛋弹窗' }],
  ['gacha.exchange.list', { kind: 'container', states: [], group: '扭蛋弹窗' }],
  ['gacha.exchange.btn', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '扭蛋弹窗' }],
  ['gacha.results', { kind: 'container', states: [], group: '扭蛋弹窗' }],
  ['gacha.result.item', { kind: 'list', states: [], group: '扭蛋弹窗' }],
  ['gacha.history.list', { kind: 'container', states: [], group: '扭蛋弹窗' }],
  ['gacha.history.item', { kind: 'list', states: [], group: '扭蛋弹窗' }],
  ['payment.frame', { kind: 'container', states: [], group: '商城与支付弹窗' }],
  ['payment.isolation', { kind: 'element', states: [], group: '商城与支付弹窗' }],
  ['payment.status', { kind: 'element', states: [], group: '商城与支付弹窗' }],
  ['payment.feedback', { kind: 'element', states: [], group: '商城与支付弹窗' }],
  ['payment.realname-hint', { kind: 'control', states: ['hover', 'pressed'], group: '商城与支付弹窗' }],
  ['payment.save-boundary', { kind: 'element', states: [], group: '商城与支付弹窗' }],
  ['payment.button.refresh', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '商城与支付弹窗' }],
  ['payment.balance.list', { kind: 'container', states: [], group: '商城与支付弹窗' }],
  ['payment.balance.item', { kind: 'list', states: [], group: '商城与支付弹窗' }],
  ['payment.products.list', { kind: 'container', states: [], group: '商城与支付弹窗' }],
  ['payment.product.item', { kind: 'list', states: [], group: '商城与支付弹窗' }],
  ['payment.product.buy', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '商城与支付弹窗' }],
  ['payment.orders.list', { kind: 'container', states: [], group: '商城与支付弹窗' }],
  ['payment.order.item', { kind: 'list', states: [], group: '商城与支付弹窗' }],
  ['payment.order.poll', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '商城与支付弹窗' }],
  ['payment.order.cancel', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '商城与支付弹窗' }],
  // 控件级皮肤深化第 1 批（doc-v1.143.0）：探索地图（core:explore）、养成界面（core:growth）与图鉴·任务·商店（core:gallery／core:quests／core:shop）
  ['explore.frame', { kind: 'container', states: [], group: '探索地图 (`core:explore`)' }],
  ['explore.field', { kind: 'container', states: [], group: '探索地图 (`core:explore`)' }],
  ['explore.hotspots', { kind: 'container', states: [], group: '探索地图 (`core:explore`)' }],
  ['explore.hotspot', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '探索地图 (`core:explore`)' }],
  ['explore.hotspot.label', { kind: 'list', states: [], group: '探索地图 (`core:explore`)' }],
  ['explore.info', { kind: 'element', states: [], group: '探索地图 (`core:explore`)' }],
  ['explore.controls', { kind: 'container', states: [], group: '探索地图 (`core:explore`)' }],
  ['explore.button.items', { kind: 'control', states: ['hover', 'pressed'], group: '探索地图 (`core:explore`)' }],
  ['explore.button.leave', { kind: 'control', states: ['hover', 'pressed'], group: '探索地图 (`core:explore`)' }],
  ['explore.items', { kind: 'container', states: [], group: '探索地图 (`core:explore`)' }],
  ['explore.empty', { kind: 'element', states: [], group: '探索地图 (`core:explore`)' }],
  ['explore.item', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '探索地图 (`core:explore`)' }],
  ['explore.item.name', { kind: 'list', states: [], group: '探索地图 (`core:explore`)' }],
  ['growth.frame', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.head', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.title', { kind: 'element', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.target', { kind: 'element', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.level', { kind: 'element', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.stats', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.next', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.awaken', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.equipment', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.equipment.item', { kind: 'list', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.equipment.toggle', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '养成界面 (`core:growth`)' }],
  ['growth.skills', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.skill.item', { kind: 'list', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.skill.enhance', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '养成界面 (`core:growth`)' }],
  ['growth.owned', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.owned.title', { kind: 'element', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.empty', { kind: 'element', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.status', { kind: 'element', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.controls', { kind: 'container', states: [], group: '养成界面 (`core:growth`)' }],
  ['growth.button.enhance', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '养成界面 (`core:growth`)' }],
  ['growth.button.awaken', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '养成界面 (`core:growth`)' }],
  ['growth.button.back', { kind: 'control', states: ['hover', 'pressed'], group: '养成界面 (`core:growth`)' }],
  ['collection.frame', { kind: 'container', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.title', { kind: 'element', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.body', { kind: 'container', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.status', { kind: 'element', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.empty', { kind: 'element', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.note', { kind: 'list', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.button.back', { kind: 'control', states: ['hover', 'pressed'], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.gallery.grid', { kind: 'container', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.card.gallery', { kind: 'list', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.gallery.unlock', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.card.quests', { kind: 'list', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.quests.actions', { kind: 'list', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.quests.rewards', { kind: 'list', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.quests.complete', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.quests.claim', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.quests.track', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.card.shop', { kind: 'list', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.shop.prices', { kind: 'list', states: [], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  ['collection.shop.purchase', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '图鉴·任务·商店 (`core:gallery`／`core:quests`／`core:shop`)' }],
  // Q125 自动存档与快速存档槽（doc-v1.145.0）
  ['dialog.tool.qsave', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '对话框与工具条' }], // 快存按钮
  ['dialog.tool.qload', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '对话框与工具条' }], // 快读按钮
  ['playback.toast', { kind: 'element', states: [], group: '播放栏与演出' }], // 快存与快读轻量状态提示条
  ['settings.autosave.body', { kind: 'container', states: [], group: '独立设置界面' }], // 存储与清理分组中的自动存档配置区
  ['settings.autosave.toggle', { kind: 'control', states: ['checked', 'disabled'], group: '独立设置界面' }], // 自动存档总开关
  ['settings.autosave.scene', { kind: 'control', states: ['checked', 'disabled'], group: '独立设置界面' }], // 进入场景或节点时自动存档开关
  ['settings.autosave.choice', { kind: 'control', states: ['checked', 'disabled'], group: '独立设置界面' }], // 进入分支选择前自动存档开关
]

export const SKIN_NAMES: ReadonlyMap<string, SkinNameEntry> = new Map<string, SkinNameEntry>([
  ...GENERATED_SKIN_NAMES.filter(([name]) => !DEMO_ONLY.has(name)),
  ...SUPPLEMENT,
])
