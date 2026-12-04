---
title: 许可协议
description: 代码与原创标识的 AGPLv3 授权、第三方组件许可，以及第三方内容的入库规则。
---

# 许可协议

本站说明框架代码、品牌标识与第三方组件分别适用什么许可。这里不是法律意见；具体权利义务以各许可原文为准。

## 代码：AGPLv3

框架代码以 **GNU Affero General Public License v3.0** 授权，完整原文见仓库根目录的 `LICENSE`。

| 你可以 | 条件 |
| :--- | :--- |
| 运行、研究、修改代码 | 无需额外许可 |
| 分发原样或修改后的代码 | 保留版权与许可声明，随附 AGPLv3 原文 |
| 分发构建产物 | 同时提供对应的完整源码，使接收者能重建与修改 |
| 用于商业目的 | 允许，但分发行为仍须满足 AGPLv3 |
| 收取费用 | 允许；不得因此限制接收者依 AGPLv3 享有的权利 |

| 你不能 | 说明 |
| :--- | :--- |
| 把衍生作品改为闭源许可分发 | AGPLv3 要求整个修改作品及网络交互服务端均按同一许可授权 |
| 附加额外限制 | 不得对接收者施加 AGPLv3 之外的限制 |
| 用专利或合同阻止他人行使权利 | 与 AGPLv3 冲突的条款不能作为分发条件 |

AGPLv3 第 7 节允许附加条款及有条件的附加许可：本项目适用仓库根目录的 `LICENSE-ADDITIONAL_TERMS-zh-CN.md`（v1.6.7-r4，英文参考译文见 `LICENSE-ADDITIONAL_TERMS-en.md`，工程落地指南见 `IMPLEMENTATION-GUIDE.zh-en.md`，以简体中文完整版正文为准），约定来源真实性、修改版本标识、禁止冒充官方、独立松耦合扩展第 9.5–9.6 款有条件豁免及项目标识规则；人员署名、AI 辅助工具、上游/第三方代码及独立美术字体与标识资产综合清单见 `ASSETS_LICENSES.md`。其中附加要求与第 9.5–9.6 款附加许可豁免均分别核实相应版权持有人授权，未取得该等授权的第三方材料仍受其原有有效许可约束。若你只在内部使用、不向外分发或提供网络交互服务，AGPLv3 不要求你公开修改。

## 品牌标识与应用图标

Weftale · 织叙的原创标识与应用图标随项目以 **AGPLv3** 授权，分发时保留相应许可与声明。该许可不代替第三方组件的许可，也不额外授予商标权。

各平台图标由项目标识生成，覆盖桌面、Android 与 iOS；来源与生成方式见仓库的 `src-tauri/icons/README.md`。

## 第三方组件

以下组件随框架使用，各自适用其原有许可，不因本项目而改变：

| 组件 | 用途 | 许可 | 许可原文位置 |
| :--- | :--- | :--- | :--- |
| [Cordis](https://cordis.moe/) | 插件内核与生命周期 | MIT | [运行时第三方许可](https://github.com/CyberNova2333/weftale/blob/main/public/licenses/runtime-dependencies.txt) |
| [Tauri](https://tauri.app/) | 桌面与移动端宿主 | MIT／Apache-2.0 | 随组件分发 |
| [PixiJS](https://pixijs.com/) | Stage 的 Pixi 合成器，按需载入 | MIT | [运行时第三方许可](https://github.com/CyberNova2333/weftale/blob/main/public/licenses/runtime-dependencies.txt) |
| [@noble/ed25519](https://github.com/paulmillr/noble-ed25519) | 旧清单与历史签名验签 | MIT | `public/licenses/noble-ed25519.txt` |
| @noble/post-quantum | 新清单根与日常签名验签 | MIT | `public/licenses/noble-post-quantum.txt` |
| [miniz_oxide](https://github.com/Frommi/miniz_oxide) | `acgcore` 中的 deflate 解压 | MIT／Apache-2.0／Zlib | 随组件分发 |
| 思源黑体 SC、Source Code Pro | 信任页内置字体 | SIL Open Font License 1.1 | `src/trust/fonts/` |
| Unicode confusables 18.0.0 | 发布者名称的易混字符检查 | Unicode License | `build/unicode/` |
| Anime.js 4.5.0 | 文档站入场、滚动与环境动效 | MIT | `docs-site/.vitepress/theme/vendor/animejs/LICENSE.md` |
| IBM Plex Sans、JetBrains Mono | 文档站正文与代码字体 | SIL Open Font License 1.1 | `docs-site/.vitepress/theme/fonts/` |

分发构建产物时，第三方许可要求随附的声明与原文仍需保留；不要用本项目的 AGPLv3 覆盖它们，也不要把它们的许可条款误当作对品牌标识的授权。

## 第三方内容

仓库只放框架自己的东西，**不收录任何第三方内容**：

- 不包含特定输入源的剧本、逻辑、图像、音频、字体、视频或安装包；
- 不包含由第三方内容转换而来的数据包、资源包或翻译产物；
- 测试夹具只用项目自己编写的最小数据。

随产物内置的示例「一封晚到的信」是原创内容，用于演示分支、旗标与自动接章。你自己准备的输入源与由此产生的数据包、资源包，其权利与合规责任由你承担；分发前请确认你有权使用与转换这些内容。

发现版权内容误入仓库时，请直接告知维护者，不要继续传播或加工。反馈渠道见[反馈渠道](/project/feedback)。

## 常见问题

| 问题 | 回答 |
| :--- | :--- |
| 可以把框架用于商业项目吗？ | 可以；框架代码、原创标识与应用图标的分发须遵守 AGPLv3，第三方组件分别遵守各自许可。 |
| 修改后必须开源吗？ | 只在向外分发或通过网络提供交互访问时触发 AGPLv3 的源码提供义务；纯本地内部自用不触发。 |
| 可以只分发二进制吗？ | 不可以；须同时提供对应的完整源码。 |
| 插件或 Mod 必须用 AGPLv3 吗？ | 取决于它是否构成框架的衍生作品；独立作品与聚合分发的情形不同，请咨询法律专业人士。 |
| 本站文档适用什么许可？ | 已获权利人明确授权、纳入官方文档站的原创正文另以 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 授权。你可以复制、改编和商业使用。请注明作者和来源、链接许可并标明修改；分发改编作品时使用相同或兼容许可。代码示例、主题、第三方材料、字体及标识分别遵循各自许可。 |
| 第三方组件的许可在哪里看？ | 以「第三方组件」表中列出的位置为准；构建产物中随附的声明同样有效。 |

许可与品牌使用若有疑问，先在本页确认；仍不清楚时通过[反馈渠道](/project/feedback)提问。参与代码贡献的署名与许可要求见[参与贡献](/project/contributing)。
