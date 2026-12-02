// 网页发布构建的两个源（设计文稿附录 D Q83）：没给或不合格即拒绝构建；据此生成 CSP。
import { describe, expect, it } from 'vitest'
import { parseWebOrigins, shellCsp, trustCsp } from '../../build/web-origins'

describe('网页发布构建的源', () => {
  it('只接受两个不同的 https 纯源', () => {
    expect(parseWebOrigins('https://play.example.test', 'https://trust.example.test/')).toEqual({ shell: 'https://play.example.test', trust: 'https://trust.example.test' })
    expect(() => parseWebOrigins(undefined, 'https://trust.example.test')).toThrow('外壳源')
    expect(() => parseWebOrigins('https://play.example.test', '')).toThrow('信任页源')
    expect(() => parseWebOrigins('http://play.example.test', 'https://trust.example.test')).toThrow('https')
    expect(() => parseWebOrigins('https://play.example.test/app', 'https://trust.example.test')).toThrow('只能是源')
    expect(() => parseWebOrigins('https://same.example.test', 'https://same.example.test')).toThrow('不同')
    expect(() => parseWebOrigins('不是网址', 'https://trust.example.test')).toThrow('不是合法的网址')
    for (const devOrigin of [
      'https://localhost',
      'https://localhost:5173',
      'https://trust.localhost',
      'https://127.0.0.1',
      'https://127.0.1.5:8443',
      'https://[::1]',
      'https://[::1]:5174',
      'https://0.0.0.0',
      'https://[::]',
      'https://[::ffff:127.0.0.1]',
    ]) {
      expect(() => parseWebOrigins(devOrigin, 'https://trust.example.test'), devOrigin).toThrow('本地回环或开发主机')
      expect(() => parseWebOrigins('https://play.example.test', devOrigin), devOrigin).toThrow('本地回环或开发主机')
    }
  })
  it('CSP 不放行 unsafe-eval，不含 localhost；外壳只嵌信任页源，信任页只许外壳源嵌入', () => {
    const origins = { shell: 'https://play.example.test', trust: 'https://trust.example.test' }
    for (const csp of [shellCsp(origins), trustCsp(origins)]) {
      expect(csp).not.toContain('unsafe-eval')
      expect(csp).not.toContain('localhost')
    }
    expect(shellCsp(origins)).toContain("connect-src 'self';")
    expect(shellCsp(origins)).toContain("frame-src 'self' https://trust.example.test")
    expect(trustCsp(origins)).toContain("connect-src 'self' https:")
    expect(trustCsp(origins)).toContain('frame-ancestors https://play.example.test')
  })
})
