// P2：宿主只适配两种 PQ 原始消息验签；完整 Registry 协议验证留在商店 P1。
import { expect, it } from 'vitest'
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js'
import { slh_dsa_sha2_192s } from '@noble/post-quantum/slh-dsa.js'
import { getPublicKeyAsync, signAsync } from '@noble/ed25519'
import { createRegistryHostContext, type RegistrySignatureAlgorithm } from '../../src/host/shared/registry-context'
import { verifySignature } from '../../src/shared/signature'

const encode = (text: string) => new TextEncoder().encode(text)
const message = encode('weftale.registry/v1/root\0{"registry":"weftale.official","schema":1}')

it('版本、环境和验证器是冻结的受信装配值', () => {
  const context = createRegistryHostContext('0.1.0', 'web')
  expect(Object.isFrozen(context)).toBe(true)
  expect(Reflect.set(context, 'frameworkVersion', '9.0.0')).toBe(false)
  expect(Reflect.set(context, 'environment', 'tauri')).toBe(false)
  expect(Reflect.set(context, 'verifyFallback', async () => true)).toBe(false)
  expect(context.frameworkVersion).toBe('0.1.0')
  expect(context.environment).toBe('web')
  expect(createRegistryHostContext('0.1.0', 'tauri').environment).toBe('tauri')
})

it('不接受非法发行版本、构建身份或后端名字冒充环境', () => {
  for (const version of ['2026.12.04-build', '', '0.1.0\n', '0.1.0-01']) {
    expect(() => createRegistryHostContext(version, 'web')).toThrow('发行版本')
  }
  expect(() => createRegistryHostContext('0.1.0', 'alternate' as 'web')).toThrow('环境')
})

for (const algorithm of ['ml-dsa-65', 'slh-dsa-sha2-192s'] as const) {
  it(algorithm + ' 真实签名通过，改变消息、域、签名及长度均拒绝', async () => {
    const signer = algorithm === 'ml-dsa-65' ? ml_dsa65 : slh_dsa_sha2_192s
    const keys = signer.keygen()
    let signature: Uint8Array
    try { signature = signer.sign(message, keys.secretKey) } finally { keys.secretKey.fill(0) }
    const verify = createRegistryHostContext('0.1.0', 'web').verifyFallback
    expect(await verify({ algorithm, publicKey: keys.publicKey, signature, message })).toBe(true)
    const tampered = message.slice(); tampered[tampered.length - 2]! ^= 1
    expect(await verify({ algorithm, publicKey: keys.publicKey, signature, message: tampered })).toBe(false)
    const wrongDomain = message.slice(); wrongDomain[0]! ^= 1
    expect(await verify({ algorithm, publicKey: keys.publicKey, signature, message: wrongDomain })).toBe(false)
    const wrongSignature = signature.slice(); wrongSignature[0]! ^= 1
    expect(await verify({ algorithm, publicKey: keys.publicKey, signature: wrongSignature, message })).toBe(false)
    expect(await verify({ algorithm, publicKey: keys.publicKey.subarray(1), signature, message })).toBe(false)
    expect(await verify({ algorithm, publicKey: keys.publicKey, signature: signature.subarray(1), message })).toBe(false)
  }, 30000)
}

it('即使历史 Ed25519 签名有效，也不能作为 Registry 算法回退', async () => {
  const secret = crypto.getRandomValues(new Uint8Array(32))
  const publicKey = await getPublicKeyAsync(secret)
  let signature: Uint8Array
  try { signature = await signAsync(message, secret) } finally { secret.fill(0) }
  expect(await verifySignature('ed25519', publicKey, signature, message)).toBe(true)
  const verify = createRegistryHostContext('0.1.0', 'web').verifyFallback
  expect(await verify({ algorithm: 'ed25519' as RegistrySignatureAlgorithm, publicKey, signature, message })).toBe(false)
})

it.skipIf(typeof SharedArrayBuffer === 'undefined')('拒绝跨线程可变的签名消息缓冲区', async () => {
  const keys = ml_dsa65.keygen()
  let signature: Uint8Array
  try { signature = ml_dsa65.sign(message, keys.secretKey) } finally { keys.secretKey.fill(0) }
  const shared = new Uint8Array(new SharedArrayBuffer(message.length)); shared.set(message)
  expect(await createRegistryHostContext('0.1.0', 'web').verifyFallback({ algorithm: 'ml-dsa-65', publicKey: keys.publicKey, signature, message: shared })).toBe(false)
})

it('字节长度与 backing 取真实内建值，不读取实例伪装属性', async () => {
  const keys = ml_dsa65.keygen()
  let signature: Uint8Array
  try { signature = ml_dsa65.sign(message, keys.secretKey) } finally { keys.secretKey.fill(0) }
  const verify = createRegistryHostContext('0.1.0', 'web').verifyFallback
  const fakeShortKey = new Uint8Array(1)
  Object.defineProperty(fakeShortKey, 'byteLength', { value: keys.publicKey.length })
  expect(await verify({ algorithm: 'ml-dsa-65', publicKey: fakeShortKey, signature, message })).toBe(false)
  for (const bytes of [keys.publicKey, signature]) {
    Object.defineProperties(bytes, {
      buffer: { get() { throw new Error('不应读取自有 buffer') } },
      byteLength: { get() { throw new Error('不应读取自有 byteLength') } },
      byteOffset: { get() { throw new Error('不应读取自有 byteOffset') } },
    })
  }
  expect(await verify({ algorithm: 'ml-dsa-65', publicKey: keys.publicKey, signature, message })).toBe(true)
})

it.skipIf(typeof SharedArrayBuffer === 'undefined')('共享 backing 伪装 buffer 属性仍被拒绝', async () => {
  const keys = ml_dsa65.keygen()
  let signature: Uint8Array
  try { signature = ml_dsa65.sign(message, keys.secretKey) } finally { keys.secretKey.fill(0) }
  const shared = new Uint8Array(new SharedArrayBuffer(message.length)); shared.set(message)
  Object.defineProperties(shared, {
    buffer: { value: new ArrayBuffer(message.length) },
    byteLength: { value: message.length },
  })
  expect(await createRegistryHostContext('0.1.0', 'web').verifyFallback({ algorithm: 'ml-dsa-65', publicKey: keys.publicKey, signature, message: shared })).toBe(false)
})

it('品牌核对不执行 ArrayBuffer 的 constructor 或 species 钩子', async () => {
  const keys = ml_dsa65.keygen()
  let signature: Uint8Array
  try { signature = ml_dsa65.sign(message, keys.secretKey) } finally { keys.secretKey.fill(0) }
  let calls = 0
  for (const bytes of [keys.publicKey, signature]) {
    Object.defineProperty(bytes.buffer, 'constructor', {
      get() { calls++; throw new Error('不应调用 constructor 或其 species') },
    })
  }
  expect(await createRegistryHostContext('0.1.0', 'web').verifyFallback({ algorithm: 'ml-dsa-65', publicKey: keys.publicKey, signature, message })).toBe(true)
  expect(calls).toBe(0)
})
