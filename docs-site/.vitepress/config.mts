import { defineConfig } from 'vitepress'
import { posix } from 'node:path'

const repoGuidePages: Record<string, string> = {
  'change-log.md': 'change-log',
  'code-map.md': 'code-map',
  'glossary.md': 'glossary',
  'modules/host-and-trust.md': 'modules/host-and-trust',
  'modules/loader-and-guard.md': 'modules/loader-and-guard',
  'modules/rpm-and-boot.md': 'modules/rpm-and-boot',
  'README.md': '',
  'references/quality-review.md': 'references/quality-review',
  'references/source-evidence.md': 'references/source-evidence',
  'walkthroughs/one-real-run.md': 'walkthroughs/one-real-run',
}

const zhSidebar = [
  {
    text: '起步与部署',
    collapsed: false,
    items: [
      { text: '快速开始', link: '/guide/' },
      { text: '环境与依赖', link: '/guide/requirements' },
      { text: '安装、运行与构建', link: '/guide/install' },
      { text: '首次运行', link: '/guide/first-run' },
      { text: '网页与 Tauri 双端矩阵', link: '/architecture/platform' },
      { text: '常见问题', link: '/guide/faq' },
      { text: '故障排查', link: '/guide/troubleshooting' },
    ],
  },
  {
    text: '契约与边界',
    collapsed: false,
    items: [
      { text: '概念地图与能力边界', link: '/concepts/' },
      { text: '信任边界与签名', link: '/concepts/trust' },
      { text: '四档扩展模型', link: '/concepts/four-tiers' },
      { text: 'policy 与写边', link: '/concepts/policy-and-writes' },
      { text: '插槽与实现位', link: '/concepts/slots' },
      { text: 'API 与组件参考', link: '/api-reference/' },
      { text: '翻译层', link: '/concepts/translation' },
      { text: '剧本 IR', link: '/concepts/ir' },
      { text: '分发包与包结构', link: '/concepts/packaging' },
      {
        text: '大插件契约（16）',
        collapsed: true,
        items: [
          { text: '大插件总表', link: '/plugins/' },
          { text: 'Kernel（内核）', link: '/plugins/kernel' },
          { text: 'Platform（平台）', link: '/plugins/platform' },
          { text: 'Asset（资源）', link: '/plugins/asset' },
          { text: 'ScriptPlay（剧本播放）', link: '/plugins/scriptplay' },
          { text: 'Stage（舞台）', link: '/plugins/stage' },
          { text: 'Audio（音频）', link: '/plugins/audio' },
          { text: 'Text（文本）', link: '/plugins/text' },
          { text: 'Save（存档）', link: '/plugins/save' },
          { text: 'Translate（翻译层）', link: '/plugins/translate' },
          { text: 'Battle（战斗）', link: '/plugins/battle' },
          { text: 'Explore（探索）', link: '/plugins/explore' },
          { text: 'Growth（养成）', link: '/plugins/growth' },
          { text: 'Collection（图鉴与商店）', link: '/plugins/collection' },
          { text: 'Extra（附加内容）', link: '/plugins/extra' },
          { text: 'Online（在线与运营）', link: '/plugins/online' },
          { text: 'Author（创作）', link: '/plugins/author' },
        ],
      },
      {
        text: '参考与 Schema',
        collapsed: true,
        items: [
          { text: '参考总览', link: '/reference/' },
          { text: '剧本 IR v1 Schema', link: '/reference/ir-schema' },
          { text: '装载与运行原因码', link: '/reference/error-codes' },
          { text: '包清单与目录', link: '/reference/manifest' },
          { text: '术语速查', link: '/reference/glossary' },
        ],
      },
    ],
  },
  {
    text: '架构与内核原理',
    collapsed: false,
    items: [
      { text: '架构总览与同 Realm 边界', link: '/architecture/' },
      { text: '隔离运行与沙箱边界', link: '/architecture/isolation' },
      { text: '装载管线与 guard', link: '/architecture/loader-guard' },
      { text: '根插件名单（RPM）', link: '/architecture/rpm' },
      { text: '大插件与小插件', link: '/architecture/large-plugins' },
      { text: '资源管线', link: '/architecture/asset' },
      { text: '孤儿标记与清理', link: '/architecture/orphans' },
      { text: '接口命名规范', link: '/architecture/naming' },
      {
        text: '工程源码导读（repo-docs）',
        collapsed: false,
        items: [
          { text: '源码导读总览', link: '/repo-guide/' },
          { text: '单次真实启动走查', link: '/repo-guide/walkthroughs/one-real-run' },
          { text: 'RPM 与 60 秒启动期限', link: '/repo-guide/modules/rpm-and-boot' },
          { text: '七步装载与三态 guard', link: '/repo-guide/modules/loader-and-guard' },
          { text: '双端宿主与信任源隔离', link: '/repo-guide/modules/host-and-trust' },
          { text: '全仓代码地图', link: '/repo-guide/code-map' },
          { text: '工程术语表', link: '/repo-guide/glossary' },
          { text: '源码证据台账', link: '/repo-guide/references/source-evidence' },
          { text: '质量自检记录', link: '/repo-guide/references/quality-review' },
          { text: '工程指南同步记录', link: '/repo-guide/change-log' },
        ],
      },
    ],
  },
  {
    text: '版本与迁移',
    collapsed: false,
    items: [
      { text: '更新记录', link: '/project/changelog' },
      { text: '架构决策摘要（ADR）', link: '/reference/decisions' },
      { text: '当前状态与测试', link: '/phases/status' },
      {
        text: 'Phase 0–6 阶段路线',
        collapsed: true,
        items: [
          { text: '阶段总览', link: '/phases/' },
          { text: 'Phase 0 内核与契约', link: '/phases/phase-0' },
          { text: 'Phase 1 翻译层与剧本播放', link: '/phases/phase-1' },
          { text: 'Phase 2 演出与音频', link: '/phases/phase-2' },
          { text: 'Phase 3 玩法与内容', link: '/phases/phase-3' },
          { text: 'Phase 4–6 平台、在线与创作', link: '/phases/phase-4-6' },
        ],
      },
      { text: '参与贡献', link: '/project/contributing' },
      { text: '反馈渠道', link: '/project/feedback' },
      { text: '许可协议', link: '/project/license' },
      { text: '关于本站', link: '/project/about' },
    ],
  },
]

const enSidebar = [
  {
    text: 'Getting Started',
    collapsed: false,
    items: [
      { text: 'Quick Start', link: '/en/guide/' },
      { text: 'Requirements & Environment', link: '/en/guide/requirements' },
      { text: 'Install, Run & Build', link: '/en/guide/install' },
      { text: 'First Run', link: '/en/guide/first-run' },
      { text: 'Web & Tauri Platforms', link: '/en/architecture/platform' },
      { text: 'FAQ', link: '/en/guide/faq' },
      { text: 'Troubleshooting', link: '/en/guide/troubleshooting' },
    ],
  },
  {
    text: 'Contracts & Boundaries',
    collapsed: false,
    items: [
      { text: 'Concept Map & Capability Boundaries', link: '/en/concepts/' },
      { text: 'Trust Boundaries & Signatures', link: '/en/concepts/trust' },
      { text: 'Four-Tier Extension Model', link: '/en/concepts/four-tiers' },
      { text: 'Policy & Write Edges', link: '/en/concepts/policy-and-writes' },
      { text: 'Slots & Implementation Positions', link: '/en/concepts/slots' },
      { text: 'API & Component Reference', link: '/en/api-reference/' },
      { text: 'Translation Layer', link: '/en/concepts/translation' },
      { text: 'Script IR', link: '/en/concepts/ir' },
      { text: 'Distribution & Packaging', link: '/en/concepts/packaging' },
      {
        text: 'Large Plugins (16)',
        collapsed: true,
        items: [
          { text: 'Plugins Summary', link: '/en/plugins/' },
          { text: 'Kernel', link: '/en/plugins/kernel' },
          { text: 'Platform', link: '/en/plugins/platform' },
          { text: 'Asset', link: '/en/plugins/asset' },
          { text: 'ScriptPlay', link: '/en/plugins/scriptplay' },
          { text: 'Stage', link: '/en/plugins/stage' },
          { text: 'Audio', link: '/en/plugins/audio' },
          { text: 'Text', link: '/en/plugins/text' },
          { text: 'Save', link: '/en/plugins/save' },
          { text: 'Translate', link: '/en/plugins/translate' },
          { text: 'Battle', link: '/en/plugins/battle' },
          { text: 'Explore', link: '/en/plugins/explore' },
          { text: 'Growth', link: '/en/plugins/growth' },
          { text: 'Collection', link: '/en/plugins/collection' },
          { text: 'Extra', link: '/en/plugins/extra' },
          { text: 'Online', link: '/en/plugins/online' },
          { text: 'Author', link: '/en/plugins/author' },
        ],
      },
      {
        text: 'Reference & Schemas',
        collapsed: true,
        items: [
          { text: 'Reference Overview', link: '/en/reference/' },
          { text: 'Script IR v1 Schema', link: '/en/reference/ir-schema' },
          { text: 'Error Reason Codes', link: '/en/reference/error-codes' },
          { text: 'Package Manifest', link: '/en/reference/manifest' },
          { text: 'Glossary', link: '/en/reference/glossary' },
        ],
      },
    ],
  },
  {
    text: 'Architecture & Internals',
    collapsed: false,
    items: [
      { text: 'Architecture & Realm Boundaries', link: '/en/architecture/' },
      { text: 'Isolated Execution & Sandbox', link: '/en/architecture/isolation' },
      { text: 'Loading Pipeline & Guard', link: '/en/architecture/loader-guard' },
      { text: 'Root Plugin Manifest (RPM)', link: '/en/architecture/rpm' },
      { text: 'Large & Small Plugins', link: '/en/architecture/large-plugins' },
      { text: 'Asset Pipeline', link: '/en/architecture/asset' },
      { text: 'Orphan Marking & GC', link: '/en/architecture/orphans' },
      { text: 'Interface Naming Conventions', link: '/en/architecture/naming' },
      { text: 'Engineering Source Guide (ZH)', link: '/repo-guide/' },
    ],
  },
  {
    text: 'Releases & Migration',
    collapsed: false,
    items: [
      { text: 'Changelog', link: '/en/project/changelog' },
      { text: 'Architecture Decisions (ADRs)', link: '/en/reference/decisions' },
      { text: 'Current Status & Tests', link: '/en/phases/status' },
      {
        text: 'Phase 0–6 Roadmap',
        collapsed: true,
        items: [
          { text: 'Phases Overview', link: '/en/phases/' },
          { text: 'Phase 0 Kernel & Contracts', link: '/en/phases/phase-0' },
          { text: 'Phase 1 Translation & Script Play', link: '/en/phases/phase-1' },
          { text: 'Phase 2 Staging & Audio', link: '/en/phases/phase-2' },
          { text: 'Phase 3 Gameplay & Content', link: '/en/phases/phase-3' },
          { text: 'Phase 4–6 Platform, Online & Creation', link: '/en/phases/phase-4-6' },
        ],
      },
      { text: 'Contributing', link: '/en/project/contributing' },
      { text: 'Feedback', link: '/en/project/feedback' },
      { text: 'License', link: '/en/project/license' },
      { text: 'About', link: '/en/project/about' },
    ],
  },
]

export default defineConfig({
  base: '/',
  cleanUrls: true,
  lastUpdated: true,
  srcExclude: ['README.md', 'AGENTS.md', '**/README.md', '**/AGENTS.md'],

  head: [
    [
      'meta',
      {
        name: 'keywords',
        content: 'ADV,视觉小说,游戏框架,Cordis,Tauri,插件,剧本 IR,文档,Visual Novel,Game Framework',
      },
    ],
    ['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/brand/icon-32.png' }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: '/brand/icon-256.png' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'Weftale Docs' }],
    [
      'meta',
      {
        property: 'og:description',
        content: 'Universal ADV framework running isomorphically between browser and Tauri host with Cordis plugin kernel.',
      },
    ],
    ['meta', { name: 'twitter:card', content: 'summary' }],
  ],

  vite: {
    server: {
      port: 5175,
    },
  },

  markdown: {
    config(md) {
      md.core.ruler.after('inline', 'repo-guide-links', (state) => {
        const guideSource = state.env.frontmatter?.repoGuideSource
        if (typeof guideSource !== 'string') return
        for (const token of state.tokens) {
          const children = token.children || []
          for (let i = 0; i < children.length; i++) {
            const child = children[i]
            if (child.type !== 'link_open') continue
            const href = child.attrGet('href')
            if (!href || /^(?:[a-z]+:|\/|#)/i.test(href)) continue
            const [path, fragment] = href.split('#', 2)
            const target = posix.normalize(posix.join(posix.dirname(guideSource), decodeURIComponent(path)))
            if (target.startsWith('repo-docs/')) {
              const route = repoGuidePages[target.slice('repo-docs/'.length)]
              if (route !== undefined) child.attrSet('href', '/repo-guide/' + route + (fragment ? '#' + fragment : ''))
            } else if (target.startsWith('docs-site/') && target.endsWith('.md')) {
              const siteRoute = target
                .slice('docs-site/'.length)
                .replace(/\.md$/, '')
                .replace(/(^|\/)index$/, '$1')
              child.attrSet('href', '/' + siteRoute + (fragment ? '#' + fragment : ''))
            } else {
              const close = children.slice(i + 1).find((item) => item.type === 'link_close')
              if (!close) continue
              child.type = 'text'
              child.tag = ''
              child.nesting = 0
              child.attrs = null
              child.content = ''
              close.type = 'html_inline'
              close.tag = ''
              close.nesting = 0
              close.attrs = null
              close.content = '（仓库文件：<code>' + md.utils.escapeHtml(target + (fragment ? '#' + fragment : '')) + '</code>）'
            }
          }
        }
      })
    },
  },

  locales: {
    root: {
      label: '简体中文',
      lang: 'zh-CN',
      title: 'Weftale',
      description: '以 Cordis 为插件内核、在浏览器与 Tauri 宿主间同构运行的通用 ADV 框架文档',
      themeConfig: {
        nav: [
          { text: '首页', link: '/' },
          { text: '起步与部署', link: '/guide/' },
          { text: '契约与边界', link: '/concepts/' },
          { text: 'API 与组件', link: '/api-reference/' },
          { text: '架构与变更', link: '/architecture/' },
        ],
        sidebar: {
          '/guide/': zhSidebar,
          '/concepts/': zhSidebar,
          '/plugins/': zhSidebar,
          '/reference/': zhSidebar,
          '/architecture/': zhSidebar,
          '/repo-guide/': zhSidebar,
          '/phases/': zhSidebar,
          '/project/': zhSidebar,
        },
        outline: { level: [2, 3], label: '本页目录' },
        docFooter: { prev: '上一页', next: '下一页' },
        lastUpdatedText: '最后更新',
        returnToTopLabel: '回到顶部',
        sidebarMenuLabel: '菜单',
        darkModeSwitchLabel: '主题',
        lightModeSwitchTitle: '切换到浅色模式',
        darkModeSwitchTitle: '切换到深色模式',
        footer: {
          message: '以 Cordis 为插件内核 · 浏览器与 Tauri 同构运行 · AGPLv3',
          copyright: 'Weftale · AGPLv3',
        },
      },
    },
    en: {
      label: 'English',
      lang: 'en-US',
      link: '/en/',
      title: 'Weftale',
      description: 'Universal ADV framework running isomorphically between browser and Tauri host with Cordis plugin kernel.',
      themeConfig: {
        nav: [
          { text: 'Home', link: '/en/' },
          { text: 'Guide', link: '/en/guide/' },
          { text: 'Contracts', link: '/en/concepts/' },
          { text: 'API & Specs', link: '/en/api-reference/' },
          { text: 'Architecture', link: '/en/architecture/' },
        ],
        sidebar: {
          '/en/guide/': enSidebar,
          '/en/concepts/': enSidebar,
          '/en/plugins/': enSidebar,
          '/en/reference/': enSidebar,
          '/en/architecture/': enSidebar,
          '/en/phases/': enSidebar,
          '/en/project/': enSidebar,
        },
        outline: { level: [2, 3], label: 'On this page' },
        docFooter: { prev: 'Previous page', next: 'Next page' },
        lastUpdatedText: 'Last updated',
        returnToTopLabel: 'Return to top',
        sidebarMenuLabel: 'Menu',
        darkModeSwitchLabel: 'Appearance',
        lightModeSwitchTitle: 'Switch to light theme',
        darkModeSwitchTitle: 'Switch to dark theme',
        footer: {
          message: 'Cordis-powered plugin kernel · Browser & Tauri isomorphic · AGPLv3',
          copyright: 'Weftale · AGPLv3',
        },
      },
    },
  },

  themeConfig: {
    logo: '/brand/icon.png',
    siteTitle: 'Weftale',
    socialLinks: [
      {
        icon: 'github',
        link: 'https://github.com/CyberNova2333/weftale',
        ariaLabel: 'GitHub',
      },
    ],
    search: {
      provider: 'local',
      options: {
        locales: {
          root: {
            translations: {
              button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
              modal: {
                noResultsText: '没有找到结果',
                resetButtonTitle: '清除查询',
                footer: {
                  selectText: '选择',
                  navigateText: '切换',
                  closeText: '关闭',
                },
              },
            },
          },
          en: {
            translations: {
              button: { buttonText: 'Search documentation', buttonAriaLabel: 'Search documentation' },
              modal: {
                noResultsText: 'No results found',
                resetButtonTitle: 'Reset query',
                footer: {
                  selectText: 'Select',
                  navigateText: 'Navigate',
                  closeText: 'Close',
                },
              },
            },
          },
        },
      },
    },
    externalLinkIcon: true,
  },
})
