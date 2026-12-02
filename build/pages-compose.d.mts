export function composePages(options: {
  current: string
  previous?: string[]
  docsStage: string
  output: string
}): {
  versions: Record<string, unknown>
  retained: {main: string[]; trust: string[]}
  docs: {sequence: number; commit: string; sha256: string}
  bytes: {main: number; trust: number}
}
