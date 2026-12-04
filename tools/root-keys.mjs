// 根密钥与官方签名清单工具（设计文稿 §16.3 SG1–SG4、TBD 18）。由开发者在自己的机器上运行；
// 私钥只写到开发者指定的仓库外路径，本工具不打印、不上传私钥；仓库里只放公钥与已签名清单。
//
//   node tools/root-keys.mjs init --private <仓库外路径> --days <清单有效天数>
//     生成根密钥对，写 keys/root.pub，并签发第 1 版空清单 keys/signing-list.json。
//   node tools/root-keys.mjs sign --private <私钥路径> --days <清单有效天数>
//                                 [--add-publisher <名字>=<公钥 Base64>]... [--revoke <sha256:指纹>=<原因>]...
//     在现有清单基础上序号加一并重新签名（可登记发布者、撤销密钥）。
//
// 设置环境变量 ADV_ROOT_KEY_PASSPHRASE 时，私钥以该口令加密保存（AES-256-CBC），sign 时同样从该变量读取。
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync, renameSync, unlinkSync, chmodSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { acceptsPublicKeySize, dailyAlgorithm, isSignatureAlgorithm, signatureProfiles } from '../src/shared/signature-profile.ts'
import { decodeRootPublicKey, verifySigningList } from '../src/shared/signing-list.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** RFC 8785 规范化，与 src/shared/jcs.ts 逐字节一致（测试交叉核验）。 */
export function canonicalize(value) {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean': return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('JCS 不接受非有限数值')
      return Object.is(value, -0) ? '0' : String(value)
    case 'string': return JSON.stringify(value)
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
      const keys = Object.keys(value).sort((a, b) => {
        const n = Math.min(a.length, b.length)
        for (let i = 0; i < n; i++) { const d = a.charCodeAt(i) - b.charCodeAt(i); if (d !== 0) return d }
        return a.length - b.length
      })
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`
    }
    default: throw new TypeError(`JCS 不接受 ${typeof value}`)
  }
}

function signingAlgorithm(key) {
  const alg = key.asymmetricKeyType
  if (!isSignatureAlgorithm(alg) || alg === 'ed25519') {
    throw new Error('新签名需要 ML-DSA-65 或 SLH-DSA-SHA2-192s 密钥。已有 Ed25519 根请使用 prepare-rotation 准备轮换。')
  }
  return alg
}

/** 从原生公钥对象读取原始公钥。 */
export function rawPublicKey(keyObject) {
  const pub = keyObject.type === 'public' ? keyObject : createPublicKey(keyObject)
  if (!isSignatureAlgorithm(pub.asymmetricKeyType)) throw new Error('不支持的公钥算法')
  const jwk = pub.export({ format: 'jwk' })
  const raw = Buffer.from(jwk.pub ?? jwk.x, 'base64url')
  if (raw.length !== signatureProfiles[pub.asymmetricKeyType].publicKey) throw new Error('公钥长度与算法不符')
  return raw
}

export const toBase64 = (bytes) => Buffer.from(bytes).toString('base64')
export const fingerprint = (raw) => `sha256:${createHash('sha256').update(raw).digest('hex')}`

/** 下一版清单正文：序号加一，时间取 UTC 秒；登记与撤销不得重复。 */
export function nextList(previous, { now, days, addPublishers = [], revoke = [] }) {
  if (!Number.isSafeInteger(days) || days <= 0 || !Number.isSafeInteger(Math.floor(now / 1000) + days * 86400)) throw new Error('--days 须为正整数')
  if (previous && !Number.isSafeInteger(previous.seq + 1)) throw new Error('清单序号已达上限')
  const issuedAt = Math.floor(now / 1000)
  const publishers = [...(previous?.publishers ?? [])]
  for (const { name, publicKey } of addPublishers) {
    const raw = Buffer.from(publicKey, 'base64')
    if (!acceptsPublicKeySize(raw.length) || raw.length === 32 || raw.toString('base64') !== publicKey) throw new Error(`发布者 ${name} 需要标准 Base64 编码的后量子公钥`)
    const fp = fingerprint(raw)
    if (publishers.some((p) => p.name === name || p.fingerprint === fp)) throw new Error(`发布者 ${name} 或其公钥已在清单内`)
    publishers.push({ name, publicKey, fingerprint: fp })
  }
  const revoked = [...(previous?.revoked ?? [])]
  for (const { fingerprint: fp, reason } of revoke) {
    if (!/^sha256:[0-9a-f]{64}$/.test(fp)) throw new Error(`撤销的指纹格式不正确：${fp}`)
    if (revoked.some((r) => r.fingerprint === fp)) throw new Error(`该指纹已撤销：${fp}`)
    revoked.push({ fingerprint: fp, revokedAt: issuedAt, reason })
  }
  return { format: 1, seq: (previous?.seq ?? 0) + 1, issuedAt, expiresAt: issuedAt + days * 86400, publishers, revoked }
}

export function signList(list, privateKey) {
  const alg = signingAlgorithm(privateKey)
  const signature = sign(null, Buffer.from(canonicalize(list), 'utf8'), privateKey)
  return { list, alg, signature: toBase64(signature) }
}

/** 续签前核验旧清单确由同一根密钥签发，避免给被改动过的本地文件重新背书。 */
export function verifyList(signed, keyObject) {
  if (!isSignatureAlgorithm(signed?.alg) || signed.alg !== keyObject.asymmetricKeyType || typeof signed.signature !== 'string') return false
  const pub = keyObject.type === 'public' ? keyObject : createPublicKey(keyObject)
  return verify(null, Buffer.from(canonicalize(signed.list), 'utf8'), pub, Buffer.from(signed.signature, 'base64'))
}

/** 私钥不得落在仓库内（含子目录）。 */
export function assertOutsideRepo(path, repo = REPO) {
  function physical(path) {
    if (existsSync(path)) return realpathSync(path)
    const parent = dirname(path)
    return join(physical(parent), relative(parent, path))
  }
  const rel = relative(physical(resolve(repo)), physical(resolve(path)))
  if (rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))) throw new Error('私钥路径不得位于仓库内')
}

function parseArgs(argv) {
  const options = { add: [], revoke: [] }
  const names = new Set(['--private', '--alg', '--days', '--out', '--manifest', '--add-publisher', '--revoke'])
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i], value = argv[i + 1]
    if (!names.has(flag) || !value || value.startsWith('--')) throw new Error(`参数不完整或未知：${flag}`)
    if (flag === '--add-publisher' || flag === '--revoke') {
      const at = value.indexOf('=')
      if (at <= 0 || at === value.length - 1) throw new Error(`${flag} 须使用 名称=值 格式`)
      if (flag === '--add-publisher') options.add.push({ name: value.slice(0, at), publicKey: value.slice(at + 1) })
      else options.revoke.push({ fingerprint: value.slice(0, at), reason: value.slice(at + 1) })
    } else options[flag.slice(2)] = value
  }
  if (!options.private) throw new Error('缺少 --private <仓库外私钥路径>')
  return options
}

function newPair(alg = dailyAlgorithm) {
  if (!isSignatureAlgorithm(alg) || alg === 'ed25519') throw new Error('可生成 ml-dsa-65 或 slh-dsa-sha2-192s 密钥')
  try { return generateKeyPairSync(alg) }
  catch (error) { throw new Error(`本机 Node/OpenSSL 无法生成 ${alg}。请使用支持该算法的版本；本工具已在 Node 26.14 上验证。`, { cause: error }) }
}

function savePrivate(file, privateKey, passphrase) {
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem', ...(passphrase ? { cipher: 'aes-256-cbc', passphrase } : {}) })
  mkdirSync(dirname(resolve(file)), { recursive: true })
  writeFileSync(file, pem, { flag: 'wx', mode: 0o600 })
}

async function main([command, ...rest]) {
  if (!['init', 'sign', 'prepare-rotation', 'publisher-keygen', 'sign-pack'].includes(command)) {
    throw new Error('用法：node tools/root-keys.mjs init|sign|prepare-rotation|publisher-keygen|sign-pack --private <仓库外路径>')
  }
  const args = parseArgs(rest)
  const keysDir = join(REPO, 'keys')
  const pubFile = join(keysDir, 'root.pub')
  const listFile = join(keysDir, 'signing-list.json')
  const passphrase = process.env.ADV_ROOT_KEY_PASSPHRASE
  assertOutsideRepo(args.private)
  if (args.alg && ['sign', 'sign-pack'].includes(command)) throw new Error('签名算法由所用私钥确定，请移除 --alg')
  const loadPrivate = () => createPrivateKey({ key: readFileSync(args.private), ...(passphrase ? { passphrase } : {}) })
  if (command === 'publisher-keygen') {
    const { privateKey, publicKey } = newPair(args.alg)
    savePrivate(args.private, privateKey, passphrase)
    console.log(toBase64(rawPublicKey(publicKey)))
    return
  }
  if (command === 'sign-pack') {
    if (!args.manifest || !args.out) throw new Error('请提供 --manifest <待签清单> 和 --out <新签名文件>')
    const key = loadPrivate()
    const alg = signingAlgorithm(key)
    const data = Buffer.from(canonicalize(JSON.parse(readFileSync(args.manifest, 'utf8'))))
    const proof = { alg, publicKey: toBase64(rawPublicKey(key)), signature: toBase64(sign(null, data, key)) }
    writeFileSync(args.out, JSON.stringify(proof) + '\n', { flag: 'wx' })
    return
  }

  const options = { now: Date.now(), days: Number(args.days), addPublishers: args.add, revoke: args.revoke }
  if (command === 'sign') {
    const privateKey = loadPrivate()
    signingAlgorithm(privateKey)
    if (readFileSync(pubFile, 'utf8').trim() !== toBase64(rawPublicKey(privateKey))) throw new Error('私钥与 keys/root.pub 不匹配')
    const lock = listFile + '.lock'
    writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
    try {
      const old = JSON.parse(readFileSync(listFile, 'utf8'))
      if (!verifyList(old, privateKey)) throw new Error('现有清单的根签名核验失败')
      const signed = signList(nextList(old.list, options), privateKey)
      writeFileSync(lock, JSON.stringify(signed, null, 2) + '\n')
      chmodSync(lock, statSync(listFile).mode & 0o777)
      renameSync(lock, listFile)
    } catch (error) { unlinkSync(lock); throw error }
    console.log('新签名清单已写入 keys/signing-list.json')
    return
  }

  let previous, oldRoot, outputDir = keysDir
  if (command === 'prepare-rotation') {
    if (!args.out) throw new Error('请用 --out 指定一个新的轮换暂存目录')
    outputDir = resolve(args.out)
    assertOutsideRepo(args.private, outputDir)
    if (existsSync(outputDir)) throw new Error('轮换暂存目录已经存在，请指定新路径')
    oldRoot = readFileSync(pubFile, 'utf8').trim()
    const verified = await verifySigningList(JSON.parse(readFileSync(listFile, 'utf8')), decodeRootPublicKey(oldRoot))
    previous = verified.list
  } else if (existsSync(pubFile) || existsSync(listFile)) throw new Error('已有根公钥或清单，请使用 prepare-rotation')
  const list = nextList(previous, options)
  const { privateKey, publicKey } = newPair(args.alg)
  const raw = rawPublicKey(publicKey)
  const signed = signList(list, privateKey)
  if (oldRoot) mkdirSync(outputDir, { mode: 0o700 })
  else mkdirSync(outputDir, { recursive: true })
  const lock = join(outputDir, '.root-init.lock')
  writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
  const created = []
  try {
    const outputs = [
      ['root.pub', toBase64(raw) + '\n'],
      ['signing-list.json', JSON.stringify(signed, null, 2) + '\n'],
    ]
    if (oldRoot) outputs.push(['previous-root.pub', oldRoot + '\n'])
    if (outputs.some(([name]) => existsSync(join(outputDir, name)))) throw new Error('目标目录已有密钥材料，拒绝覆盖')
    savePrivate(args.private, privateKey, passphrase)
    created.push(args.private)
    for (const [name, data] of outputs) {
      const file = join(outputDir, name)
      writeFileSync(file, data, { flag: 'wx' })
      created.push(file)
    }
  } catch (error) {
    for (const file of created) unlinkSync(file)
    throw error
  } finally {
    unlinkSync(lock)
  }
  console.log(`已在 ${outputDir} 准备第 ${list.seq} 版清单，根公钥指纹 ${fingerprint(raw)}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.slice(2)) }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
}
