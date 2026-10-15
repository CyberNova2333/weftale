// 同一份验签与更新用例供 Node、浏览器和真实 Tauri WebView 执行；不写用户存储。
import { decodeRootPublicKey, verifySigningList } from '../../src/shared/signing-list'
import { verifyEd25519 } from '../../src/shared/ed25519'
import { signingListAccess } from '../../src/trust/signing-list'
import { emptyStore } from '../../src/trust/logic'
import { canonicalize } from '../../src/shared/jcs'
import type { TrustStorage } from '../../src/shared/trust-types'
import type { SigningFixture } from '../helpers/signing-fixture'

export async function runSigningProbe(fixture: SigningFixture): Promise<string[]> {
  const checks: string[] = []
  const check = (value: boolean, name: string) => {
    if (!value) throw new Error(`签名清单实测失败：${name}`)
    checks.push(name)
  }
  const root = decodeRootPublicKey(fixture.root)
  const verified = await verifySigningList(fixture.baseline, root)
  check(verified.list.seq === 1, '独立签名夹具通过根签名与发布者指纹核验')
  const tampered = structuredClone(fixture.baseline)
  tampered.list.seq++
  let refused = false
  try { await verifySigningList(tampered, root) } catch { refused = true }
  check(refused, '正文篡改被拒绝')
  const identity = new Uint8Array(32); identity[0] = 1
  const forged = new Uint8Array(64); forged[0] = 1
  check(!await verifyEd25519(identity, forged, '任意消息'), '严格验签拒绝小阶公钥伪造')
  let state = emptyStore()
  const storage: TrustStorage = {
    load: async () => structuredClone(state),
    save: async (next, expected) => {
      if (canonicalize(state) !== canonicalize(expected)) return false
      state = structuredClone(next)
      return true
    },
  }
  const access = signingListAccess(storage, root, fixture.baseline, () => 201)
  check(await access.updateSigningList(fixture.revoked), '更高序号的有效更新被接受')
  check((await access.signingList()).revoked.length === 1, '撤销立即进入后续准入视图')
  check(!await access.updateSigningList(fixture.baseline), '拒绝回滚到旧序号')
  const restarted = signingListAccess(storage, root, fixture.baseline, () => 201)
  check((await restarted.signingList()).revoked.length === 1, '重新读取持久化快照后继续保留撤销')
  check((await restarted.signingList()).expired, '过期清单继续沿用且标记过期')
  check(await restarted.updateSigningList(fixture.restored) && (await restarted.signingList()).revoked.length === 0, '更高序号的根签名清单可以恢复密钥')
  return checks
}
