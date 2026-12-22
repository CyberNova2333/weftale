// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 轻量零依赖 JSON Schema 2020-12 子集校验器，供构建期与节点侧契约对照使用（不引入外部运行时依赖）。

export interface JsonSchemaNode {
  $schema?: string
  $id?: string
  $defs?: Record<string, JsonSchemaNode>
  $ref?: string
  type?: string | string[]
  const?: unknown
  enum?: unknown[]
  minimum?: number
  exclusiveMinimum?: number
  maximum?: number
  exclusiveMaximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  format?: string
  items?: JsonSchemaNode
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  properties?: Record<string, JsonSchemaNode>
  propertyNames?: JsonSchemaNode
  additionalProperties?: boolean | JsonSchemaNode
  required?: string[]
  minProperties?: number
  maxProperties?: number
  allOf?: JsonSchemaNode[]
  anyOf?: JsonSchemaNode[]
  oneOf?: JsonSchemaNode[]
  not?: JsonSchemaNode
  if?: JsonSchemaNode
  then?: JsonSchemaNode
  else?: JsonSchemaNode
}

export interface SchemaValidationResult {
  ok: boolean
  errors: string[]
}

const MAX_DEPTH = 64

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, idx) => deepEqual(item, b[idx]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    if (keysA.length !== keysB.length) return false
    return keysA.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
  }
  return false
}

function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'null': return value === null
    case 'boolean': return typeof value === 'boolean'
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'integer': return typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value)
    case 'array': return Array.isArray(value)
    case 'object': return isPlainObject(value)
    default: return true
  }
}

function isValidRfc3339DateTime(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(value)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return false
  if (hour > 23 || minute > 59 || second > 60) return false
  if (m[8] !== undefined && m[9] !== undefined) {
    if (Number(m[8]) > 23 || Number(m[9]) > 59) return false
  }
  return true
}

function checkFormat(value: string, format: string): boolean {
  if (format === 'uri') {
    try {
      const parsed = new URL(value)
      return parsed.protocol.length > 1
    } catch {
      return false
    }
  }
  if (format === 'date-time') return isValidRfc3339DateTime(value)
  return true
}

function compileRegex(pattern: string): RegExp {
  try {
    return new RegExp(pattern, 'u')
  } catch {
    return new RegExp(pattern)
  }
}

function resolveRef(root: JsonSchemaNode, ref: string): JsonSchemaNode | undefined {
  if (ref === '#') return root
  if (ref.startsWith('#/$defs/')) {
    const key = ref.slice('#/$defs/'.length)
    return root.$defs && Object.hasOwn(root.$defs, key) ? root.$defs[key] : undefined
  }
  return undefined
}

function validateNode(
  schema: JsonSchemaNode,
  value: unknown,
  root: JsonSchemaNode,
  path: string,
  errors: string[],
  depth: number,
): void {
  if (depth > MAX_DEPTH) {
    errors.push(`${path}: Schema 嵌套深度超出上限 (${MAX_DEPTH})`)
    return
  }

  if (schema.$ref !== undefined) {
    const resolved = resolveRef(root, schema.$ref)
    if (!resolved) {
      errors.push(`${path}: 无法解析 Schema 引用 ${schema.$ref}`)
      return
    }
    validateNode(resolved, value, root, path, errors, depth + 1)
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some((t) => matchesType(value, t))) {
      errors.push(`${path}: 类型应为 ${types.join(' | ')}`)
      return
    }
  }

  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    errors.push(`${path}: 值必须严格等于 ${JSON.stringify(schema.const)}`)
  }

  if (schema.enum !== undefined && !schema.enum.some((candidate) => deepEqual(value, candidate))) {
    errors.push(`${path}: 值不在允许枚举集合内`)
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: 数值小于 minimum (${schema.minimum})`)
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errors.push(`${path}: 数值未严格大于 ${schema.exclusiveMinimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: 数值大于 maximum (${schema.maximum})`)
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) errors.push(`${path}: 数值未严格小于 ${schema.exclusiveMaximum}`)
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: 字符串长度小于 minLength (${schema.minLength})`)
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: 字符串长度超过 maxLength (${schema.maxLength})`)
    if (schema.pattern !== undefined && !compileRegex(schema.pattern).test(value)) errors.push(`${path}: 不满足正则约束 /${schema.pattern}/`)
    if (schema.format !== undefined && !checkFormat(value, schema.format)) errors.push(`${path}: 不符合格式 ${schema.format}`)
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: 数组元素数量少于 minItems (${schema.minItems})`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: 数组元素数量超过 maxItems (${schema.maxItems})`)
    if (schema.uniqueItems) {
      for (let i = 0; i < value.length; i++) {
        for (let j = i + 1; j < value.length; j++) {
          if (deepEqual(value[i], value[j])) {
            errors.push(`${path}: uniqueItems 约束违反（索引 ${i} 与 ${j} 重复）`)
            break
          }
        }
      }
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        validateNode(schema.items, value[i], root, `${path}[${i}]`, errors, depth + 1)
      }
    }
  }

  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) errors.push(`${path}: 属性数量少于 minProperties (${schema.minProperties})`)
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) errors.push(`${path}: 属性数量超过 maxProperties (${schema.maxProperties})`)
    for (const req of schema.required ?? []) {
      if (!Object.hasOwn(value, req)) errors.push(`${path}: 缺少必填字段 ${req}`)
    }
    if (schema.propertyNames) {
      for (const k of keys) validateNode(schema.propertyNames, k, root, `${path}.{key:${k}}`, errors, depth + 1)
    }
    const declaredProps = schema.properties ?? {}
    for (const [k, propSchema] of Object.entries(declaredProps)) {
      if (Object.hasOwn(value, k)) {
        validateNode(propSchema, value[k], root, `${path}.${k}`, errors, depth + 1)
      }
    }
    if (schema.additionalProperties !== undefined) {
      for (const k of keys) {
        if (Object.hasOwn(declaredProps, k)) continue
        if (schema.additionalProperties === false) {
          errors.push(`${path}: 不允许存在未声明字段 ${k}`)
        } else if (typeof schema.additionalProperties === 'object') {
          validateNode(schema.additionalProperties, value[k], root, `${path}.${k}`, errors, depth + 1)
        }
      }
    }
  }

  if (schema.allOf) {
    for (const branch of schema.allOf) validateNode(branch, value, root, path, errors, depth + 1)
  }
  if (schema.anyOf) {
    const matched = schema.anyOf.some((branch) => {
      const sub: string[] = []
      validateNode(branch, value, root, path, sub, depth + 1)
      return sub.length === 0
    })
    if (!matched) errors.push(`${path}: 未满足 anyOf 任一分支`)
  }
  if (schema.oneOf) {
    let matches = 0
    for (const branch of schema.oneOf) {
      const sub: string[] = []
      validateNode(branch, value, root, path, sub, depth + 1)
      if (sub.length === 0) matches++
    }
    if (matches !== 1) errors.push(`${path}: 应恰好匹配 oneOf 中的 1 个分支（实际匹配 ${matches} 个）`)
  }
  if (schema.not) {
    const sub: string[] = []
    validateNode(schema.not, value, root, path, sub, depth + 1)
    if (sub.length === 0) errors.push(`${path}: 违反 not 取反约束`)
  }
  if (schema.if) {
    const ifErrs: string[] = []
    validateNode(schema.if, value, root, path, ifErrs, depth + 1)
    if (ifErrs.length === 0) {
      if (schema.then) validateNode(schema.then, value, root, path, errors, depth + 1)
    } else if (schema.else) {
      validateNode(schema.else, value, root, path, errors, depth + 1)
    }
  }
}

/** 根据 JSON Schema 2020-12 对象校验输入数据。 */
export function validateJsonSchema(schema: JsonSchemaNode, value: unknown): SchemaValidationResult {
  const errors: string[] = []
  validateNode(schema, value, schema, '$', errors, 0)
  return { ok: errors.length === 0, errors }
}
