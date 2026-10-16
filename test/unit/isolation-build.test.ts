import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isolationPage } from '../../build/isolation-plugin'

describe('隔离启动页构建', () => {
  it('只授权内置启动脚本的精确摘要，并禁止网络与内联求值', () => {
    const { html, csp } = isolationPage()
    const script = html.match(/<script>([\s\S]*)<\/script>/)![1]!
    const hash = createHash('sha256').update(script).digest('base64')
    expect(csp).toContain(`'sha256-${hash}'`)
    expect(html).toContain(`content="${csp}"`)
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("default-src 'none'")
    expect(csp).not.toContain("'unsafe-inline'")
    expect(csp).not.toContain("'unsafe-eval'")
    expect(script).not.toMatch(/eval\(|new Function/)
  })
})
