// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 官方清单只在独立信任页中验签、比较序号和持久化；扩展拿不到这份存储。
import type { SigningListView } from '../shared/guard-types'
import type { TrustStorage } from '../shared/trust-types'
import { signingListView, verifySigningList, type SignedSigningList } from '../shared/signing-list'
import type { TrustStoreData } from './logic'

export function signingListAccess(
  storage: TrustStorage,
  rootKey?: Uint8Array,
  embedded?: unknown,
  now = () => Date.now() / 1000,
  previousRootKey?: Uint8Array,
  options?: { readonly allowLegacyEd25519?: boolean },
) {
  // 空配置仅用于尚未提供正式根公钥的 debug 构建；不允许把任意更新自立为信任根。
  const root = rootKey?.slice()
  const priorRoot = previousRootKey?.slice()
  const verifyOpts = options?.allowLegacyEd25519 === false ? { allowLegacyEd25519: false } : undefined
  let baseline: Promise<SignedSigningList> | undefined
  async function latest(store: TrustStoreData): Promise<SignedSigningList> {
    if (!root) throw new Error('签名清单未就绪：缺少内嵌根公钥')
    const bundled = await (baseline ??= verifySigningList(embedded, root, verifyOpts))
    if (!store.signingList) return bundled
    try {
      const saved = await verifySigningList(store.signingList, root, verifyOpts)
      return saved.list.seq >= bundled.list.seq ? saved : bundled
    } catch (error) {
      if (!priorRoot) throw error
      // 旧根仅用于识别升级前持久化的快照。在线更新始终只认当前根。
      const saved = await verifySigningList(store.signingList, priorRoot, verifyOpts)
      if (saved.list.seq >= bundled.list.seq) throw new Error('轮换清单的序号须高于已保存的旧根清单')
      return bundled
    }
  }
  return {
    async signingList(): Promise<SigningListView> {
      if (!root && embedded === undefined) return { publishers: [], revoked: [], expired: false }
      return signingListView(await latest(await storage.load()), now(), verifyOpts)
    },
    async updateSigningList(input: unknown): Promise<boolean> {
      if (!root) throw new Error('签名清单未就绪：缺少内嵌根公钥')
      const candidate = await verifySigningList(input, root, verifyOpts)
      for (;;) {
        const previous = await storage.load()
        const current = await latest(previous)
        if (candidate.list.seq <= current.list.seq) return false
        // 只替换官方清单；保留同一存储里的个人信任、批准与权限同意。
        if (await storage.save({ ...previous, signingList: candidate }, previous)) return true
      }
    },
  }
}
