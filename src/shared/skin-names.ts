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
  ['home.empty.title', { kind: 'element', states: [], group: '主页 (`core:home`)' }], // 空状态标题
  ['home.empty.desc', { kind: 'element', states: [], group: '主页 (`core:home`)' }], // 空状态说明
  ['home.button.import', { kind: 'control', states: ['hover', 'pressed'], group: '主页 (`core:home`)' }], // 空状态「打开离线导入面板」
  ['home.button.trust', { kind: 'control', states: ['hover', 'pressed'], group: '主页 (`core:home`)' }], // 空状态「查看扩展单元信任状态」
  ['settings.lang.opt', { kind: 'list', states: ['checked'], group: '独立设置界面' }], // 界面语言下拉里按 lang 表列出的语言项（Q88）
  ['settings.label.skin', { kind: 'element', states: [], group: '独立设置界面' }], // 界面皮肤设置项标签文字
]

export const SKIN_NAMES: ReadonlyMap<string, SkinNameEntry> = new Map<string, SkinNameEntry>([
  ...GENERATED_SKIN_NAMES.filter(([name]) => !DEMO_ONLY.has(name)),
  ...SUPPLEMENT,
])
