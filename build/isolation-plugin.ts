// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Plugin, PreviewServer, ViteDevServer } from 'vite'

export const ISOLATION_PATH = '/codec-sandbox.html'

export function isolationPage() {
  const script = readFileSync(new URL('../src/isolation/launcher.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const hash = createHash('sha256').update(script).digest('base64')
  const csp = `default-src 'none'; script-src 'sha256-${hash}' blob: 'wasm-unsafe-eval'; worker-src blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>隔离翻译运行器</title></head><body><script>${script}</script></body></html>`
  return { csp, html }
}

export function isolationPlugin(): Plugin {
  const serve = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use((request, response, next) => {
      if (request.url?.split('?')[0] !== ISOLATION_PATH) return next()
      const page = isolationPage()
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.setHeader('Content-Security-Policy', page.csp)
      response.setHeader('Cache-Control', 'no-store')
      response.end(page.html)
    })
  }
  return {
    name: 'adv-isolation',
    configureServer: serve,
    configurePreviewServer: serve,
    generateBundle() {
      const page = isolationPage()
      this.emitFile({ type: 'asset', fileName: ISOLATION_PATH.slice(1), source: page.html })
      this.emitFile({ type: 'asset', fileName: 'codec-sandbox.csp', source: page.csp })
    },
  }
}
