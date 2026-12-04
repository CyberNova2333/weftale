import { expect, it } from 'vitest'
import { signingListAccess } from '../../src/trust/signing-list'
import { emptyStore } from '../../src/trust/logic'
import { decodeRootPublicKey, verifySigningList, type SignedSigningList } from '../../src/shared/signing-list'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import rootText from '../../keys/root.pub?raw'
import previousText from '../../keys/previous-root.pub?raw'
import listText from '../../keys/signing-list.json?raw'

const root = decodeRootPublicKey(rootText)
const previous = decodeRootPublicKey(previousText)
const current = JSON.parse(listText)
const old: SignedSigningList = {"list": {"format": 1, "seq": 1, "issuedAt": 1792109793, "expiresAt": 185544379210593, "publishers": [], "revoked": []}, "alg": "ed25519", "signature": "9tdT0GNERtjK20BijGy/pg6fx0JSeheBB7+wVhAl3x70w8o1RnlhX+MglP4PffS4gsnctDIaxR7khIUquSlgDQ=="}

it('正式第 2 版清单通过新根验签，原清单通过已登记的历史根验签', async () => {
  expect(await publicKeyFingerprint(previous)).toBe('sha256:78485dbdccb707772b187ed07a31eaa0e06e6576ac95c896efbd0093cf57f915')
  expect(await publicKeyFingerprint(root)).toBe('sha256:ea2bf11a08f857ade2f97f40c6466cc9f82dbaa20fb31e9fe37776b0c92e05a8')
  expect((await verifySigningList(old, previous)).list.seq).toBe(1)
  expect((await verifySigningList(current, root)).list.seq).toBe(2)
  expect(current.alg).toBe('slh-dsa-sha2-192s')
  expect(current.list.publishers).toEqual(old.list.publishers)
  expect(current.list.revoked).toEqual(old.list.revoked)
})

it('升级后能读取原缓存，拒绝旧根在线更新及篡改；旧版客户端拒收新根', async () => {
  const saved = { ...emptyStore(), signingList: old }
  const storage = { load: async () => structuredClone(saved), save: async () => { throw Error('此测试不应写入信任存储') } }
  const upgraded = signingListAccess(storage, root, current, () => current.list.issuedAt, previous)
  expect(await upgraded.signingList()).toEqual({ publishers: [], revoked: [], expired: false })
  await expect(upgraded.updateSigningList(old)).rejects.toThrow('根签名')
  expect(await upgraded.updateSigningList(current)).toBe(false)
  const altered = structuredClone(current)
  altered.list.seq += 1
  await expect(upgraded.updateSigningList(altered)).rejects.toThrow('根签名')
  const legacy = signingListAccess(storage, previous, old)
  await expect(legacy.updateSigningList(current)).rejects.toThrow('根签名')
})
