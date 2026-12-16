// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 启动期限（设计文稿附录 D Q81）：启动全程 60 秒，超时按 GUARD_INDETERMINATE 拒绝启动，撤掉信任页并逆序清理。
// 仍在进行的启动步骤在下一个检查点停下；到期之后才登记的撤销步骤登记即执行，不留半启动的根代码（漏洞审计报告 P2-15）。

export const BOOT_DEADLINE_MS = 60_000

const runUndo = async (undo: () => unknown) => {
  try {
    await undo()
  } catch (error) {
    console.error(error)
  }
}

/** 一次启动的撤销步骤与检查点。 */
export class BootRun {
  readonly #undo: Array<() => unknown> = []
  readonly #ac = new AbortController()
  #over: unknown

  /** 与本次启动期限绑定的中止信号；超时或失败撤销时同步中止。 */
  get signal(): AbortSignal {
    return this.#ac.signal
  }

  /** 登记撤销步骤；启动已结束（失败或超时）之后才登记的，登记即执行。 */
  add(undo: () => unknown): void {
    if (this.#over !== undefined) void runUndo(undo)
    else this.#undo.push(undo)
  }

  /** 检查点：启动已结束即抛出，后面的步骤不再进行。 */
  live(): void {
    if (this.#over !== undefined) throw this.#over
  }

  /** 结束启动并逆序撤销已登记的步骤；重复调用无效果。 */
  async abort(reason: unknown): Promise<void> {
    if (this.#over !== undefined) return
    this.#over = reason ?? new Error('启动已结束')
    this.#ac.abort(this.#over)
    for (const undo of this.#undo.splice(0).reverse()) await runUndo(undo)
  }
}

/** 带期限地跑一次启动：步骤失败或到期都逆序撤销后抛出；到期的原因由 timeout 给出。 */
export async function withDeadline<T>(steps: (run: BootRun) => Promise<T>, ms: number, timeout: () => unknown): Promise<T> {
  const run = new BootRun()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeout()), ms)
  })
  const work = steps(run)
  // 到期后步骤仍可能在检查点抛出：已由期限结束，不再作为未处理的拒绝
  work.catch(() => undefined)
  try {
    return await Promise.race([work, expired])
  } catch (error) {
    await run.abort(error)
    throw error
  } finally {
    clearTimeout(timer)
  }
}
