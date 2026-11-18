// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 由开发者放行的 Phase 3 设计稿（控件皮肤名对照规范第 3 节）生成，200 个；勿手改，补充的名字写在 skin-names.ts。
// 生成：node gen-skin-names.mjs <设计稿 04> src/shared/skin-names.generated.ts
import type { SkinNameEntry } from './skin-names'

export const GENERATED_SKIN_NAMES: ReadonlyArray<readonly [string, SkinNameEntry]> = [
  ['shell.topbar', { kind: 'container', states: [], group: '外壳顶栏' }], // 外壳最顶层操作条底板，高 52px
  ['shell.brand', { kind: 'container', states: [], group: '外壳顶栏' }], // 外壳左侧品牌标识区容器
  ['shell.brand.icon', { kind: 'element', states: [], group: '外壳顶栏' }], // 品牌图标徽章（"A"）
  ['shell.brand.text', { kind: 'element', states: [], group: '外壳顶栏' }], // 品牌名称文字
  ['shell.capsule.log', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳顶栏' }], // 运行日志胶囊，带条数徽标，触控补足
  ['shell.capsule.import', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳顶栏' }], // 离线资源包导入胶囊
  ['shell.capsule.translate', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳顶栏' }], // 离线翻译看板胶囊
  ['shell.capsule.trust', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳顶栏' }], // 信任管理胶囊
  ['shell.capsule.route', { kind: 'control', states: ['disabled'], group: '外壳顶栏' }], // 线路胶囊（Q40 置灰标「暂未提供」）
  ['shell.capsule.trust-warning', { kind: 'control', states: ['hover', 'pressed'], group: '外壳顶栏' }], // 官方签名清单过期警告胶囊（条件展示，点击打开说明框）
  ['shell.capsule.scale', { kind: 'control', states: ['hover', 'pressed'], group: '外壳顶栏' }], // 界面缩放比例胶囊（循环 90/100/110/125%）
  ['shell.capsule.theme', { kind: 'control', states: ['hover', 'pressed'], group: '外壳顶栏' }], // 当前主题指示胶囊（浅色时标「浅色」、深色时标「深色」）
  ['navigator.back', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 全局导航栈返回胶囊按键（栈深 时显示，）
  ['shell.button.primary', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 外壳强调/主要操作按键
  ['shell.card', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 外壳主卡片容器底板
  ['shell.card.save', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 主页侧栏「存读档」卡片底板
  ['shell.card.settings', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 主页侧栏「设置」卡片底板
  ['shell.card.title.save', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 主页存读档卡片标题文字（「存读档」）
  ['shell.card.title.settings', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 主页设置卡片标题文字（「设置」）
  ['shell.card.desc.save', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 主页存读档卡片入口用途描述文字
  ['shell.card.desc.settings', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 主页设置卡片入口用途描述文字
  ['shell.pane.left', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 外壳主卡片左侧品牌与运行信息栏底板
  ['shell.pane.right', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 外壳主卡片右侧业务与控制面主栏底板
  ['shell.brand.sub', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 品牌副标题文字
  ['shell.capsule.meta', { kind: 'control', states: ['hover', 'pressed'], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 小屏折叠信息切换胶囊
  ['shell.meta', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息定义列表 dl 底板
  ['shell.meta.label.tier', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项标题：运行环境
  ['shell.meta.label.channel', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项标题：构建渠道
  ['shell.meta.label.build', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项标题：构建标识
  ['shell.meta.label.units', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项标题：已装载扩展单元
  ['shell.meta.label.signing', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项标题：官方签名清单
  ['shell.meta.label.trust', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项标题：信任存储
  ['shell.meta.value.tier', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项取值：运行环境
  ['shell.meta.value.channel', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项取值：构建渠道
  ['shell.meta.value.build', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项取值：构建标识
  ['shell.meta.value.units', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项取值：已装载扩展单元
  ['shell.meta.value.signing', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项取值：官方签名清单
  ['shell.meta.value.trust', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 运行信息项取值：信任存储
  ['shell.phase', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 启动状态横幅底板（支持 pending / danger 色调）
  ['shell.phase.title', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 启动状态横幅标题
  ['shell.phase.detail', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 启动状态横幅明细描述
  ['shell.slots', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 任务槽与已装载单元列表 ul 容器底板
  ['slots.empty', { kind: 'list', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 尚未装载扩展单元空状态底板
  ['slots.item', { kind: 'list', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 任务槽或扩展单元单项槽位卡片底板
  ['slots.item.icon', { kind: 'list', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 槽位状态图标指示器
  ['slots.item.name', { kind: 'list', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 槽位单元名称与版本标识
  ['slots.item.meta', { kind: 'list', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 槽位类别或体积元数据
  ['slots.item.detail', { kind: 'list', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 槽位状态明细与被拒原因说明
  ['slots.item.bar', { kind: 'list', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 槽位任务紧凑进度条
  ['slots.item.button', { kind: 'list', states: ['hover', 'pressed'], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 槽位操作按键（卸载/重试/确认重下，）
  ['dock.frame', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 底部装载停靠栏外框
  ['dock.row', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 下载停靠栏信息行底板
  ['dock.pct', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 下载停靠栏总百分比文本
  ['dock.desc', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 下载停靠栏字节量统计文本
  ['dock.speed', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 下载停靠栏实时速率文本
  ['dock.bar', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 底部全局装载进度条
  ['dock.status', { kind: 'control', states: ['hover', 'pressed'], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 下载停靠栏状态可点击操作行
  ['shell.note', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 外壳知情权与注释文本底板
  ['shell.footer', { kind: 'container', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 外壳底部常驻状态栏底板
  ['shell.footer.text.trust', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 底栏左侧信任存储说明文本
  ['shell.footer.text.build', { kind: 'element', states: [], group: '外壳常驻与导航（L11 控制面，Q89）' }], // 底栏右侧构建渠道与标识文本
  ['home.frame', { kind: 'container', states: [], group: '主页 (`core:home`)' }], // 主页根视区背景画板
  ['home.title', { kind: 'element', states: [], group: '主页 (`core:home`)' }], // 主页剧本章节目录主标题文本
  ['home.subtitle', { kind: 'element', states: [], group: '主页 (`core:home`)' }], // 主页章节序列副标题描述文本
  ['home.chapter', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '主页 (`core:home`)' }], // 章节列表单项卡片底板
  ['home.chapter.badge', { kind: 'list', states: [], group: '主页 (`core:home`)' }], // 章节卡片状态徽标（「已开放」「尚未开放」）
  ['home.button.enter', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '主页 (`core:home`)' }], // 章节卡片进入本章动作按键
  ['home.button.save', { kind: 'control', states: ['hover', 'pressed'], group: '主页 (`core:home`)' }], // 存读档卡片打开动作按钮
  ['home.button.settings', { kind: 'control', states: ['hover', 'pressed'], group: '主页 (`core:home`)' }], // 设置卡片进入动作按钮
  ['home.empty', { kind: 'container', states: [], group: '主页 (`core:home`)' }], // 剧本章节为空时的居中空状态底板
  ['settings.frame', { kind: 'container', states: [], group: '独立设置界面' }], // 独立设置界面主框体视区
  ['settings.head', { kind: 'container', states: [], group: '独立设置界面' }], // 设置界面头部栏底板
  ['settings.title', { kind: 'element', states: [], group: '独立设置界面' }], // 设置界面主标题文本
  ['settings.close', { kind: 'control', states: ['hover', 'pressed'], group: '独立设置界面' }], // 设置抽屉关闭胶囊按键
  ['settings.nav.audio', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 设置左侧「声音通道」导航选项卡
  ['settings.nav.text', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 设置左侧「文字与阅读」导航选项卡
  ['settings.nav.display', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 设置左侧「画面与皮肤」导航选项卡
  ['settings.nav.route', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // 设置左侧「下载线路」导航选项卡（Q40 置灰）
  ['settings.nav.account', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // 设置左侧「账号」导航选项卡（Q73 / Q40 置灰）
  ['settings.group.audio', { kind: 'container', states: [], group: '独立设置界面' }], // 声音通道混音设置分组卡片底板
  ['settings.group.text', { kind: 'container', states: [], group: '独立设置界面' }], // 文本排印与自动推进分组卡片底板
  ['settings.group.display', { kind: 'container', states: [], group: '独立设置界面' }], // 画面、皮肤与界面实现分组卡片底板
  ['settings.group.route', { kind: 'container', states: ['disabled'], group: '独立设置界面' }], // 下载线路分组卡片底板（置灰）
  ['settings.group.account', { kind: 'container', states: ['disabled'], group: '独立设置界面' }], // 账号分组卡片底板（置灰）
  ['settings.label.master', { kind: 'element', states: [], group: '独立设置界面' }], // 主总音量设置项标签文字
  ['settings.label.bgm', { kind: 'element', states: [], group: '独立设置界面' }], // 背景音乐设置项标签文字
  ['settings.label.se', { kind: 'element', states: [], group: '独立设置界面' }], // 动作音效设置项标签文字
  ['settings.label.voice', { kind: 'element', states: [], group: '独立设置界面' }], // 角色台词语音设置项标签文字
  ['settings.label.ambient', { kind: 'element', states: [], group: '独立设置界面' }], // 环境氛围声设置项标签文字
  ['settings.label.cps', { kind: 'element', states: [], group: '独立设置界面' }], // 逐字排印速率设置项标签文字
  ['settings.label.auto-delay', { kind: 'element', states: [], group: '独立设置界面' }], // 自动推进等待延迟设置项标签文字
  ['settings.label.fast-unread', { kind: 'element', states: [], group: '独立设置界面' }], // 快进跳过未读剧本设置项标签文字
  ['settings.label.lang', { kind: 'element', states: [], group: '独立设置界面' }], // 界面语言设置项标签文字（Q88）
  ['settings.label.theme', { kind: 'element', states: [], group: '独立设置界面' }], // 界面外观主题设置项标签文字
  ['settings.label.scale', { kind: 'element', states: [], group: '独立设置界面' }], // 界面缩放比例设置项标签文字
  ['settings.label.impl', { kind: 'element', states: [], group: '独立设置界面' }], // 界面实现选择设置项标签文字
  ['settings.value.master', { kind: 'element', states: [], group: '独立设置界面' }], // 主总音量当前数值指示徽标
  ['settings.value.bgm', { kind: 'element', states: [], group: '独立设置界面' }], // 背景音乐当前数值指示徽标
  ['settings.value.se', { kind: 'element', states: [], group: '独立设置界面' }], // 动作音效当前数值指示徽标
  ['settings.value.voice', { kind: 'element', states: [], group: '独立设置界面' }], // 角色语音当前数值指示徽标
  ['settings.value.ambient', { kind: 'element', states: [], group: '独立设置界面' }], // 环境声当前数值指示徽标
  ['settings.value.cps', { kind: 'element', states: [], group: '独立设置界面' }], // 排印速率当前数值指示徽标
  ['settings.value.auto-delay', { kind: 'element', states: [], group: '独立设置界面' }], // 自动延迟当前数值指示徽标
  ['settings.range.track.master', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // Master 主音量滑块轨道
  ['settings.range.track.bgm', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // BGM 背景音乐滑块轨道
  ['settings.range.track.se', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // SE 动作音效滑块轨道
  ['settings.range.track.voice', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // Voice 台词语音滑块轨道
  ['settings.range.track.ambient', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // Ambient 环境声滑块轨道
  ['settings.range.track.cps', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // 逐字排印速率 CPS 滑块轨道
  ['settings.range.track.auto-delay', { kind: 'control', states: ['disabled'], group: '独立设置界面' }], // 自动等待延迟 auto-delay 滑块轨道
  ['settings.range.thumb.master', { kind: 'element', states: [], group: '独立设置界面' }], // Master 滑块拖拽把手贴图
  ['settings.range.thumb.bgm', { kind: 'element', states: [], group: '独立设置界面' }], // BGM 滑块拖拽把手贴图
  ['settings.range.thumb.se', { kind: 'element', states: [], group: '独立设置界面' }], // SE 滑块拖拽把手贴图
  ['settings.range.thumb.voice', { kind: 'element', states: [], group: '独立设置界面' }], // Voice 滑块拖拽把手贴图
  ['settings.range.thumb.ambient', { kind: 'element', states: [], group: '独立设置界面' }], // Ambient 滑块拖拽把手贴图
  ['settings.range.thumb.cps', { kind: 'element', states: [], group: '独立设置界面' }], // CPS 滑块拖拽把手贴图
  ['settings.range.thumb.auto-delay', { kind: 'element', states: [], group: '独立设置界面' }], // auto-delay 滑块拖拽把手贴图
  ['settings.check.instant-print', { kind: 'control', states: ['checked', 'disabled'], group: '独立设置界面' }], // 立即显示复选框（触控补足 ）
  ['settings.switch.fast-unread', { kind: 'control', states: ['checked', 'disabled'], group: '独立设置界面' }], // 快进跳过未读剧本切换开关轨道
  ['settings.switch.knob', { kind: 'element', states: [], group: '独立设置界面' }], // 切换开关滑动拨钮贴图
  ['settings.select.lang', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '独立设置界面' }], // 界面语言下拉选择器（Q88，）
  ['settings.lang.opt.system', { kind: 'control', states: ['hover', 'pressed', 'checked'], group: '独立设置界面' }], // 语言「跟随系统」选项
  ['settings.lang.opt.zh-cn', { kind: 'control', states: ['hover', 'pressed', 'checked'], group: '独立设置界面' }], // 语言「简体中文」选项（示意）
  ['settings.lang.opt.en-us', { kind: 'control', states: ['hover', 'pressed', 'checked'], group: '独立设置界面' }], // 语言「English」选项（示意）
  ['settings.button.reset-audio', { kind: 'control', states: ['hover', 'pressed'], group: '独立设置界面' }], // 声音分组「恢复本组默认」按键
  ['settings.button.reset-text', { kind: 'control', states: ['hover', 'pressed'], group: '独立设置界面' }], // 文字分组「恢复本组默认」按键
  ['settings.button.reset-display', { kind: 'control', states: ['hover', 'pressed'], group: '独立设置界面' }], // 画面分组「恢复本组默认」按键
  ['settings.scale.opt.p90', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 缩放 90% 预设胶囊选项
  ['settings.scale.opt.p100', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 缩放 100% 默认预设胶囊选项
  ['settings.scale.opt.p110', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 缩放 110% 预设胶囊选项
  ['settings.scale.opt.p125', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 缩放 125% 预设胶囊选项
  ['settings.theme.opt.light', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 浅色外观主题选项按键
  ['settings.theme.opt.dark', { kind: 'control', states: ['hover', 'pressed', 'active'], group: '独立设置界面' }], // 深色外观主题选项按键
  ['settings.impl.opt.default', { kind: 'control', states: ['hover', 'pressed', 'checked'], group: '独立设置界面' }], // 界面实现「跟随默认」单选选项
  ['settings.impl.opt', { kind: 'list', states: ['hover', 'pressed', 'checked'], group: '独立设置界面' }], // 具体界面候选实现单选选项行（卸载时标「[已卸载]」）
  ['settings.skin.card', { kind: 'list', states: ['hover', 'pressed', 'checked'], group: '独立设置界面' }], // 皮肤选择卡片底板（含内置示意与第三方）
  ['modal.mask', { kind: 'container', states: [], group: '二次确认模态窗' }], // 模态全屏半透明遮罩底板
  ['modal.frame', { kind: 'container', states: [], group: '二次确认模态窗' }], // 确认弹窗居中对话框框体
  ['modal.head', { kind: 'container', states: [], group: '二次确认模态窗' }], // 确认弹窗标题栏
  ['modal.title', { kind: 'element', states: [], group: '二次确认模态窗' }], // 确认弹窗警告标题文本
  ['modal.body', { kind: 'element', states: [], group: '二次确认模态窗' }], // 确认弹窗知情权说明文案正文
  ['modal.foot', { kind: 'container', states: [], group: '二次确认模态窗' }], // 确认弹窗底部操作按钮栏
  ['modal.button.cancel', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 弹窗取消操作按键
  ['modal.button.confirm', { kind: 'control', states: ['hover', 'pressed'], group: '二次确认模态窗' }], // 弹窗确认恢复操作按键
  ['dialog.panel', { kind: 'container', states: [], group: '对话框与工具条' }], // 剧本对话框主面板底板
  ['dialog.head', { kind: 'container', states: [], group: '对话框与工具条' }], // 对话框顶部说话人与工具条行
  ['dialog.speaker', { kind: 'element', states: [], group: '对话框与工具条' }], // 说话人角色名标签框
  ['dialog.text', { kind: 'element', states: [], group: '对话框与工具条' }], // 台词正文动态排印视区
  ['dialog.advance', { kind: 'element', states: [], group: '对话框与工具条' }], // 等待用户点击的跳动推进光标
  ['dialog.voice', { kind: 'element', states: [], group: '对话框与工具条' }], // 伴生语音播发状态小喇叭指示器
  ['dialog.unread.badge', { kind: 'element', states: [], group: '对话框与工具条' }], // ★ 未读新台词标记徽标
  ['dialog.unread.notice', { kind: 'element', states: [], group: '对话框与工具条' }], // 未读剧本自动停顿知情权悬浮胶囊
  ['dialog.toolbar', { kind: 'container', states: [], group: '对话框与工具条' }], // 微工具条横向容纳底板
  ['dialog.tool.auto', { kind: 'control', states: ['hover', 'pressed', 'disabled', 'active'], group: '对话框与工具条' }], // AUTO 自动推进按键
  ['dialog.tool.fast', { kind: 'control', states: ['hover', 'pressed', 'disabled', 'active'], group: '对话框与工具条' }], // SKIP 快进推进按键
  ['dialog.tool.log', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '对话框与工具条' }], // LOG 呼出历史面板按键
  ['dialog.tool.save', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '对话框与工具条' }], // SAVE 呼出存读档模态按键
  ['dialog.tool.hide', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '对话框与工具条' }], // HIDE 隐去界面回看立绘背景按键
  ['dialog.tool.settings', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '对话框与工具条' }], // SETTING 打开播放设置抽屉按键
  ['choice.panel', { kind: 'container', states: [], group: '选项分支 (`choice`)' }], // 选项分支弹出框面板容器
  ['choice.prompt', { kind: 'element', states: [], group: '选项分支 (`choice`)' }], // 选项分支引导语提示框
  ['choice.option', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '选项分支 (`choice`)' }], // 选项分支单项卡片按键
  ['choice.option.number', { kind: 'list', states: [], group: '选项分支 (`choice`)' }], // 选项序号数字标签（"01"）
  ['choice.option.hint', { kind: 'list', states: [], group: '选项分支 (`choice`)' }], // 选项准入条件提示微标
  ['choice.option.text', { kind: 'list', states: [], group: '选项分支 (`choice`)' }], // 选项分支卡片文本内容
  ['history.frame', { kind: 'container', states: [], group: '历史面板 (`history`)' }], // 历史回看模态框体
  ['history.head', { kind: 'container', states: [], group: '历史面板 (`history`)' }], // 历史回看头部操作栏
  ['history.title', { kind: 'element', states: [], group: '历史面板 (`history`)' }], // 历史回看标题文本
  ['history.close', { kind: 'control', states: ['hover', 'pressed'], group: '历史面板 (`history`)' }], // 历史面板关闭按键
  ['history.entry', { kind: 'list', states: [], group: '历史面板 (`history`)' }], // 角色台词历史卡片底板
  ['history.entry.narration', { kind: 'list', states: [], group: '历史面板 (`history`)' }], // 旁白台词历史卡片底板
  ['history.speaker', { kind: 'list', states: [], group: '历史面板 (`history`)' }], // 历史条目说话人姓名框
  ['history.text', { kind: 'list', states: [], group: '历史面板 (`history`)' }], // 历史条目台词文本内容区
  ['history.voice', { kind: 'list', states: ['hover', 'pressed', 'playing'], group: '历史面板 (`history`)' }], // 语音单条重播动作按键
  ['history.latest', { kind: 'control', states: ['hover', 'pressed'], group: '历史面板 (`history`)' }], // 悬浮「↓ 返回最新台词」快捷气泡胶囊
  ['history.empty', { kind: 'container', states: [], group: '历史面板 (`history`)' }], // 无历史记录时的中性说明底板
  ['save.frame', { kind: 'container', states: [], group: '存读档模态 (`save`)' }], // 存读档全屏模态窗口主框体
  ['save.head', { kind: 'container', states: [], group: '存读档模态 (`save`)' }], // 存读档头部选项卡栏
  ['save.tab', { kind: 'control', states: ['active', 'disabled'], group: '存读档模态 (`save`)' }], // 存档类型选项卡（手动/自动/快速）
  ['save.grid', { kind: 'container', states: [], group: '存读档模态 (`save`)' }], // 存档卡片网格视区容器
  ['save.card', { kind: 'list', states: [], group: '存读档模态 (`save`)' }], // 已存剧本进度槽位卡片底板
  ['save.card.empty', { kind: 'list', states: [], group: '存读档模态 (`save`)' }], // 空存档槽位卡片底板
  ['save.preview', { kind: 'list', states: [], group: '存读档模态 (`save`)' }], // 存档槽位台词预览视区
  ['save.button.write', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '存读档模态 (`save`)' }], // 保存/覆盖存档操作按键
  ['save.button.load', { kind: 'list', states: ['hover', 'pressed', 'disabled'], group: '存读档模态 (`save`)' }], // 读取存档进度操作按键
  ['playback.bar', { kind: 'container', states: [], group: '播放栏与演出' }], // 演出画面顶层悬浮控制栏
  ['playback.button.menu', { kind: 'control', states: ['hover', 'pressed'], group: '播放栏与演出' }], // 呼出播放菜单按键
  ['playback.button.degrade', { kind: 'control', states: ['hover', 'pressed'], group: '播放栏与演出' }], // 演出降级记录按键（带计数条目）
  ['playback.unlock', { kind: 'control', states: ['hover', 'pressed'], group: '播放栏与演出' }], // 浏览器音频手势解锁胶囊
  ['playback.transition', { kind: 'element', states: [], group: '播放栏与演出' }], // 转场黑屏遮罩与遮幅指示条
  ['degrade.frame', { kind: 'container', states: [], group: '降级记录看板' }], // 降级记录模态主框体
  ['degrade.button.close', { kind: 'control', states: ['hover', 'pressed'], group: '降级记录看板' }], // 确认/关闭降级看板按键
  ['translate.frame', { kind: 'container', states: [], group: '离线翻译看板' }], // 离线翻译看板主容器框体
  ['translate.drop', { kind: 'control', states: ['hover'], group: '离线翻译看板' }], // 文件拖放解析区域
  ['translate.pill', { kind: 'element', states: [], group: '离线翻译看板' }], // 翻译作业工序状态指示胶囊
  ['translate.step', { kind: 'list', states: [], group: '离线翻译看板' }], // 作业流水线阶段明细节点
  ['translate.product', { kind: 'list', states: [], group: '离线翻译看板' }], // 翻译生成的数据包/资源包产物卡片
  ['translate.button.start', { kind: 'control', states: ['hover', 'pressed', 'disabled'], group: '离线翻译看板' }], // 启动作业操作按键
  ['translate.button.abort', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 中止作业操作按键
  ['translate.button.retry', { kind: 'control', states: ['hover', 'pressed'], group: '离线翻译看板' }], // 重试作业操作按键
]
