// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 离线翻译作业看板（设计文稿 §10.3、附录 D Q34／Q52／Q53；agy 设计稿 phase1/04 与 05 的 ST-32～ST-36，已放行）。
// 复用下载浮层的槽位卡片；只经 Cordis 调用 Translate 的服务，不 import 根插件的运行时代码（只取类型）。
// 知情权（§8.10）：未完成的工序不显示 ✓；体积未知时不显示 0／0；预算、耗时与失败原因如实呈现。
import type { Context } from 'cordis'
import { h, replace } from '../shared/dom'
import { formatBytes, formatEta, smoothSpeed } from '../shared/format'
import { TRANSLATE_DEFAULT_BUDGET, TRANSLATE_MAX_BUDGET, type CodecBudget } from '../shared/codec-types'
import type { HostTier } from '../shared/host-types'
import type { DirectorySource, ZipSource } from '../shared/pack-source'
import type { KernelControl } from '../core/kernel/index'
import type { PackSourceRef } from '../core/kernel/loader'
import type { ArchiveSession, DetectResult, FailedPayload, JobResult, ProgressPayload, TranslateInput, TranslateJob } from '../core/translate/index'
import { renderSlot, type SlotModel, type SlotState } from './overlay'
import { readDropped, type PickedInput } from './dropped-input'
import type { PackPicker } from './index'

type Stage = 'detect' | 'decode' | 'copy' | 'emit'
type Metric = keyof CodecBudget

interface JobError extends Error {
  reason: FailedPayload['reason']
  payload?: FailedPayload
  stage?: Stage
  retryEmit?: () => Promise<JobResult>
  discard?: () => void
}

export interface TranslateBoardDeps {
  context: Context
  control: KernelControl
  tier: HostTier
  picker: PackPicker
  openModal(title: string, body: Node, actions: (close: () => void) => Node[], options: { className?: string; onClose?: () => void }): () => void
  addLog(text: string, error?: boolean): void
  startImport(label: string, ref: PackSourceRef): void
}

const MINUTE = 60 * 1000
const GIB = 1024 * 1024 * 1024
const STAGES: ReadonlyArray<{ key: Stage; name: string }> = [
  { key: 'detect', name: '识别与核验' },
  { key: 'decode', name: '剧本解析与 IR 转换（隔离 Worker）' },
  { key: 'copy', name: '资源字节搬运与 VPath 映射' },
  { key: 'emit', name: '封装清单与写出产物' },
]
const SLOT_LABEL: Partial<Record<SlotState, string>> = { running: '进行中', 'error-retry': '失败（可重试）', 'error-fatal': '失败' }
const REASON: Readonly<Record<FailedPayload['reason'], string>> = {
  budget: '超出本次预算', unavailable: '所需条件不可用', worker: '翻译器执行失败', invalid: '输入、规则或产物不合规', cancelled: '已中止',
}
const METRIC: ReadonlyArray<{ key: Metric; name: string; show(v: number): string; limit?(v: number): string }> = [
  { key: 'milliseconds', name: '墙钟执行时间', show: (v) => `${(v / 1000).toFixed(1)} 秒` },
  { key: 'inputBytes', name: '输入数据总量', show: (v) => formatBytes(v) ?? '—', limit: (v) => gib(v) },
  { key: 'outputBytes', name: '输出产物总量', show: (v) => formatBytes(v) ?? '—', limit: (v) => gib(v) },
]
/** 预算上限按 GiB 显示（与 Q34／Q52 的口径一致），实际用量仍按通用字节格式显示。 */
const gib = (v: number) => `${Number((v / GIB).toFixed(2))} GiB`
const budgetText = (b: CodecBudget) => `${Math.round(b.milliseconds / MINUTE)} 分钟 / ${gib(b.inputBytes)} / ${gib(b.outputBytes)}`

interface StageView { state: SlotState; done?: number; total?: number; speed?: number; sampled?: number; at?: number; detail?: string }

export function mountTranslateBoard(deps: TranslateBoardDeps): { open(): void } {
  const svc = <T>(name: string) => deps.context.get(name) as T
  const detect = (i: TranslateInput) => svc<(i: TranslateInput) => Promise<DetectResult[]>>('translate:detect')(i)
  const run = (j: TranslateJob) => svc<(j: TranslateJob) => Promise<JobResult>>('translate:run')(j)
  const archive = (source: ZipSource, label: string, budget: CodecBudget, signal?: AbortSignal) =>
    svc<(i: { source: ZipSource; label?: string }, o?: { budget?: CodecBudget; signal?: AbortSignal }) => Promise<ArchiveSession>>('translate:archive')({ source, label }, { budget, ...(signal ? { signal } : {}) })
  const location = deps.tier === 'web' ? '本站点私有存储（OPFS）' : '应用数据目录 packs/'

  function open() {
    let input: (PickedInput & { directory?: DirectorySource; session?: ArchiveSession }) | undefined
    let results: DetectResult[] = []
    let chosen: DetectResult | undefined
    let confirmLow = false
    let budget: CodecBudget = { ...TRANSLATE_DEFAULT_BUDGET }
    let phase: 'idle' | 'opening' | 'detected' | 'running' | 'complete' | 'failed' = 'idle'
    let stages = new Map<Stage, StageView>()
    let started = 0
    let finishedAt = 0
    let controller: AbortController | undefined
    /** 进行中的作业：发起新作业、换输入前先中止它并等它结束（复核审计报告 P2-04）。 */
    let running: Promise<unknown> | undefined
    let outcome: JobResult | undefined
    let failure: JobError | undefined
    let note = ''
    let ticker: ReturnType<typeof setInterval> | undefined
    // 换输入、发起作业、关闭看板各加一代（漏洞审计报告 P2-11）：await 回来时代次已变，结果作废、新开的会话即关
    let generation = 0
    let closed = false
    const stale = (gen: number) => gen !== generation

    const pills = h('div', { class: 'translate-pills', 'data-skin': 'translate.pills' })
    const meta = h('dl', { class: 'meta-list translate-meta', 'data-skin': 'translate.meta' })
    const body = h('section', { class: 'translate-main' })
    const foot = h('div', { class: 'translate-foot', 'data-skin': 'translate.foot' })
    // 竖屏时元数据折叠在上方（设计稿 04 §4），点「作业信息」展开
    const left = h('aside', { class: 'translate-left', 'data-skin': 'translate.left' })
    const toggle = h('button', {
      class: 'capsule translate-meta-toggle', type: 'button', 'aria-expanded': 'false', 'data-skin': 'translate.meta.toggle',
      onclick: () => toggle.setAttribute('aria-expanded', String(left.classList.toggle('open'))),
    }, '作业信息')
    left.append(toggle, meta)
    const board = h('div', { class: 'translate-layout', 'data-skin': 'translate.frame' }, pills, h('div', { class: 'translate-panes' }, left, body), foot)

    const offProgress = deps.context.on('translate:on-progress', (p: ProgressPayload) => {
      if (phase !== 'running') return
      const view = stages.get(p.stage) ?? { state: 'running' }
      const now = performance.now()
      if (view.at !== undefined && view.done !== undefined && now > view.at) {
        view.speed = smoothSpeed(view.speed, ((p.done - view.done) * 1000) / (now - view.at))
        view.sampled = (view.sampled ?? 0) + (now - view.at) / 1000
      }
      Object.assign(view, { done: p.done, total: p.stage === 'copy' ? undefined : p.total, at: now, state: p.stage === 'detect' ? 'complete' : 'running' })
      stages.set(p.stage, view)
      // 进入后一道工序即表示前面的工序已完成
      const index = STAGES.findIndex((s) => s.key === p.stage)
      for (const s of STAGES.slice(0, index)) {
        const prev = stages.get(s.key)
        if (prev && prev.state === 'running') prev.state = 'complete'
      }
      render()
    })

    const closeSession = () => {
      input?.session?.close()
      if (input) input.session = undefined
    }
    /** 中止进行中的作业并等它结束，旧作业的写出与暂留不会和新作业交错。 */
    const stopRunning = async () => {
      controller?.abort()
      await running?.catch(() => undefined)
    }
    const close = deps.openModal('离线翻译作业看板', board, () => [], {
      className: 'translate-board',
      onClose: () => {
        closed = true
        generation++
        controller?.abort()
        failure?.discard?.()
        closeSession()
        offProgress()
        clearInterval(ticker)
      },
    })

    // —— 输入 ——
    async function useInput(picked: PickedInput) {
      const gen = ++generation
      closeSession()
      const current: NonNullable<typeof input> = picked
      input = current
      phase = 'opening'
      results = []
      chosen = undefined
      note = ''
      render()
      await stopRunning()
      if (stale(gen)) return
      // 识别用的解压会话只用到识别结束：发起作业时另开一个（墙钟预算与作业一致，Q52）；
      // 识别成功、失败或过期都在 finally 里关掉，不长期持有隔离环境（复核审计报告 P2-01）
      let session: ArchiveSession | undefined
      const openCtl = picked.kind === 'zip' ? new AbortController() : undefined
      if (openCtl) controller = openCtl
      try {
        let directory: DirectorySource
        if (picked.kind === 'zip') {
          session = await archive(picked.source, picked.label, budget, openCtl?.signal)
          if (stale(gen)) return
          directory = session.source
        } else directory = current.directory = picked.source
        const found = await detect({ source: directory, label: picked.label })
        if (stale(gen)) return
        results = found
        chosen = results[0]
        confirmLow = false
        phase = 'detected'
        if (results.length === 0) note = '没有翻译规则能识别这个输入。请先装载对应的规则数据包，或换一个输入。'
      } catch (error) {
        if (stale(gen)) return
        phase = 'idle'
        note = `无法读取该输入：${error instanceof Error ? error.message : String(error)}`
      } finally {
        if (openCtl && controller === openCtl) controller = undefined
        session?.close()
      }
      render()
    }
    const pick = (form: 'directory' | 'zip') => {
      deps.picker.pick(form).then((picked) => {
        if (closed || !picked) return
        const source = picked.ref.source as DirectorySource | ZipSource
        void useInput(form === 'zip'
          ? { label: picked.label, kind: 'zip', source: source as ZipSource }
          : { label: picked.label, kind: 'directory', source: source as DirectorySource })
      }, (error: unknown) => {
        if (closed) return
        note = `无法打开选择器：${error instanceof Error ? error.message : '当前平台不支持'}`
        render()
      })
    }

    // —— 作业 ——
    async function start() {
      if (!input || !chosen) return
      const gen = ++generation
      const current = input
      phase = 'running'
      stages = new Map(STAGES.map((s) => [s.key, { state: 'wait' as SlotState }]))
      stages.set('detect', { state: 'running' })
      outcome = undefined
      failure = undefined
      note = ''
      started = performance.now()
      finishedAt = 0
      clearInterval(ticker)
      ticker = setInterval(render, 500)
      render()
      deps.addLog(`开始离线翻译：${input.label}（规则 ${chosen.rule}）`)
      const rule = chosen.rule
      // 旧作业先中止并等它结束，再发起这一次（P2-04）
      const previous = controller
      const signal = (controller = new AbortController()).signal
      previous?.abort()
      await running?.catch(() => undefined)
      if (stale(gen)) return
      const job = (async () => {
        // ZIP：作业用自己的解压会话，墙钟预算与作业一致（Q52）；作业结束即关（P2-01）
        let session: ArchiveSession | undefined
        try {
          let directory = current.directory
          if (current.kind === 'zip') {
            closeSession()
            session = await archive(current.source, current.label, budget, signal)
            if (stale(gen)) return
            current.session = session
            directory = session.source
          }
          const result = await run({ input: { source: directory!, label: current.label }, rule, budget, signal })
          if (!stale(gen)) finish(result)
        } catch (error) {
          if (!stale(gen)) fail(error as JobError)
        } finally {
          session?.close()
          if (current.session === session) current.session = undefined
        }
      })()
      running = job
      await job
      if (running === job) running = undefined
    }
    function finish(result: JobResult) {
      outcome = result
      phase = 'complete'
      finishedAt = performance.now()
      for (const s of STAGES) {
        const view = stages.get(s.key)!
        view.state = 'complete'
        if (s.key === 'copy' && view.done === undefined) view.detail = '本次没有需要原样搬运的资源'
      }
      clearInterval(ticker)
      deps.addLog(`离线翻译完成：写出 ${result.packs.length} 个产物包（未自动装载）`)
      render()
    }
    function fail(error: JobError) {
      failure = error
      phase = 'failed'
      finishedAt = performance.now()
      clearInterval(ticker)
      const stage = error.stage ?? 'detect'
      const view = stages.get(stage) ?? { state: 'wait' }
      view.state = stage === 'emit' && error.retryEmit ? 'error-retry' : 'error-fatal'
      view.detail = error.message
      stages.set(stage, view)
      for (const s of STAGES) {
        const other = stages.get(s.key)
        if (other?.state === 'running') Object.assign(other, { state: 'wait', detail: '因作业中止未完成' })
      }
      deps.addLog(`离线翻译失败：${REASON[error.reason] ?? error.reason}（${error.message}）`, error.reason !== 'cancelled')
      render()
    }
    async function retryEmit() {
      const error = failure
      if (!error?.retryEmit) return
      const gen = ++generation
      phase = 'running'
      failure = undefined
      const view = stages.get('emit')!
      view.state = 'running'
      view.detail = undefined
      render()
      const job = (async () => {
        try {
          const result = await error.retryEmit!()
          if (stale(gen)) {
            error.discard?.()
            return
          }
          finish(result)
        } catch (again) {
          if (stale(gen)) {
            ;(again as JobError | undefined)?.discard?.()
            error.discard?.()
            return
          }
          fail(again as JobError)
        }
      })()
      running = job
      await job
      if (running === job) running = undefined
    }

    // —— 渲染 ——
    const elapsed = () => (started ? (finishedAt || performance.now()) - started : 0)
    function renderMeta() {
      const item = (k: string, v: Node | string) => [h('dt', {}, k), h('dd', {}, v)]
      const sources = chosen ? deps.control.registrySources('translate:rules', chosen.rule) : []
      replace(meta,
        ...item('输入目标', input ? `${input.label}（${input.kind === 'zip' ? 'ZIP' : '目录'}）` : '尚未选择'),
        ...item('探测结果', chosen ? `${chosen.format} · 置信度 ${Math.round(chosen.confidence * 100)}%` : phase === 'opening' ? '识别中…' : '—'),
        ...item('规则来源', chosen ? h('span', {}, chosen.rule, ...sources.map((s) => h('span', { class: 'translate-source' }, `${s.name} @ ${s.version}`))) : '—'),
        ...item('产物目标', '数据包 + 资源包（写出后需逐个装载）'),
        ...item('落盘位置', location),
        ...item('已用耗时', started ? `${(elapsed() / 1000).toFixed(1)} 秒 / ${(budget.milliseconds / 1000).toFixed(0)} 秒` : '—'),
        ...item('预算监控', budgetText(budget)),
        ...item('知情权声明', '图像与音频按字节原样搬入资源包，不执行格式转换；HCA 等格式在播放时于隔离环境中解码（Q55）。翻译器在隔离环境中运行，只能读取本次选择的输入。'))
    }
    function renderPills() {
      replace(pills,
        h('span', { class: 'capsule', 'data-skin': 'translate.pill.worker' }, '处理器：隔离 Worker'),
        h('span', { class: 'capsule', 'data-skin': 'translate.pill.budget' }, `预算：${budgetText(budget)}`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'capsule', type: 'button', 'data-skin': 'translate.button.close', onclick: close }, '关闭看板'))
    }
    function renderIdle(): Node[] {
      const zone = h('div', {
        class: 'translate-drop', tabindex: '0', role: 'group', 'aria-label': '拖入目录或 ZIP 文件', 'data-skin': 'translate.drop',
        ondragover: (ev: Event) => { ev.preventDefault(); zone.classList.add('over') },
        ondragleave: () => zone.classList.remove('over'),
        ondrop: (ev: Event) => {
          ev.preventDefault()
          zone.classList.remove('over')
          const data = (ev as DragEvent).dataTransfer
          if (!data) return
          readDropped(data).then((picked) => useInput(picked), (error: unknown) => {
            note = error instanceof Error ? error.message : String(error)
            render()
          })
        },
      }, h('p', {}, '把游戏资源目录或 ZIP 文件拖到这里'), h('p', { class: 'note' }, '或使用下方按钮选择；翻译器只能读取你在这里选择的内容。'),
      h('div', { class: 'translate-actions' },
        h('button', { class: 'btn', type: 'button', 'data-skin': 'translate.button.pick-zip', onclick: () => pick('zip') }, '选择 ZIP 文件…'),
        h('button', { class: 'btn primary', type: 'button', 'data-skin': 'translate.button.pick-directory', onclick: () => pick('directory') }, '选择目录…')))
      return [zone]
    }
    function renderDetected(): Node[] {
      const low = chosen !== undefined && chosen.confidence < 1
      const cards = results.map((r) => h('button', {
        class: `translate-detect ${chosen === r ? 'selected' : ''}`, type: 'button', 'aria-pressed': chosen === r ? 'true' : 'false', 'data-skin': 'translate.detect',
        onclick: () => { chosen = r; confirmLow = false; render() },
      }, h('span', { class: 'translate-format', 'data-skin': 'translate.detect.format' }, r.format),
      h('span', {}, `置信度 ${Math.round(r.confidence * 100)}%${r.confidence < 1 ? '（部分特征未命中）' : '（全部特征命中）'}`),
      h('span', { class: 'note' }, `规则：${r.rule}`)))
      const launch = low && !confirmLow
        ? h('button', { class: 'btn', type: 'button', 'data-skin': 'translate.button.start', onclick: () => { confirmLow = true; render() } }, '发起离线翻译转换')
        : h('button', { class: 'btn primary', type: 'button', 'data-skin': 'translate.button.start', onclick: () => void start() }, low ? '仍然发起' : '发起离线翻译转换')
      const out: Node[] = [...cards]
      if (low) out.push(h('p', { class: 'translate-warning', role: 'alert', 'data-skin': 'translate.warning' }, '⚠ 置信度低于 100%：规则列出的识别文件没有全部出现在输入中，产物可能不完整。确认无误后再点「仍然发起」。'))
      out.push(h('div', { class: 'translate-actions' },
        h('button', { class: 'btn', type: 'button', 'data-skin': 'translate.button.change', onclick: () => { closeSession(); input = undefined; phase = 'idle'; render() } }, '换一个输入'),
        chosen ? launch : false))
      return out
    }
    function renderSlots(): Node {
      return h('ul', { class: 'slots' }, ...STAGES.map((s) => {
        const v = stages.get(s.key) ?? { state: 'wait' as SlotState }
        const model: SlotModel = {
          key: s.key, name: s.name, state: v.state,
          ...(v.done !== undefined ? { done: v.done } : {}), ...(v.total !== undefined ? { total: v.total } : {}),
          ...(v.speed !== undefined ? { speed: v.speed, sampledSeconds: v.sampled ?? 0 } : {}),
          ...(v.detail ? { detail: v.detail } : {}),
          ...(s.key === 'detect' ? { meta: v.state === 'complete' ? '规则与入口已核对' : '核对规则与入口' } : {}),
          ...(s.key === 'decode' ? { meta: v.done !== undefined ? `已读入 ${formatBytes(v.done)} · 输入共 ${formatBytes(v.total) ?? '—'}` : '等待读取输入' } : {}),
          ...(s.key === 'copy' ? { meta: v.done !== undefined ? `已搬运 ${formatBytes(v.done)}` : '等待搬运' } : {}),
          ...(s.key === 'emit' ? { meta: v.done !== undefined ? `已写出 ${formatBytes(v.done)} · 共 ${formatBytes(v.total) ?? '—'}` : '等待写出' } : {}),
        }
        return renderSlot(model, {
          label: SLOT_LABEL,
          extra: (slot) => slot.key === 'emit' && slot.state === 'error-retry'
            ? h('span', {}, h('button', { class: 'slot-btn danger', type: 'button', 'data-skin': 'translate.button.retry-emit', onclick: () => void retryEmit() }, '只重试写出'),
              h('button', { class: 'slot-btn', type: 'button', 'data-skin': 'translate.button.discard', onclick: () => { failure?.discard?.(); phase = 'detected'; render() } }, '放弃'))
            : undefined,
        })
      }))
    }
    function renderBudgetCard(payload: FailedPayload): Node {
      const fields = {
        milliseconds: h('input', { type: 'number', min: 30, max: 240, step: 1, value: Math.max(60, Math.round(payload.budget.milliseconds / MINUTE)), 'aria-label': '时间上限（分钟）', 'data-skin': 'translate.input.time' }),
        inputBytes: h('input', { type: 'number', min: 1, max: 8, step: 1, value: Math.max(2, Math.round(payload.budget.inputBytes / GIB)), 'aria-label': '输入上限（GiB）', 'data-skin': 'translate.input.input-bytes' }),
        outputBytes: h('input', { type: 'number', min: 1, max: 8, step: 1, value: Math.max(2, Math.round(payload.budget.outputBytes / GIB)), 'aria-label': '输出上限（GiB）', 'data-skin': 'translate.input.output-bytes' }),
      }
      const error = h('p', { class: 'translate-warning', hidden: true, role: 'alert', 'data-skin': 'translate.warning' })
      const apply = () => {
        const next: CodecBudget = {
          milliseconds: Number(fields.milliseconds.value) * MINUTE,
          inputBytes: Number(fields.inputBytes.value) * GIB,
          outputBytes: Number(fields.outputBytes.value) * GIB,
        }
        const ok = (Object.keys(next) as Metric[]).every((k) => Number.isSafeInteger(next[k]) && next[k] >= TRANSLATE_DEFAULT_BUDGET[k] && next[k] <= TRANSLATE_MAX_BUDGET[k])
        if (!ok) {
          error.hidden = false
          error.textContent = '请填写整数：时间 30～240 分钟，输入与输出各 1～8 GiB。'
          return
        }
        budget = next
        void start()
      }
      return h('div', { class: 'translate-budget', role: 'alert', 'data-skin': 'translate.budget' },
        h('h3', {}, '翻译作业已中止：超出资源预算'),
        h('p', {}, '翻译器必须在预算内运行（§10.4、Q34）。本次作业触发了预算上限，隔离环境已强制终止。'),
        h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, '监控项'), h('th', {}, '实际消耗'), h('th', {}, '本次上限'), h('th', {}, '判定'))),
          h('tbody', {}, ...METRIC.map((m) => {
            const over = payload.usage[m.key] >= payload.budget[m.key]
            return h('tr', { class: over ? 'over' : '' }, h('td', {}, m.name), h('td', {}, m.show(payload.usage[m.key])), h('td', {}, (m.limit ?? m.show)(payload.budget[m.key])), h('td', {}, over ? '超限，已终止' : '未超限'))
          }))),
        h('p', { class: 'note' }, `原因码：${payload.code ?? '—'}（事件 translate:on-failed） · 本次未提交的暂存已清理，已有产物不受影响。`),
        h('div', { class: 'translate-form' },
          h('label', {}, '时间上限（分钟，30～240）', fields.milliseconds),
          h('label', {}, '输入上限（GiB，1～8）', fields.inputBytes),
          h('label', {}, '输出上限（GiB，1～8）', fields.outputBytes)),
        error,
        h('div', { class: 'translate-actions' },
          h('button', { class: 'btn', type: 'button', 'data-skin': 'translate.button.back', onclick: () => { phase = 'detected'; render() } }, '返回'),
          h('button', { class: 'btn primary', type: 'button', 'data-skin': 'translate.button.budget', onclick: apply }, '应用新预算并重试')))
    }
    function renderOutcome(): Node[] {
      if (phase === 'complete' && outcome) {
        return [h('div', { class: 'translate-products', 'data-skin': 'translate.products' },
          h('h3', {}, `已写出 ${outcome.packs.length} 个产物包 · ${location}`),
          h('p', { class: 'note' }, '产物尚未装载：逐个点击「装载」后，照常经准入判定与信任页确认。'),
          h('ul', { class: 'pack-list' }, ...outcome.packs.map((p) => h('li', { 'data-skin': 'translate.product' },
            h('span', {}, `${p.id}（${p.kind === 'datapack' ? '数据包' : '资源包'}）`),
            h('button', {
              class: 'btn', type: 'button', 'data-skin': 'translate.product.button',
              onclick: (ev: Event) => {
                ;(ev.currentTarget as HTMLButtonElement).disabled = true
                deps.startImport(p.id, { form: 'directory', source: p.source })
              },
            }, '装载')))))]
      }
      if (phase === 'failed' && failure) {
        if (failure.reason === 'budget' && failure.payload) return [renderBudgetCard(failure.payload)]
        if (failure.stage === 'emit' && failure.retryEmit) return [h('p', { class: 'note' }, '写出失败：已解析的结果仍保留，可在「封装清单与写出产物」一栏只重试写出，已写出的包不会重写。')]
        return [h('div', { class: 'translate-actions' },
          h('p', { class: 'translate-warning', 'data-skin': 'translate.warning' }, `${REASON[failure.reason] ?? failure.reason}：${failure.message}`),
          h('button', { class: 'btn primary', type: 'button', 'data-skin': 'translate.button.retry', onclick: () => void start() }, failure.reason === 'cancelled' ? '重新发起' : '重试整次作业'))]
      }
      return []
    }
    function renderFoot() {
      const done = STAGES.filter((s) => stages.get(s.key)?.state === 'complete').length
      const running = phase === 'running'
      const current = STAGES.map((s) => stages.get(s.key)).find((v) => v?.state === 'running')
      const eta = current?.total !== undefined && current.done !== undefined && current.speed !== undefined
        ? formatEta(current.total - current.done, current.speed, current.sampled ?? 0) : undefined
      replace(foot,
        h('span', { class: 'dock-pct' }, phase === 'idle' || phase === 'opening' || phase === 'detected' ? '尚未发起' : `工序 ${done} / ${STAGES.length}`),
        h('span', { class: 'dock-muted' }, started ? `已读入 ${formatBytes(stages.get('decode')?.done ?? 0)} · 已写出 ${formatBytes(stages.get('emit')?.done ?? 0)}` : ''),
        eta ? h('span', { class: 'dock-muted' }, eta) : false,
        h('span', { class: 'spacer' }),
        running ? h('button', { class: 'btn danger', type: 'button', 'data-skin': 'translate.button.abort', onclick: () => controller?.abort() }, '中止作业') : false)
    }
    function render() {
      renderPills()
      renderMeta()
      const content: Node[] = []
      if (phase === 'idle') content.push(...renderIdle())
      else if (phase === 'opening') content.push(h('p', { class: 'note' }, '正在读取输入并识别格式…'))
      else if (phase === 'detected') content.push(...renderDetected())
      else content.push(renderSlots(), ...renderOutcome())
      if (note) content.push(h('p', { class: 'translate-warning', role: 'alert', 'data-skin': 'translate.warning' }, note))
      replace(body, ...content)
      renderFoot()
    }
    render()
  }
  return { open }
}
