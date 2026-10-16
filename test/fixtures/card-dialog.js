export const inject = ['dialog:renderer@1', 'platform:host', 'text:view']

export function apply(ctx) {
  let cancelCurrent
  ctx.effect(() => () => cancelCurrent?.())
  ctx.get('dialog:renderer@1').register('card', {
    say(line, signal) {
      cancelCurrent?.()
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException('剧本已停止', 'AbortError'))
        const surface = ctx.get('platform:host').surface()
        if (!surface?.ownerDocument) return reject(new Error('卡片渲染器缺少播放区'))
        const document = surface.ownerDocument
        const region = document.createElement('article')
        region.className = 'fixture-card-dialog'
        region.setAttribute('aria-label', '卡片式对话')
        region.style.cssText = 'display:grid;gap:16px;padding:24px;border:2px solid #315b75;border-radius:16px;background:#fff;color:#182d3b;max-width:600px;margin:24px auto'
        const body = document.createElement('div')
        body.className = 'fixture-card-text'
        body.setAttribute('aria-live', 'polite')
        const next = document.createElement('button')
        next.type = 'button'
        next.textContent = '继续阅读'
        next.disabled = true
        region.append(body, next)
        let settled = false
        const finish = (error) => {
          if (settled) return
          settled = true
          next.removeEventListener('click', advance)
          signal?.removeEventListener('abort', cancel)
          region.remove()
          if (cancelCurrent === cancel) cancelCurrent = undefined
          if (error !== undefined) reject(error)
          else resolve()
        }
        const cancel = () => finish(new DOMException('剧本已停止', 'AbortError'))
        const advance = () => {
          if (!next.disabled && !document.hidden && !surface.closest('[inert], [hidden]')) finish()
        }
        cancelCurrent = cancel
        next.addEventListener('click', advance)
        signal?.addEventListener('abort', cancel, { once: true })
        surface.append(region)
        ctx.get('text:view').render(line.text, body).then(() => {
          if (settled) return
          next.disabled = false
          if (!surface.closest('[inert]')) next.focus()
        }, finish)
      })
    },
  })
}
