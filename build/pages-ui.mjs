// SPDX-License-Identifier: AGPL-3.0-only
// 所有公开入口共用文档站的真实主题与品牌资源，生成后不依赖文档站网络或框架运行时。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const asset = path => 'data:image/png;base64,' + readFileSync(new URL(path, import.meta.url)).toString('base64')
const logo = asset('../docs-site/public/brand/icon-256.png')
const favicon = asset('../docs-site/public/brand/icon-32.png')
const theme = read('../docs-site/.vitepress/theme/style.css').replace(/@font-face\s*\{[^}]*\}/g, '')
if (/@import\b|url\s*\(/i.test(theme)) throw Error('入口主题不得新增外部样式或字体请求')
const toggleSource = read('../docs-site/.vitepress/theme/toggle.ts')
function template(name) {
  const value = toggleSource.match(new RegExp('const ' + name + ' = \x60([\\s\\S]*?)\x60'))?.[1]
  if (!value || value.includes('$' + '{')) throw Error('文档站昼夜模板必须是静态字面量')
  return value
}
const toggleCss = template('TOGGLE_CSS').replace(':host', '.adv-appearance-host')
const toggleHtml = template('TOGGLE_HTML')
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll("'", '&#39;')
function httpsHref(value, label = '文档链接') {
  if (!value) return ''
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) throw Error(label + '必须使用无凭据的 HTTPS')
  return url.href
}

// 保存显示偏好、处理导航折叠键，以及管理首页主视觉运行时/编辑器下拉入口。
function displayPreferences() {
  const root = document.documentElement
  const keys = { appearance: 'weftale-pages-appearance', effects: 'weftale-pages-effects' }
  const read = key => { try { return localStorage.getItem(key) } catch { return null } }
  const save = (key, value) => { try { localStorage.setItem(key, value) } catch { /* 禁用存储仍可切换当前页面。 */ } }
  const scheme = matchMedia('(prefers-color-scheme: dark)')
  let preference = read(keys.appearance)
  if (!['light', 'dark'].includes(preference)) preference = null
  root.classList.toggle('dark', preference ? preference === 'dark' : scheme.matches)
  root.classList.toggle('serious-mode', read(keys.effects) === 'simple')
  root.classList.add('entry-js')
  function sync() {
    const dark = root.classList.contains('dark'), simple = root.classList.contains('serious-mode')
    for (const button of document.querySelectorAll('[data-appearance]')) {
      button.setAttribute('aria-checked', String(dark))
      button.setAttribute('aria-label', dark ? '切换到浅色模式' : '切换到深色模式')
      button.title = dark ? '切换到浅色模式' : '切换到深色模式'
      button.querySelector('.scene').classList.toggle('is-night', dark)
      button.querySelector('.scene').classList.toggle('is-day', !dark)
    }
    for (const button of document.querySelectorAll('[data-effects]')) {
      button.setAttribute('aria-pressed', String(simple))
      button.setAttribute('aria-label', simple ? '切换到质感模式' : '切换到简约模式')
      button.classList.toggle('is-active', simple)
      button.querySelector('[data-effects-label]').textContent = simple ? '简约模式' : '质感模式'
    }
  }
  function bind() {
    for (const button of document.querySelectorAll('[data-appearance]')) {
      button.addEventListener('click', () => {
        preference = root.classList.contains('dark') ? 'light' : 'dark'
        root.classList.toggle('dark', preference === 'dark')
        save(keys.appearance, preference)
        sync()
      })
      button.addEventListener('pointerenter', () => button.querySelector('.scene').classList.add('is-hovered'))
      button.addEventListener('pointerleave', () => button.querySelector('.scene').classList.remove('is-hovered'))
    }
    for (const button of document.querySelectorAll('[data-effects]')) button.addEventListener('click', () => {
      const simple = root.classList.toggle('serious-mode')
      save(keys.effects, simple ? 'simple' : 'full')
      sync()
    })
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') for (const menu of document.querySelectorAll('.entry-menu[open]')) {
        menu.open = false
        menu.querySelector('summary').focus()
      }
    })
    for (const box of document.querySelectorAll('[data-entry-dropdown]')) {
      const trigger = box.querySelector('[data-entry-dropdown-trigger]')
      let timer = 0, suppressClick = false, startX = 0, startY = 0
      const cancel = () => { if (timer) { clearTimeout(timer); timer = 0 } }
      const setOpen = open => {
        box.classList.toggle('is-open', open)
        if (trigger) trigger.setAttribute('aria-expanded', String(open))
      }
      box.addEventListener('pointerenter', event => {
        if (event.pointerType !== 'touch' && trigger) trigger.setAttribute('aria-expanded', 'true')
      })
      box.addEventListener('pointerleave', event => {
        if (event.pointerType !== 'touch' && trigger) trigger.setAttribute('aria-expanded', String(box.classList.contains('is-open')))
      })
      if (trigger) {
        trigger.addEventListener('pointerdown', event => {
          if (event.pointerType !== 'touch') return
          suppressClick = false
          startX = event.clientX; startY = event.clientY
          cancel()
          timer = setTimeout(() => {
            timer = 0
            suppressClick = true
            setOpen(true)
          }, 260)
        })
        trigger.addEventListener('pointermove', event => {
          if (timer && (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10)) cancel()
        })
        trigger.addEventListener('pointerup', cancel)
        trigger.addEventListener('pointercancel', cancel)
        trigger.addEventListener('contextmenu', event => {
          if (timer || suppressClick || box.classList.contains('is-open')) event.preventDefault()
        })
        trigger.addEventListener('click', event => {
          if (!suppressClick) return
          suppressClick = false
          event.preventDefault()
        })
      }
      box.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return
        setOpen(false)
        if (trigger) trigger.focus()
      })
      document.addEventListener('pointerdown', event => {
        if (!box.contains(event.target)) setOpen(false)
      })
    }
    sync()
  }
  scheme.addEventListener('change', () => {
    if (preference) return
    root.classList.toggle('dark', scheme.matches)
    sync()
  })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true })
  else bind()
}
export const displayScript = ';(' + displayPreferences.toString() + ')()'
const bridge = String.raw`
/* 静态入口的布局基座；色彩、插画、品牌与效果直接来自文档模板。 */
*{box-sizing:border-box}html{color-scheme:light;scroll-padding-top:100px}html.dark{color-scheme:dark}
body{margin:0;min-width:280px;min-height:100vh;color:var(--adv-docs-text);font-family:var(--adv-docs-font-sans);font-size:16px;line-height:1.7}
a{color:inherit;text-decoration:none}button,summary{font:inherit;cursor:pointer}button{color:inherit}button:disabled{cursor:default}
h1,h2,h3,p{margin:0}img{display:block;max-width:100%}svg{display:block}[hidden]{display:none!important}
.entry-shell{min-height:100svh;display:flex;flex-direction:column}.adv-docs-deco{z-index:-1}.adv-docs-deco__band{z-index:5}
.entry-skip{position:fixed;z-index:100;left:20px;top:-80px;padding:10px 16px;border-radius:4px;color:var(--adv-docs-primary);background:var(--adv-docs-surface)}
.entry-skip:focus{top:12px}.entry-header{position:sticky;top:0;z-index:20}
.entry-bar{min-height:72px;padding:0 32px;display:flex;align-items:center;gap:28px}
.entry-brand{display:inline-flex;align-items:center;gap:10px;flex-shrink:0;font-size:18px;font-weight:700;letter-spacing:-.02em}
.entry-brand img{width:32px;height:32px}.entry-brand small{margin-left:5px;font-size:12px;font-weight:500;color:var(--adv-docs-muted)}
.entry-nav{display:flex;align-items:center;gap:6px;margin-left:auto}
.entry-nav a{position:relative;padding:23px 12px;font-size:14px;font-weight:550;white-space:nowrap}.entry-nav a[aria-current="page"]{color:var(--adv-docs-primary)}
.entry-controls{display:none;align-items:center;gap:14px;padding-left:22px;border-left:1px solid var(--adv-docs-line);flex-shrink:0}.entry-js .entry-controls{display:flex}
.entry-controls .cbnv-serious-toggle{margin-left:0;height:35px;color:var(--adv-docs-text-2);background:var(--adv-docs-surface);border-color:var(--adv-docs-line);white-space:nowrap}
.entry-effects-icon{width:14px;height:14px}.entry-effects-icon--simple{display:none}.serious-mode .entry-effects-icon--simple{display:block}.serious-mode .entry-effects-icon--full{display:none}
.entry-menu{display:none;margin-left:auto}.entry-menu summary{display:flex;align-items:center;justify-content:center;width:44px;height:44px;list-style:none;border:1px solid var(--adv-docs-line);border-radius:6px;background:var(--adv-docs-surface)}
.entry-menu summary::-webkit-details-marker{display:none}.entry-menu-panel{position:absolute;top:100%;left:0;right:0;padding:16px 24px 24px;border-bottom:1px solid var(--adv-docs-line);background:var(--adv-docs-canvas);box-shadow:var(--adv-docs-shadow)}
.entry-menu-panel nav{display:grid;margin-bottom:16px}.entry-menu-panel nav a{padding:11px 0;border-bottom:1px solid var(--adv-docs-line);font-size:15px}
.entry-menu-panel .entry-controls{border-left:0;padding:4px 0;justify-content:space-between}
.entry-main{width:min(1152px,calc(100% - 64px));margin:0 auto;flex:1;padding:72px 0}
.entry-hero{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(220px,1fr);gap:48px;align-items:center;margin-bottom:58px}
.entry-eyebrow{display:inline-flex;align-items:center;gap:9px;margin-bottom:16px;color:var(--adv-docs-primary);font-size:12px;font-weight:650;letter-spacing:.11em}
.entry-eyebrow::before{content:"";width:24px;height:2px;background:currentColor}
.entry-hero .name{font-size:clamp(42px,5vw,56px);font-weight:750;line-height:1.13;letter-spacing:-.045em}
.entry-hero .text{display:block;margin-top:9px;font-size:clamp(28px,3.65vw,44px);font-weight:650;letter-spacing:-.035em;line-height:1.27;text-wrap:balance}
.entry-hero .tagline{max-width:660px;margin-top:24px;font-size:20px;line-height:1.75;color:var(--adv-docs-text-2);text-wrap:pretty}
.entry-hero-art{display:grid;place-items:center;position:relative;min-height:280px}
.entry-hero-art::before{content:"";position:absolute;width:290px;height:290px;border-radius:50%;background:radial-gradient(circle,rgba(56,189,248,.15),transparent 70%);filter:blur(8px)}
.entry-hero-art img{position:relative;width:280px;height:280px;object-fit:contain;filter:drop-shadow(0 16px 24px rgba(12,92,171,.12))}
.entry-actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-top:28px}
.entry-button{display:inline-flex;align-items:center;justify-content:center;gap:9px;min-height:42px;padding:9px 18px;border:1px solid var(--adv-docs-line);border-radius:4px;color:var(--adv-docs-text);background:var(--adv-docs-elevated);font-size:14px;font-weight:600;transition:transform .2s var(--adv-docs-ease),box-shadow .2s var(--adv-docs-ease)}
.entry-button:hover{transform:translateY(-2px);box-shadow:var(--adv-docs-shadow)}
.entry-button--primary{color:#fff;border-color:transparent;background:linear-gradient(135deg,#0c5cab,#28a8e0);box-shadow:0 8px 18px -7px rgba(12,92,171,.5)}
.entry-button--text{color:var(--adv-docs-primary);background:transparent;border-color:transparent;padding-inline:6px}.entry-button svg{width:16px;height:16px;flex-shrink:0}
.entry-dropdown{position:relative;display:inline-flex;align-items:stretch}
.entry-dropdown-trigger{user-select:none;-webkit-touch-callout:none}
.entry-dropdown-caret{width:14px;height:14px;transition:transform .16s var(--adv-docs-ease)}
.entry-dropdown:hover .entry-dropdown-caret,.entry-dropdown:focus-within .entry-dropdown-caret,.entry-dropdown.is-open .entry-dropdown-caret{transform:rotate(180deg)}
.entry-dropdown-menu{position:absolute;left:0;top:calc(100% + 8px);min-width:100%;z-index:15;padding:6px;border:1px solid var(--adv-docs-line);border-radius:6px;background:var(--adv-docs-surface);box-shadow:var(--adv-docs-shadow);opacity:0;visibility:hidden;pointer-events:none;transform:translateY(-4px);transition:opacity .16s var(--adv-docs-ease),transform .16s var(--adv-docs-ease),visibility 0s linear .16s}
.entry-dropdown-menu::before{content:"";position:absolute;left:0;right:0;top:-12px;height:14px}
.entry-dropdown:hover .entry-dropdown-menu,.entry-dropdown:focus-within .entry-dropdown-menu,.entry-dropdown.is-open .entry-dropdown-menu{opacity:1;visibility:visible;pointer-events:auto;transform:translateY(0);transition:opacity .16s var(--adv-docs-ease),transform .16s var(--adv-docs-ease),visibility 0s}
.entry-dropdown-item{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:4px;font-size:14px;font-weight:600;color:var(--adv-docs-text);white-space:nowrap;transition:background-color .15s var(--adv-docs-ease),color .15s var(--adv-docs-ease)}
.entry-dropdown-item svg{width:16px;height:16px;flex-shrink:0}
.entry-dropdown-item:hover,.entry-dropdown-item:focus-visible{background:var(--adv-docs-tint-primary);color:var(--adv-docs-primary);outline:none}
.entry-section-heading{display:flex;align-items:baseline;justify-content:space-between;gap:20px;margin-bottom:20px}
.entry-section-heading h2{font-size:23px;font-weight:650;letter-spacing:-.025em}.entry-section-heading p{color:var(--adv-docs-muted);font-size:13px}
.entry-workspaces{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}
.entry-workspaces--3{grid-template-columns:repeat(3,minmax(0,1fr))}.entry-workspaces .entry-card{display:flex;flex-direction:column}.entry-workspaces .entry-card-bottom{margin-top:auto;padding-top:24px}
.entry-card{min-width:0;padding:26px 28px;border:1px solid var(--adv-docs-line);border-radius:8px;background:var(--adv-docs-surface);box-shadow:var(--adv-docs-shadow-sm),var(--adv-docs-inner-light)}
.entry-card-head{display:flex;gap:14px;align-items:center;margin-bottom:17px}
.entry-card-icon{display:grid;place-items:center;width:42px;height:42px;flex-shrink:0;border-radius:8px;background:var(--adv-docs-tint-primary);color:var(--adv-docs-primary)}
.entry-card-icon svg{width:22px;height:22px}.entry-card h3{font-size:19px;font-weight:650;letter-spacing:-.02em}
.entry-card-label{font-size:11px;font-weight:600;color:var(--adv-docs-muted);letter-spacing:.12em}.entry-card p{color:var(--adv-docs-text-2);font-size:14px;line-height:1.85}
.entry-card-bottom{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:14px;margin-top:24px}.entry-caption{color:var(--adv-docs-muted);font-size:12px}
.entry-guide{margin-top:32px;padding:24px 28px;display:grid;grid-template-columns:1fr 2.5fr;gap:32px;border-top:1px solid var(--adv-docs-line);border-bottom:1px solid var(--adv-docs-line)}
.entry-guide h2{font-size:17px;font-weight:600}.entry-guide p{color:var(--adv-docs-muted);font-size:13px}
.entry-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px;list-style:none;padding:0;margin:0}
.entry-step-number{display:block;font-size:11px;color:var(--adv-docs-primary);font-family:var(--adv-docs-font-mono);font-weight:600;letter-spacing:.1em;margin-bottom:6px}
.entry-steps h3{font-size:14px;margin-bottom:5px;font-weight:600}
.entry-footer{padding:30px 24px;text-align:center;font-size:12px;line-height:1.9}
.entry-footer a{color:var(--adv-docs-text-2)}.entry-footer a:hover{color:var(--adv-docs-primary);text-decoration:underline}
.entry-footer-links{display:flex;justify-content:center;flex-wrap:wrap;gap:18px;margin-bottom:6px}.entry-footer p{color:var(--adv-docs-muted)}
.entry-status{display:inline-flex;align-items:center;gap:8px;padding:5px 10px;border:1px solid var(--adv-docs-line);border-radius:4px;color:var(--adv-docs-text-2);background:var(--adv-docs-surface);font-size:12px;white-space:nowrap}
.entry-status-dot{width:6px;height:6px;border-radius:50%;background:var(--adv-docs-primary)}
[data-pages-state="loading"] .entry-status-dot{animation:entry-breathe 1.8s ease infinite}@keyframes entry-breathe{50%{opacity:.35}}
[data-pages-state="unavailable"] .entry-status-dot{background:#d97706;animation:none}[data-pages-state="ready"] .entry-status-dot{background:#16a34a;animation:none}
.entry-hero--compact{margin-bottom:36px}.entry-hero--compact .name{font-size:34px}.entry-hero--compact .text{font-size:clamp(28px,3.1vw,38px)}.entry-hero--compact .tagline{font-size:17px}
.entry-hero--compact .entry-hero-art{min-height:210px}.entry-hero--compact .entry-hero-art img{width:210px;height:210px}.entry-hero--compact .entry-hero-art::before{width:240px;height:240px}
.entry-progress-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}.entry-progress-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px}
.entry-progress-heading h2{font-size:16px;font-weight:600}.progress-value{color:var(--adv-docs-primary);font-family:var(--adv-docs-font-mono);font-size:13px;white-space:nowrap}
.progress-track{margin:20px 0 14px}.waiting-track,progress{display:block;width:100%;height:8px;border:0;border-radius:4px;overflow:hidden;background:var(--adv-docs-elevated)}
progress{appearance:none}progress::-webkit-progress-bar{border-radius:4px;background:var(--adv-docs-elevated)}
progress::-webkit-progress-value{border-radius:4px;background:linear-gradient(90deg,var(--adv-docs-primary),var(--adv-docs-accent-cyan))}
progress::-moz-progress-bar{border-radius:4px;background:linear-gradient(90deg,var(--adv-docs-primary),var(--adv-docs-accent-cyan))}
.progress-detail{min-height:3.5em;color:var(--adv-docs-muted);font-size:13px;overflow-wrap:anywhere}.entry-card .progress-detail p{color:var(--adv-docs-muted);font-size:13px}
[data-has-progress="true"] .waiting-track,[data-has-progress="true"] .waiting-copy{display:none}
.entry-notice{margin-top:24px;padding:18px 22px;border-left:3px solid var(--adv-docs-primary);border-radius:0 6px 6px 0;background:var(--adv-docs-tint-primary);color:var(--adv-docs-text-2);font-size:14px}
.entry-notice h2{margin-bottom:6px;font-size:15px}.entry-notice p+p{margin-top:8px}.entry-notice a{color:var(--adv-docs-primary);text-decoration:underline;text-underline-offset:3px}
.entry-error{border-color:#d97706;background:rgba(217,119,6,.08)}.entry-error [data-error-detail]{overflow-wrap:anywhere;margin:8px 0 16px}
.entry-error button{min-height:42px;padding:8px 18px;border:1px solid transparent;border-radius:4px;color:#fff;background:#0c5cab;font-size:14px;font-weight:600}
.entry-unavailable{display:inline-block;color:var(--adv-docs-muted);font-size:13px;padding:9px 0}
.entry-source-list{display:grid;gap:20px}.entry-source-header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:18px}
.entry-source-title{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-bottom:8px}.entry-source-title h2{font-size:19px;font-family:var(--adv-docs-font-mono)}
.entry-source-meta{font-size:12px;color:var(--adv-docs-muted);overflow-wrap:anywhere}.entry-source-meta code{font-size:12px;font-family:var(--adv-docs-font-mono)}
.entry-licenses{display:flex;flex-wrap:wrap;gap:8px 20px;padding-top:18px;border-top:1px solid var(--adv-docs-line);font-size:12px}
.entry-licenses a{color:var(--adv-docs-primary);text-decoration:underline;text-underline-offset:3px}
.serious-mode .entry-hero-art::before{display:none}.serious-mode .entry-hero-art img{filter:none}.serious-mode .entry-button,.serious-mode .entry-card,.serious-mode .entry-dropdown-menu{box-shadow:none}.serious-mode .entry-button:hover{transform:none}.serious-mode .entry-dropdown-menu,.serious-mode .entry-dropdown-caret{transition:none}.serious-mode .entry-dropdown-menu{transform:none}
.serious-mode .scene *{animation:none!important;transition:none!important}.serious-mode .plane,.serious-mode .bear{display:none}
@media(min-width:1500px){.entry-bar{max-width:1440px;margin:auto}}
@media(max-width:1040px){.entry-bar{padding-inline:24px;gap:18px}.entry-brand small{display:none}.entry-nav{gap:0}.entry-nav a{padding-inline:9px}.entry-controls{gap:10px;padding-left:16px}.entry-main{padding-top:56px}.entry-hero{gap:24px}.entry-hero-art img{width:240px;height:240px}.entry-workspaces--3{grid-template-columns:repeat(2,minmax(0,1fr))}.entry-guide{grid-template-columns:1fr;gap:20px}}
@media(max-width:800px){
.entry-bar{min-height:64px;padding-inline:24px}.entry-bar>.entry-nav,.entry-bar>.entry-controls{display:none}.entry-menu{display:block}
.entry-main{width:calc(100% - 48px);padding-top:32px;padding-bottom:44px}.entry-hero{grid-template-columns:1fr;gap:20px;margin-bottom:40px}.entry-hero .main{order:2}
.entry-hero-art{order:1;min-height:160px}.entry-hero-art img{width:170px;height:170px}.entry-hero-art::before{width:210px;height:210px}
.entry-hero .name{font-size:42px}.entry-hero .text{font-size:31px}.entry-hero .tagline{margin-top:18px;font-size:17px}.entry-eyebrow{margin-bottom:12px}.entry-actions{gap:10px;margin-top:24px}
.entry-section-heading{align-items:flex-start;flex-direction:column;gap:4px}.entry-workspaces,.entry-workspaces--3,.entry-progress-grid{grid-template-columns:1fr;gap:16px}.entry-card{padding:24px}
.entry-guide{margin-top:24px;padding:24px 0}.entry-steps{grid-template-columns:1fr;gap:20px}.entry-steps li{display:grid;grid-template-columns:28px 1fr;column-gap:12px}.entry-step-number{grid-row:span 2;padding-top:3px}.entry-steps p{grid-column:2}
.entry-hero--compact{grid-template-columns:minmax(0,1fr) 72px;gap:12px;margin-bottom:28px}.entry-hero--compact .main{order:0}
.entry-hero--compact .entry-hero-art{min-height:0;align-self:start;margin-top:32px}.entry-hero--compact .entry-hero-art img{width:72px;height:72px}.entry-hero--compact .entry-hero-art::before{width:90px;height:90px}
.entry-hero--compact .name{font-size:29px}.entry-hero--compact .text{font-size:26px}.entry-hero--compact .tagline{font-size:14px}.entry-hero--compact .entry-eyebrow{font-size:10px;letter-spacing:.06em}
.entry-notice{padding:16px 18px;font-size:13px}.entry-source-header{flex-direction:column;gap:16px}.entry-source-title h2{font-size:17px}
}
@media(max-width:360px){.entry-bar{padding-inline:18px}.entry-main{width:calc(100% - 36px)}.entry-card{padding:20px}.entry-hero .text{font-size:28px}.entry-hero--compact{grid-template-columns:minmax(0,1fr) 52px}.entry-hero--compact .entry-hero-art img{width:52px;height:52px}.entry-hero--compact .text{font-size:23px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`
export const pageStyle = theme + '\n' + toggleCss + '\n' + bridge
const digest = text => createHash('sha256').update(text).digest('base64')
export const styleHash = digest(pageStyle)
export const displayHash = digest(displayScript)
export function pagePolicy({ application = false, frameOrigin } = {}) {
  if (application && new URL(frameOrigin).origin !== frameOrigin) throw Error('初始化页信任来源必须为规范 origin')
  return "default-src 'none'; script-src " + (application ? "'self' " : '') + "'sha256-" + displayHash + "'; style-src 'sha256-" + styleHash + "'; img-src data:; " + (application ? "worker-src 'self'; connect-src 'self'; frame-src " + frameOrigin + '; ' : '') + "base-uri 'none'; object-src 'none'; form-action 'none'"
}
const arrow = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6"/></svg>'
const caret = '<svg class="entry-dropdown-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'
const icons = {
  runtime: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="m10 8 5 3-5 3zm-2 7h8m-4-4v4"/></svg>',
  editor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M9 15l1-4L18 3a2.1 2.1 0 0 1 3 3l-8 8-4 1Z"/><path d="m16 5 3 3"/></svg>',
  shop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 9h16l-1.2 10.2A2 2 0 0 1 16.8 21H7.2a2 2 0 0 1-2-1.8L4 9Z"/><path d="M8.5 9V6.5a3.5 3.5 0 0 1 7 0V9"/></svg>'
}
function controls() {
  return '<div class="entry-controls" aria-label="显示设置"><button class="VPSwitch adv-appearance-mounted" type="button" data-appearance role="switch" aria-checked="false" aria-label="切换到深色模式"><span class="adv-appearance-host" aria-hidden="true">' + toggleHtml + '</span></button><button class="cbnv-serious-toggle" type="button" data-effects aria-pressed="false" aria-label="切换到简约模式"><svg class="entry-effects-icon entry-effects-icon--full" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2.1 2.1M10.5 10.5l2.1 2.1M3.4 12.6l2.1-2.1M10.5 5.5l2.1-2.1"/></svg><svg class="entry-effects-icon entry-effects-icon--simple" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="2.5" y="2" width="11" height="12" rx="1.5"/><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3"/></svg><span data-effects-label>质感模式</span></button></div>'
}
function navigation(kind, docs, shop) {
  const links = [['首页', '/', 'home'], ['体验入口', '/#experience', 'experience'], ...(shop ? [['扩展商店', shop, 'shop']] : []), ...(docs ? [['使用文档', docs, 'docs']] : []), ['源码与许可', '/corresponding-source/', 'sources']]
  return links.map(([label, href, id]) => '<a class="VPNavBarMenuLink' + (id === kind ? ' active' : '') + '" href="' + esc(href) + '"' + (id === kind ? ' aria-current="page"' : '') + (id === 'docs' ? ' data-pages-docs' : '') + (id === 'shop' ? ' data-pages-shop' : '') + '>' + label + '</a>').join('')
}
function shell({ title, kind, docsUrl, shopUrl, body, policy = pagePolicy(), bootstrap = false }) {
  const docs = httpsHref(docsUrl, '文档链接'), shop = httpsHref(shopUrl, '扩展商店链接'), nav = navigation(kind, docs, shop)
  return '<!doctype html><html lang="zh-CN"' + (bootstrap ? ' data-pages-state="loading"' : '') + '><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="weftale-pages-ui" content="2"><meta http-equiv="Content-Security-Policy" content="' + esc(policy) + '"><title>' + esc(title) + ' · Weftale 织叙</title><link rel="icon" type="image/png" href="' + favicon + '"><style>' + pageStyle + '</style><script>' + displayScript + '</script></head><body><a class="entry-skip" href="#content">跳到主要内容</a><div class="adv-docs-deco" aria-hidden="true"><i class="adv-docs-deco__band"></i><i class="adv-docs-deco__orb adv-docs-deco__orb--a"></i><i class="adv-docs-deco__orb adv-docs-deco__orb--b"></i><i class="adv-docs-deco__orb adv-docs-deco__orb--c"></i></div><div class="entry-shell"><header class="entry-header VPNav"><div class="VPNavBar"><div class="entry-bar"><a class="entry-brand" href="/" aria-label="Weftale 织叙首页"><img src="' + favicon + '" width="32" height="32" alt=""><span>Weftale <small>织叙</small></span></a><nav class="entry-nav" aria-label="主导航">' + nav + '</nav>' + controls() + '<details class="entry-menu"><summary aria-label="导航与显示设置"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg></summary><div class="entry-menu-panel"><nav aria-label="手机导航">' + nav + '</nav>' + controls() + '</div></details></div></div></header><main class="entry-main" id="content"' + (bootstrap ? ' data-bootstrap-ui data-application-name="' + (kind === 'runtime' ? '运行时' : '编辑器') + '"' : '') + '>' + body + '</main><footer class="entry-footer VPFooter"><div class="entry-footer-links"><a href="/">Weftale · 织叙</a>' + (shop ? '<a data-pages-shop href="' + esc(shop) + '">扩展商店</a>' : '') + (docs ? '<a href="' + esc(docs) + '">使用文档</a>' : '') + '<a data-pages-source href="/corresponding-source/">对应源代码与许可</a><a href="https://github.com/CyberNova2333/weftale" rel="noopener noreferrer">GitHub ↗</a></div><p>以 AGPL-3.0-only 许可发布 · 字体与第三方资源遵循各自许可</p><p>Weftale · 织叙 — 通用 ADV 框架</p></footer></div>' + (bootstrap ? '<script src="bootstrap.js"></script>' : '') + '</body></html>'
}
function hero({ eyebrow, title, description, actions = '', compact = false, bootstrap = false }) {
  return '<section class="entry-hero VPHero' + (compact ? ' entry-hero--compact' : '') + '"><div class="main"><p class="entry-eyebrow">' + esc(eyebrow) + '</p><h1 class="heading"><span class="name"><span class="clip">Weftale</span></span><span class="text"' + (bootstrap ? ' data-bootstrap-heading' : '') + '>' + esc(title) + '</span></h1><p class="tagline"' + (bootstrap ? ' data-bootstrap-lead' : '') + '>' + esc(description) + '</p>' + actions + '</div><div class="entry-hero-art"><img src="' + logo + '" width="256" height="256" alt="Weftale 交织书页品牌图"></div></section>'
}
function button(label, href, primary = false) {
  return '<a class="entry-button' + (primary ? ' entry-button--primary' : '') + '" href="' + esc(href) + '">' + esc(label) + arrow + '</a>'
}
function launchDropdown(runtimeHref, editorHref) {
  return '<div class="entry-dropdown" data-entry-dropdown><a class="entry-button entry-button--primary entry-dropdown-trigger" href="' + esc(runtimeHref) + '" data-entry-dropdown-trigger aria-haspopup="true" aria-expanded="false"><span>进入运行时</span>' + caret + '</a><div class="entry-dropdown-menu" role="group" aria-label="更多启动入口"><a class="entry-dropdown-item" href="' + esc(editorHref) + '"><span>打开编辑器</span>' + arrow + '</a></div></div>'
}
function applicationPath(value, suffix) {
  if (!new RegExp('^/offline-app/[a-f0-9]{64}/' + suffix.replace('.', '\\.') + '$').test(value)) throw Error('应用入口必须为已生成的内容版本路径')
  return value
}
export function renderHomePage({ runtime, editor, docsUrl, shopUrl }) {
  const docs = httpsHref(docsUrl, '文档链接'), shop = httpsHref(shopUrl, '扩展商店链接')
  const runtimeHref = applicationPath(runtime, 'bootstrap.html'), editorHref = applicationPath(editor, 'bootstrap.html')
  const body = hero({ eyebrow: '浏览器体验', title: '织叙 · 通用 ADV 框架', description: '以 Cordis 为插件内核，同一套代码同构运行在浏览器与 Tauri 2 宿主中。现在，从浏览器开始体验。',
    actions: '<div class="entry-actions actions">' + launchDropdown(runtimeHref, editorHref) + (shop ? button('进入扩展商店', shop) : '') + (docs ? button('阅读文档', docs) : '') + button('源码与许可', '/corresponding-source/') + '</div>' }) +
    '<section id="experience" aria-labelledby="experience-title"><div class="entry-section-heading"><h2 id="experience-title">选择你的入口</h2><p>首次进入会先准备当前版本的资源</p></div><div class="entry-workspaces' + (shop ? ' entry-workspaces--3' : '') + '">' +
    workspace('runtime', '运行时', 'RUNTIME', '进入运行环境，打开原创样例，体验故事的呈现与交互。', button('进入运行时', runtimeHref, true), '适合阅读与体验') +
    workspace('editor', '编辑器', 'EDITOR', '进入编辑环境，查看创作界面与项目工作区。', button('打开编辑器', editorHref), '适合创作与探索') +
    (shop ? workspace('shop', '扩展商店', 'EXTENSION SHOP', '前往官方静态扩展商店，浏览经过签名的主题、资源与扩展清单。', button('进入扩展商店', shop), '浏览与获取扩展') : '') +
    '</div></section><section class="entry-guide" aria-labelledby="guide-title"><div><h2 id="guide-title">从第一次打开开始</h2><p>准备完成后自动进入所选应用。</p></div><ol class="entry-steps"><li><span class="entry-step-number">01</span><h3>选择入口</h3><p>运行时与编辑器分别进入各自的工作环境。</p></li><li><span class="entry-step-number">02</span><h3>完成资源准备</h3><p>页面显示实际进度。首次准备时请保持联网。</p></li><li><span class="entry-step-number">03</span><h3>下次继续使用</h3><p>已准备且缓存仍有效的版本可以从离线首页打开。</p></li></ol></section>'
  return shell({ title: '首页', kind: 'home', docsUrl: docs, shopUrl: shop, body })
}
function workspace(role, title, label, description, action, caption) {
  return '<article class="entry-card"><div class="entry-card-head"><span class="entry-card-icon">' + icons[role] + '</span><div><div class="entry-card-label">' + label + '</div><h3>' + title + '</h3></div></div><p>' + description + '</p><div class="entry-card-bottom">' + action + '<span class="entry-caption">' + caption + '</span></div></article>'
}
export function renderBootstrapPage({ role, policy, docsUrl, shopUrl }) {
  if (!['runtime', 'editor'].includes(role)) throw Error('无效的初始化页角色')
  const name = role === 'runtime' ? '运行时' : '编辑器'
  const card = (side, title) => '<section class="entry-card resource-card" data-bootstrap-slot="' + side + '" aria-labelledby="' + side + '-title"><div class="entry-progress-heading"><h2 id="' + side + '-title">' + title + '</h2><span class="progress-value" data-progress-value>等待中</span></div><div class="progress-track" data-progress-track><div class="waiting-track" aria-hidden="true"></div></div><div class="progress-detail" data-progress-detail><p class="waiting-copy">等待资源信息</p></div></section>'
  const body = hero({ eyebrow: name + ' · 资源准备', title: '正在准备' + name, description: '正在准备当前版本，完成后会自动进入。', compact: true, bootstrap: true, actions: '<div class="entry-actions"><div class="entry-status" role="status" aria-live="polite" aria-atomic="true"><span class="entry-status-dot" aria-hidden="true"></span><span data-bootstrap-status>准备中</span></div><a class="entry-button entry-button--text" href="/">返回首页 ' + arrow + '</a></div>' }) +
    '<section class="entry-progress-grid" aria-label="资源准备进度">' + card('app', '应用资源') + card('trust', '字体与安全资源') + '</section><section class="entry-notice entry-error error-panel" data-bootstrap-error role="alert" hidden><h2>请检查后重试</h2><div data-error-detail></div><div data-error-action></div></section><noscript><div class="entry-notice entry-error"><h2>需要启用 JavaScript</h2><p>启用后才能准备并打开此应用。</p></div></noscript><aside class="entry-notice"><h2>首次准备可能需要一些时间</h2><p>请保持页面打开。资源会按实际校验进度显示；遇到中断时，可按页面提示重新尝试。</p></aside>'
  return shell({ title: name + '初始化', kind: role, docsUrl, shopUrl, body, policy, bootstrap: true })
}
export function renderOfflinePage({ docsUrl, shopUrl } = {}) {
  const shop = httpsHref(shopUrl, '扩展商店链接')
  const body = hero({ eyebrow: '离线访问', title: '离线入口', description: '当前无法连接首页。这里保留了此浏览器已准备版本的入口。', compact: true,
    actions: '<div class="entry-actions"><span class="entry-status">离线入口：已准备的版本</span>' + button('重新连接首页', '/') + '</div>' }) +
    '<section aria-labelledby="offline-title"><div class="entry-section-heading"><h2 id="offline-title">继续使用此浏览器中的版本</h2><p>仅已准备且缓存仍有效的版本可以打开</p></div><div class="entry-workspaces">' +
    workspace('runtime', '运行时', 'RUNTIME', '打开此前已准备的运行环境。', '{{RUNTIME_ACTION}}', '{{RUNTIME_STATUS}}') +
    workspace('editor', '编辑器', 'EDITOR', '打开此前已准备的编辑环境。', '{{EDITOR_ACTION}}', '{{EDITOR_STATUS}}') +
    '</div></section><aside class="entry-notice"><h2>尚未准备，或者入口无法打开？</h2><p>请恢复网络后重新打开首页，进入相应应用完成准备。浏览器清理缓存后，也需要重新准备。</p><p>' + (shop ? '扩展商店、' : '') + '文档、源码下载和 GitHub 链接需要网络连接。</p></aside>'
  return { html: shell({ title: '离线入口', kind: 'offline', docsUrl, shopUrl: shop, body }), policy: pagePolicy() + "; frame-ancestors 'none'" }
}
export function renderSourcePage({ sources, activeCommit, docsUrl, shopUrl }) {
  if (!Array.isArray(sources) || !sources.length || sources.length > 100 || !/^[a-f0-9]{40}$/.test(activeCommit)) throw Error('对应源码清单无效')
  const seen = new Set()
  const licenses = [['LICENSE', '项目许可 · AGPL-3.0-only'], ['LICENSE-ADDITIONAL_TERMS-zh-CN.md', '附加条款 · 中文'], ['LICENSE-ADDITIONAL_TERMS-en.md', '附加条款 · English'], ['ASSETS_LICENSES.md', '资源许可']]
  const rows = sources.map(source => {
    const { commit, bytes, sha256 } = source
    if (!/^[a-f0-9]{40}$/.test(commit) || seen.has(commit) || !Number.isSafeInteger(bytes) || bytes <= 0 || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('对应源码条目无效')
    seen.add(commit)
    return '<article class="entry-card"><div class="entry-source-header"><div><div class="entry-source-title"><h2>' + commit.slice(0, 12) + '</h2><span class="entry-status">' + (commit === activeCommit ? '当前发布版本' : '其他公开源码') + '</span></div><div class="entry-source-meta"><p>提交 <code>' + commit + '</code></p><p>ZIP · ' + (bytes / 1048576).toFixed(2) + ' MiB · SHA-256 <code>' + sha256 + '</code></p></div></div>' + button('下载对应源码', commit + '.zip', commit === activeCommit) + '</div><div class="entry-licenses">' + licenses.map(([file, label]) => '<a href="' + commit + '/' + file + '">' + label + '</a>').join('') + '</div></article>'
  }).join('')
  if (!seen.has(activeCommit)) throw Error('对应源码清单缺少当前体验提交')
  const docs = httpsHref(docsUrl, '文档链接'), shop = httpsHref(shopUrl, '扩展商店链接')
  const body = hero({ eyebrow: '开放源代码', title: '对应源代码与许可', description: '查看已公开版本的完整对应源码，以及随版本发布的原始许可文件。', compact: true, actions: '<div class="entry-actions">' + button('返回体验首页', '/', true) + (shop ? button('进入扩展商店', shop) : '') + (docs ? button('阅读使用文档', docs) : '') + '</div>' }) +
    '<section aria-labelledby="sources-title"><div class="entry-section-heading"><h2 id="sources-title">公开源码版本</h2><p>每份归档与对应提交及校验摘要一一对应</p></div><div class="entry-source-list">' + rows + '</div></section><aside class="entry-notice"><h2>源码与资源许可</h2><p>项目以 AGPL-3.0-only 发布；字体、第三方资源和品牌使用以各版本附带的许可文件为准。</p></aside>'
  return shell({ title: '对应源代码与许可', kind: 'sources', docsUrl: docs, shopUrl: shop, body })
}
export function renderPublicSourcePage({ repository, commit, docsUrl, shopUrl }) {
  if (typeof repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || !/^[a-f0-9]{40}$/.test(commit)) {
    throw Error('公开源码仓库或提交标识无效')
  }
  const docs = httpsHref(docsUrl, '文档链接'), shop = httpsHref(shopUrl, '扩展商店链接')
  const repoUrl = 'https://github.com/' + repository
  const treeUrl = repoUrl + '/tree/' + commit
  const zipUrl = repoUrl + '/archive/' + commit + '.zip'
  const licenses = [['LICENSE', '项目许可 · AGPL-3.0-only'], ['LICENSE-ADDITIONAL_TERMS-zh-CN.md', '附加条款 · 中文'], ['LICENSE-ADDITIONAL_TERMS-en.md', '附加条款 · English'], ['ASSETS_LICENSES.md', '资源许可']]
  const card = '<article class="entry-card"><div class="entry-source-header"><div><div class="entry-source-title"><h2>' + commit.slice(0, 12) + '</h2><span class="entry-status">当前公开版本</span></div><div class="entry-source-meta"><p>仓库 <code>' + esc(repository) + '</code> · 提交 <code>' + commit + '</code></p><p>完整对应源代码托管于 GitHub 公开仓库</p></div></div><div class="entry-actions">' + button('浏览源码树 ↗', treeUrl, true) + button('下载源码 ZIP ↗', zipUrl) + '</div></div><div class="entry-licenses">' + licenses.map(([file, label]) => '<a href="' + commit + '/' + file + '">' + label + '</a>').join('') + '</div></article>'
  const body = hero({ eyebrow: '开放源代码', title: '对应源代码与许可', description: '当前预览版与公开仓库指定提交一一对应，可直接在 GitHub 浏览或下载对应版本的完整源代码与原始许可。', compact: true, actions: '<div class="entry-actions">' + button('返回体验首页', '/', true) + (shop ? button('进入扩展商店', shop) : '') + (docs ? button('阅读使用文档', docs) : '') + '</div>' }) +
    '<section aria-labelledby="sources-title"><div class="entry-section-heading"><h2 id="sources-title">公开源码提交</h2><p>原始许可文本随本次构建固定保存于当前站点</p></div><div class="entry-source-list">' + card + '</div></section><aside class="entry-notice"><h2>源码与资源许可</h2><p>项目以 AGPL-3.0-only 许可发布；字体、第三方资源和品牌使用以对应提交附带的许可文件为准。</p></aside>'
  return shell({ title: '对应源代码与许可', kind: 'sources', docsUrl: docs, shopUrl: shop, body })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || !['--sources', '--public-source'].includes(process.argv[2])) {
    throw Error('用法：pages-ui.mjs [--sources|--public-source]（JSON 标准输入）')
  }
  const input = JSON.parse(readFileSync(0, 'utf8'))
  process.stdout.write(process.argv[2] === '--public-source' ? renderPublicSourcePage(input) : renderSourcePage(input))
}
