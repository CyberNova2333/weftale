export interface PagesScope {
  version: string
  scope: string
  entry: string
  files: number
}
export function stagePages(options: { runtime: string; editor: string; output: string; docsUrl?: string; shopUrl?: string }): {
  buildId: string
  origins: { shell: string; trust: string }
  runtime: PagesScope
  editor: PagesScope
  trust: PagesScope
}
export function stageTrust(options: { runtime: string; output: string }): {
  buildId: string
  origins: { shell: string; trust: string }
  trust: PagesScope
}
