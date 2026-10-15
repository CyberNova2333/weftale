// 基础纯函数：两端（node 与系统 Edge）各跑一遍，确认 WebCrypto 行为一致。
import { describe, expect, it } from 'vitest'
import { bytesEqual, fromBase64, fromHex, toBase64, toBytes, toHex, utf8Decode } from '../../src/shared/bytes'
import { isTaggedHash, sha256 } from '../../src/shared/hash'
import { canonicalize } from '../../src/shared/jcs'
import { publicKeyFingerprint, verifyEd25519 } from '../../src/shared/ed25519'
import { contractCompatible, parseContract, parseIrRange } from '../../src/shared/contract'

describe('bytes', () => {
  it('hex 与 base64 往返', () => {
    const b = new Uint8Array([0, 1, 127, 128, 255])
    expect(toHex(b)).toBe('00017f80ff')
    expect(bytesEqual(fromHex('00017f80ff'), b)).toBe(true)
    expect(bytesEqual(fromBase64(toBase64(b)), b)).toBe(true)
  })
  it('拒绝非法输入', () => {
    expect(() => fromHex('0g')).toThrow()
    expect(() => fromBase64('abc')).toThrow()
    expect(() => utf8Decode(new Uint8Array([0xff]))).toThrow()
  })
})

describe('sha256', () => {
  it('空串与已知向量', async () => {
    expect(await sha256('')).toBe('sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(await sha256('abc')).toBe('sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(isTaggedHash(await sha256(toBytes('x')))).toBe(true)
    expect(isTaggedHash('sha256:ABC')).toBe(false)
  })
})

describe('JCS（RFC 8785）', () => {
  it('键按 UTF-16 码元排序（RFC 8785 §3.2.3 示例）', () => {
    const input = { '€': 'Euro Sign', '\r': 'Carriage Return', 'דּ': 'Hebrew Letter Dalet With Dagesh', '1': 'One', '😀': 'Emoji: Grinning Face', '\u0080': 'Control', 'ö': 'Latin Small Letter O With Diaeresis' }
    const keys = Object.keys(JSON.parse(canonicalize(input)))
    // JSON.parse 会把整数键提前，故改为直接比对输出串的键序
    const order = [...canonicalize(input).matchAll(/"((?:[^"\\]|\\.)*)":/g)].map((m) => JSON.parse(`"${m[1]}"`))
    expect(order).toEqual(['\r', '1', '\u0080', 'ö', '€', '😀', 'דּ'])
    expect(keys.length).toBe(7)
  })
  it('数值与嵌套', () => {
    expect(canonicalize({ b: [1e30, 4.5, -0, 0.000001], a: { z: null, y: true } })).toBe('{"a":{"y":true,"z":null},"b":[1e+30,4.5,0,0.000001]}')
  })
  it('拒绝无法规范化的值', () => {
    expect(() => canonicalize({ a: undefined })).toThrow()
    expect(() => canonicalize(NaN)).toThrow()
    expect(() => canonicalize(new Date(0))).toThrow()
  })
})

describe('Ed25519', () => {
  // RFC 8032 §7.1 TEST 1：空消息
  const pub = fromHex('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')
  const sig = fromHex('e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b')
  it('RFC 8032 向量验签通过', async () => {
    expect(await verifyEd25519(pub, sig, new Uint8Array())).toBe(true)
  })
  it('消息或签名被改动即失败', async () => {
    expect(await verifyEd25519(pub, sig, 'x')).toBe(false)
    const bad = sig.slice(); bad[0] = bad[0]! ^ 1
    expect(await verifyEd25519(pub, bad, new Uint8Array())).toBe(false)
  })
  it('长度不对视为失败而非抛错', async () => {
    expect(await verifyEd25519(pub.slice(1), sig, new Uint8Array())).toBe(false)
    expect(await verifyEd25519(pub, sig.slice(1), new Uint8Array())).toBe(false)
  })
  it('指纹是公钥原始字节的 SHA-256', async () => {
    expect(await publicKeyFingerprint(pub)).toBe(await sha256(pub))
  })
  it('严格模式拒绝小阶公钥的伪造签名', async () => {
    const identity = new Uint8Array(32); identity[0] = 1
    const forged = new Uint8Array(64); forged[0] = 1
    expect(await verifyEd25519(identity, forged, '任意消息')).toBe(false)
  })
})

describe('契约兼容窗口（§14.7 V1／V2）', () => {
  it('解析', () => {
    expect(parseContract('scriptplay@1')).toEqual({ id: 'scriptplay', major: 1 })
    expect(parseContract('scriptplay@0')).toBeUndefined()
    expect(parseContract('Script@1')).toBeUndefined()
    expect(parseIrRange('^1')).toBe(1)
    expect(parseIrRange('1')).toBeUndefined()
  })
  it('接受 [current-1, current]', () => {
    expect(contractCompatible('stage@1', ['stage@1'])).toBe(true)
    expect(contractCompatible('stage@1', ['stage@2'])).toBe(true)
    expect(contractCompatible('stage@1', ['stage@3'])).toBe(false)
    expect(contractCompatible('stage@2', ['stage@1'])).toBe(false)
    expect(contractCompatible('audio@1', ['stage@1'])).toBe(false)
  })
})
