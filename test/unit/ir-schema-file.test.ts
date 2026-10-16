// 发布的 schema/ir-1.schema.json 必须与 IR_V1_SCHEMA 逐字一致（TBD 11 A13「同源」）。
// 改了 schema 后用 UPDATE_IR_SCHEMA=1 运行本测试重新生成文件。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { IR_V1_SCHEMA } from '../../src/shared/ir'

const FILE = resolve(import.meta.dirname, '../../schema/ir-1.schema.json')

it('schema/ir-1.schema.json 与代码中的 schema 一致', () => {
  const text = `${JSON.stringify(IR_V1_SCHEMA, null, 2)}\n`
  if (process.env.UPDATE_IR_SCHEMA === '1') {
    mkdirSync(resolve(FILE, '..'), { recursive: true })
    writeFileSync(FILE, text)
  }
  expect(existsSync(FILE)).toBe(true)
  expect(readFileSync(FILE, 'utf8')).toBe(text)
})
