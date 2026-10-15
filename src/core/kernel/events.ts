// Kernel 的通知型插槽（设计文稿 §18 Kernel、§3：ctx.emit 广播，返回值不参与本体流程）。
import type { RejectCode } from '../../shared/codes'
import type { UnitInfo } from './loader'

declare module 'cordis' {
  interface Events {
    'kernel:on-unit-loaded'(info: UnitInfo): void
    'kernel:on-unit-rejected'(info: { id: string; code: RejectCode }): void
  }
}

export {}
