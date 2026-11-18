// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// progress:stats 的已读集合（设计文稿附录 D Q55 F2、Q56、Q65，doc-v1.55.0）：
// 键为 <剧本图 ID>#<节点 ID>#<指令位置>，跨存档全局记录；集合存进 Save 存储后端的另一项，清除存档不清它。
// isRead 是同步查询：启动时整份载入内存，此后只在内存里查；markRead 先记内存，再合批写盘。

/** 已读集合的存取：每个键一条记录，只增不删（IndexedDB 实现见 storage.ts）。 */
export interface ReadMarkStore {
  load(): Promise<string[]>
  add(keys: readonly string[]): Promise<void>
}

/** <剧本图 ID>#<节点 ID>#<非负整数>；剧本图 ID 形如 <ns>:<名>，节点 ID 不含 # 与空白（TBD 11）。 */
const KEY = /^[^#\s]+#[^#\s]+#(0|[1-9]\d*)$/

export function isReadKey(key: unknown): key is string {
  return typeof key === 'string' && KEY.test(key)
}

export class ProgressStats {
  readonly #read = new Set<string>()
  readonly #pending = new Set<string>()
  #flushing: Promise<void> | undefined
  readonly ready: Promise<void>

  constructor(private readonly store: ReadMarkStore, private readonly warn: (message: string) => void = () => {}) {
    this.ready = store.load().then(
      (keys) => { for (const k of keys) if (isReadKey(k)) this.#read.add(k) },
      (error) => warn(`已读记录载入失败，本次从空集合开始：${String((error as Error)?.message ?? error)}`),
    )
  }

  isRead(key: string): boolean {
    if (!isReadKey(key)) throw new Error(`已读记录的键不合法：${String(key)}`)
    return this.#read.has(key)
  }

  markRead(key: string): void {
    if (!isReadKey(key)) throw new Error(`已读记录的键不合法：${String(key)}`)
    if (this.#read.has(key)) return
    this.#read.add(key)
    this.#pending.add(key)
    this.#flushing ??= Promise.resolve().then(() => this.#flush())
  }

  /** 等待已记下的键写盘（测试与退出前用）。 */
  async settle(): Promise<void> {
    await this.ready
    while (this.#flushing) await this.#flushing
  }

  async #flush(): Promise<void> {
    await this.ready
    const keys = [...this.#pending]
    this.#pending.clear()
    try {
      if (keys.length > 0) await this.store.add(keys)
    } catch (error) {
      this.warn(`已读记录写盘失败（内存里仍记着）：${String((error as Error)?.message ?? error)}`)
    } finally {
      this.#flushing = this.#pending.size > 0 ? Promise.resolve().then(() => this.#flush()) : undefined
    }
  }
}
