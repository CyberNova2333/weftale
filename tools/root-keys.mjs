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
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

/** Ed25519 公钥对象 → 原始 32 字节（SPKI DER 的末 32 字节）。 */
export function rawPublicKey(keyObject) {
  const pub = keyObject.type === 'public' ? keyObject : createPublicKey(keyObject)
  const der = pub.export({ type: 'spki', format: 'der' })
  return new Uint8Array(der.subarray(der.length - 32))
}

export const toBase64 = (bytes) => Buffer.from(bytes).toString('base64')
export const fingerprint = (raw) => `sha256:${createHash('sha256').update(raw).digest('hex')}`

/** 下一版清单正文：序号加一，时间取 UTC 秒；登记与撤销不得重复。 */
export function nextList(previous, { now, days, addPublishers = [], revoke = [] }) {
  if (!Number.isSafeInteger(days) || days <= 0) throw new Error('--days 须为正整数')
  const issuedAt = Math.floor(now / 1000)
  const publishers = [...(previous?.publishers ?? [])]
  for (const { name, publicKey } of addPublishers) {
    const raw = Buffer.from(publicKey, 'base64')
    if (raw.length !== 32 || raw.toString('base64') !== publicKey) throw new Error(`发布者 ${name} 的公钥不是 32 字节的标准 Base64`)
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
  const signature = edSign(null, Buffer.from(canonicalize(list), 'utf8'), privateKey)
  return { list, alg: 'ed25519', signature: toBase64(signature) }
}

/** 续签前核验旧清单确由同一根密钥签发，避免给被改动过的本地文件重新背书。 */
export function verifyList(signed, keyObject) {
  if (signed?.alg !== 'ed25519' || typeof signed.signature !== 'string') return false
  const pub = keyObject.type === 'public' ? keyObject : createPublicKey(keyObject)
  return edVerify(null, Buffer.from(canonicalize(signed.list), 'utf8'), pub, Buffer.from(signed.signature, 'base64'))
}

/** 私钥不得落在仓库内（含子目录）。 */
export function assertOutsideRepo(path, repo = REPO) {
  const rel = relative(resolve(repo), resolve(path))
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error('私钥路径不得位于仓库内')
}

function parseArgs(argv) {
  const out = { add: [], revoke: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const v = argv[i + 1]
    if (a === '--private') { out.private = v; i++ }
    else if (a === '--days') { out.days = Number(v); i++ }
    else if (a === '--add-publisher') { const at = v.indexOf('='); out.add.push({ name: v.slice(0, at), publicKey: v.slice(at + 1) }); i++ }
    else if (a === '--revoke') { const at = v.indexOf('='); out.revoke.push({ fingerprint: v.slice(0, at), reason: v.slice(at + 1) }); i++ }
    else throw new Error(`未知参数：${a}`)
  }
  if (!out.private) throw new Error('缺少 --private <私钥路径>')
  if (out.days === undefined) throw new Error('缺少 --days <清单有效天数>（不设默认值，由开发者决定）')
  return out
}

function main([command, ...rest]) {
  const args = parseArgs(rest)
  const keysDir = join(REPO, 'keys')
  const pubFile = join(keysDir, 'root.pub')
  const listFile = join(keysDir, 'signing-list.json')
  const passphrase = process.env.ADV_ROOT_KEY_PASSPHRASE
  assertOutsideRepo(args.private)
  if (command === 'init') {
    if (existsSync(pubFile) || existsSync(listFile)) throw new Error('keys/ 下已有根公钥或清单；init 只用于首次生成')
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem', ...(passphrase ? { cipher: 'aes-256-cbc', passphrase } : {}) })
    mkdirSync(dirname(resolve(args.private)), { recursive: true })
    writeFileSync(resolve(args.private), pem, { flag: 'wx', mode: 0o600 })
    const raw = rawPublicKey(publicKey)
    mkdirSync(keysDir, { recursive: true })
    writeFileSync(pubFile, `${toBase64(raw)}\n`, { flag: 'wx' })
    writeFileSync(listFile, `${JSON.stringify(signList(nextList(undefined, { now: Date.now(), days: args.days, addPublishers: args.add, revoke: args.revoke }), privateKey), null, 2)}\n`, { flag: 'wx' })
    console.log(`已生成根密钥对。私钥：${resolve(args.private)}（请离线妥善保管，不要放进任何仓库）`)
    console.log(`根公钥指纹：${fingerprint(raw)}`)
    console.log('已写入 keys/root.pub 与第 1 版 keys/signing-list.json')
    return
  }
  if (command === 'sign') {
    const privateKey = createPrivateKey({ key: readFileSync(resolve(args.private)), ...(passphrase ? { passphrase } : {}) })
    const raw = rawPublicKey(privateKey)
    if (readFileSync(pubFile, 'utf8').trim() !== toBase64(raw)) throw new Error('私钥与 keys/root.pub 不匹配')
    let previous
    if (existsSync(listFile)) {
      const old = JSON.parse(readFileSync(listFile, 'utf8'))
      if (!verifyList(old, privateKey)) throw new Error('现有 keys/signing-list.json 的根签名核验失败，拒绝在其基础上续签')
      previous = old.list
    }
    const signed = signList(nextList(previous, { now: Date.now(), days: args.days, addPublishers: args.add, revoke: args.revoke }), privateKey)
    writeFileSync(listFile, `${JSON.stringify(signed, null, 2)}\n`)
    console.log(`已签发第 ${signed.list.seq} 版 keys/signing-list.json`)
    return
  }
  throw new Error('用法：node tools/root-keys.mjs init|sign --private <路径> --days <天数> …')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
