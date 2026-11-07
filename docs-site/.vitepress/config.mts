import { defineConfig } from 'vitepress'
import { posix } from 'node:path'

const repoGuidePages: Record<string, string> = {"change-log.md": "change-log", "code-map.md": "code-map", "README.md": "README", "references/quality-review.md": "references/quality-review", "references/source-evidence.md": "references/source-evidence", "walkthroughs/one-real-run.md": "walkthroughs/one-real-run"}

// Weftale 文档站部署于 https://weftale.cbnv.me/，使用域名根路径。
// 内容分层：指南 → 概念 → 架构 → 插件参考 → 路线图 → 参考 → 项目。
export default defineConfig({
  lang: 'zh-CN',
  title: 'Weftale',
  description: '以 Cordis 为插件内核、在浏览器与 Tauri 宿主间同构运行的通用 ADV 框架文档',
  base: '/',
  cleanUrls: true,
  lastUpdated: true,
  srcExclude: ['README.md', 'AGENTS.md'],

  head: [
    [
      'meta',
      {
        name: 'keywords',
        content: 'ADV,视觉小说,游戏框架,Cordis,Tauri,插件,剧本 IR,文档',
      },
    ],
    ['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/brand/icon-32.png' }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: '/brand/icon-256.png' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'Weftale 文档' }],
    [
      'meta',
      {
        property: 'og:description',
        content: '以 Cordis 为插件内核、在浏览器与 Tauri 宿主间同构运行的通用 ADV 框架。',
      },
    ],
    ['meta', { name: 'twitter:card', content: 'summary' }],
  ],

  // 框架开发服务器占用 5173（外壳）与 5174（信任页），文档站避开这两个端口。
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
              if (route !== undefined) child.attrSet('href', "/repo-guide/" + route + (fragment ? '#' + fragment : ''))
            } else {
              // Standalone docs do not publish repository source or local-only assets.
              // Preserve a precise locator instead of guessing a remote URL or SHA.
              const close = children.slice(i + 1).find((item) => item.type === 'link_close')
              if (!close) continue
              child.type = 'text'; child.tag = ''; child.nesting = 0; child.attrs = null; child.content = ''
              close.type = 'html_inline'; close.tag = ''; close.nesting = 0; close.attrs = null
              close.content = '（仓库文件：<code>' + md.utils.escapeHtml(target + (fragment ? '#' + fragment : '')) + '</code>）'
            }
          }
        }
      })
    },
  },

  themeConfig: {
    logo: '/brand/icon.png',
    siteTitle: 'Weftale',

    nav: [
      { text: '首页', link: '/' },
      {
        text: '指南',
        items: [
          { text: '快速开始', link: '/guide/' },
          { text: '源码阅读路径', link: '/repo-guide/README' },
          { text: '环境与依赖', link: '/guide/requirements' },
          { text: '安装、运行与构建', link: '/guide/install' },
          { text: '首次运行', link: '/guide/first-run' },
          { text: '常见问题', link: '/guide/faq' },
          { text: '故障排查', link: '/guide/troubleshooting' },
        ],
      },
      {
        text: '概念',
        items: [
          { text: '概念地图', link: '/concepts/' },
          { text: '四档扩展模型', link: '/concepts/four-tiers' },
          { text: 'policy 与写边', link: '/concepts/policy-and-writes' },
          { text: '插槽与实现位', link: '/concepts/slots' },
          { text: '信任与签名', link: '/concepts/trust' },
          { text: '翻译层', link: '/concepts/translation' },
          { text: '剧本 IR', link: '/concepts/ir' },
          { text: '分发包与包结构', link: '/concepts/packaging' },
        ],
      },
      {
        text: '架构',
        items: [
          { text: '架构总览', link: '/architecture/' },
          { text: '大插件与小插件', link: '/architecture/large-plugins' },
          { text: '根插件名单（RPM）', link: '/architecture/rpm' },
          { text: '装载管线与 guard', link: '/architecture/loader-guard' },
          { text: '资源管线', link: '/architecture/asset' },
          { text: '孤儿标记与清理', link: '/architecture/orphans' },
          { text: '接口命名规范', link: '/architecture/naming' },
          { text: '网页与 Tauri', link: '/architecture/platform' },
          { text: '隔离运行', link: '/architecture/isolation' },
        ],
      },
      {
        text: '插件',
        items: [
          { text: '大插件总表', link: '/plugins/' },
          { text: 'Kernel', link: '/plugins/kernel' },
          { text: 'Platform', link: '/plugins/platform' },
          { text: 'Asset', link: '/plugins/asset' },
          { text: 'ScriptPlay', link: '/plugins/scriptplay' },
          { text: 'Stage', link: '/plugins/stage' },
          { text: 'Audio', link: '/plugins/audio' },
          { text: 'Text', link: '/plugins/text' },
          { text: 'Save', link: '/plugins/save' },
          { text: 'Translate', link: '/plugins/translate' },
          { text: 'Battle', link: '/plugins/battle' },
          { text: 'Author', link: '/plugins/author' },
          { text: 'Extra', link: '/plugins/extra' },
          { text: 'Explore', link: '/plugins/explore' },
          { text: 'Growth', link: '/plugins/growth' },
          { text: 'Collection', link: '/plugins/collection' },
          { text: '规划中的大插件', link: '/plugins/planned' },
        ],
      },
      {
        text: '路线图',
        items: [
          { text: '阶段总览', link: '/phases/' },
          { text: 'Phase 0 内核与契约', link: '/phases/phase-0' },
          { text: 'Phase 1 翻译层与剧本播放', link: '/phases/phase-1' },
          { text: 'Phase 2 演出与音频', link: '/phases/phase-2' },
          { text: 'Phase 3 玩法与内容', link: '/phases/phase-3' },
          { text: 'Phase 4–6 平台、在线与创作', link: '/phases/phase-4-6' },
          { text: '当前状态与测试', link: '/phases/status' },
        ],
      },
      {
        text: '参考',
        items: [
          { text: '参考总览', link: '/reference/' },
          { text: '剧本 IR v1 Schema', link: '/reference/ir-schema' },
          { text: '装载原因码', link: '/reference/error-codes' },
          { text: '包清单与目录', link: '/reference/manifest' },
          { text: '术语速查', link: '/reference/glossary' },
          { text: '架构决策摘要', link: '/reference/decisions' },
        ],
      },
      {
        text: '项目',
        items: [
          { text: '参与贡献', link: '/project/contributing' },
          { text: '反馈渠道', link: '/project/feedback' },
          { text: '许可协议', link: '/project/license' },
          { text: '更新记录', link: '/project/changelog' },
          { text: '关于本站', link: '/project/about' },
        ],
      },
    ],

    sidebar: {
      '/repo-guide/': [
        {
          text: '源码阅读',
          items: [
            { text: '阅读路径', link: '/repo-guide/README' },
            { text: '启动校验主流程', link: '/repo-guide/walkthroughs/one-real-run' },
            { text: '代码地图', link: '/repo-guide/code-map' },
            { text: '源码证据', link: '/repo-guide/references/source-evidence' },
            { text: '文档质量复核', link: '/repo-guide/references/quality-review' },
            { text: '同步记录', link: '/repo-guide/change-log' },
          ],
        },
      ],
      '/guide/': [
        {
          text: '指南',
          items: [
            { text: '快速开始', link: '/guide/' },
          { text: '源码阅读路径', link: '/repo-guide/README' },
            { text: '环境与依赖', link: '/guide/requirements' },
            { text: '安装、运行与构建', link: '/guide/install' },
            { text: '首次运行', link: '/guide/first-run' },
            { text: '常见问题', link: '/guide/faq' },
            { text: '故障排查', link: '/guide/troubleshooting' },
          ],
        },
      ],
      '/concepts/': [
        {
          text: '概念与规范',
          items: [
            { text: '概念地图', link: '/concepts/' },
            { text: '四档扩展模型', link: '/concepts/four-tiers' },
            { text: 'policy 与写边', link: '/concepts/policy-and-writes' },
            { text: '插槽与实现位', link: '/concepts/slots' },
            { text: '信任与签名', link: '/concepts/trust' },
            { text: '翻译层', link: '/concepts/translation' },
            { text: '剧本 IR', link: '/concepts/ir' },
            { text: '分发包与包结构', link: '/concepts/packaging' },
          ],
        },
      ],
      '/architecture/': [
        {
          text: '系统架构',
          items: [
            { text: '架构总览', link: '/architecture/' },
            { text: '大插件与小插件', link: '/architecture/large-plugins' },
            { text: '根插件名单（RPM）', link: '/architecture/rpm' },
            { text: '装载管线与 guard', link: '/architecture/loader-guard' },
            { text: '资源管线', link: '/architecture/asset' },
            { text: '孤儿标记与清理', link: '/architecture/orphans' },
            { text: '接口命名规范', link: '/architecture/naming' },
            { text: '网页与 Tauri', link: '/architecture/platform' },
            { text: '隔离运行', link: '/architecture/isolation' },
          ],
        },
      ],
      '/plugins/': [
        {
          text: '大插件参考',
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
            { text: 'Translate（翻译）', link: '/plugins/translate' },
            { text: 'Battle（战斗）', link: '/plugins/battle' },
            { text: 'Author（创作）', link: '/plugins/author' },
            { text: 'Extra（扩展玩法）', link: '/plugins/extra' },
            { text: 'Explore（地图与探索）', link: '/plugins/explore' },
            { text: 'Growth（养成）', link: '/plugins/growth' },
            { text: 'Collection（图鉴·任务·商店）', link: '/plugins/collection' },
            { text: '规划中的大插件', link: '/plugins/planned' },
          ],
        },
      ],
      '/phases/': [
        {
          text: '路线图',
          items: [
            { text: '阶段总览', link: '/phases/' },
            { text: 'Phase 0 内核与契约', link: '/phases/phase-0' },
            { text: 'Phase 1 翻译层与剧本播放', link: '/phases/phase-1' },
            { text: 'Phase 2 演出与音频', link: '/phases/phase-2' },
            { text: 'Phase 3 玩法与内容', link: '/phases/phase-3' },
            { text: 'Phase 4–6 平台、在线与创作', link: '/phases/phase-4-6' },
            { text: '当前状态与测试', link: '/phases/status' },
          ],
        },
      ],
      '/reference/': [
        {
          text: '参考',
          items: [
            { text: '参考总览', link: '/reference/' },
            { text: '剧本 IR v1 Schema', link: '/reference/ir-schema' },
            { text: '装载原因码', link: '/reference/error-codes' },
            { text: '包清单与目录', link: '/reference/manifest' },
            { text: '术语速查', link: '/reference/glossary' },
            { text: '架构决策摘要', link: '/reference/decisions' },
          ],
        },
      ],
      '/project/': [
        {
          text: '项目',
          items: [
            { text: '参与贡献', link: '/project/contributing' },
            { text: '反馈渠道', link: '/project/feedback' },
            { text: '许可协议', link: '/project/license' },
            { text: '更新记录', link: '/project/changelog' },
            { text: '关于本站', link: '/project/about' },
          ],
        },
      ],
    },

    socialLinks: [
      {
        icon: {
          svg: '<svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>代码仓库</title><path d="M8.7 16.6 4.1 12l4.6-4.6L7.3 6 1.3 12l6 6 1.4-1.4Zm6.6 0 4.6-4.6-4.6-4.6L16.7 6l6 6-6 6-1.4-1.4ZM14.6 3.5l-2.9 17h-1.9l2.9-17h1.9Z"/></svg>',
        },
        link: 'https://cnb.cool/CyberNova2333/weftale',
        ariaLabel: '代码仓库',
      },
    ],

    search: {
      provider: 'local',
      options: {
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
    },

    outline: { level: [2, 3], label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
    lastUpdatedText: '最后更新',
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '菜单',
    darkModeSwitchLabel: '外观',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
    externalLinkIcon: true,

    footer: {
      message: '以 Cordis 为插件内核 · 浏览器与 Tauri 同构运行 · AGPLv3',
      copyright: 'Weftale · 织叙 · AGPLv3',
    },
  },
})
