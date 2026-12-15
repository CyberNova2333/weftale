import { defineConfig } from 'vitepress'

const zhSidebar = [
  {
    text: '快速上手',
    collapsed: false,
    items: [
      { text: '快速开始', link: '/guide/' },
      { text: '环境与依赖', link: '/guide/requirements' },
      { text: '安装、运行与构建', link: '/guide/install' },
      { text: '首次运行导览', link: '/guide/first-run' },
      { text: '网页版与原生应用对比', link: '/guide/platforms' },
      { text: '常见问题 FAQ', link: '/guide/faq' },
      { text: '故障排查', link: '/guide/troubleshooting' },
    ],
  },
  {
    text: '常见概念浅解',
    collapsed: false,
    items: [
      { text: '核心概念与五域生态概览', link: '/concepts/' },
      { text: '内容包、皮肤与扩展怎么选', link: '/concepts/packs-and-extensions' },
      { text: '信任确认弹窗与安全常识', link: '/concepts/safety-and-trust' },
      { text: '常用名词通俗速查', link: '/concepts/glossary' },
    ],
  },
  {
    text: '项目与版本',
    collapsed: false,
    items: [
      { text: '当前功能与进展', link: '/project/status' },
      { text: '更新记录', link: '/project/changelog' },
      { text: '参与贡献', link: '/project/contributing' },
      { text: '反馈渠道', link: '/project/feedback' },
      { text: '许可协议', link: '/project/license' },
      { text: '关于本站', link: '/project/about' },
      { text: '开发者契约与架构规范', link: 'https://docs.cbnv.me/weftale-spec/' },
    ],
  },
]

const enSidebar = [
  {
    text: 'Getting Started',
    collapsed: false,
    items: [
      { text: 'Quick Start', link: '/en/guide/' },
      { text: 'Requirements', link: '/en/guide/requirements' },
      { text: 'Install, Run & Build', link: '/en/guide/install' },
      { text: 'First Run Walkthrough', link: '/en/guide/first-run' },
      { text: 'Web vs Native App', link: '/en/guide/platforms' },
      { text: 'FAQ', link: '/en/guide/faq' },
      { text: 'Troubleshooting', link: '/en/guide/troubleshooting' },
    ],
  },
  {
    text: 'Core Concepts',
    collapsed: false,
    items: [
      { text: 'Overview & Five-Domain Ecosystem', link: '/en/concepts/' },
      { text: 'Packs, Skins & Extensions', link: '/en/concepts/packs-and-extensions' },
      { text: 'Trust Prompts & Safety Basics', link: '/en/concepts/safety-and-trust' },
      { text: 'Plain-Language Glossary', link: '/en/concepts/glossary' },
    ],
  },
  {
    text: 'Project & Releases',
    collapsed: false,
    items: [
      { text: 'Current Status & Tests', link: '/en/project/status' },
      { text: 'Changelog', link: '/en/project/changelog' },
      { text: 'Contributing', link: '/en/project/contributing' },
      { text: 'Feedback Channels', link: '/en/project/feedback' },
      { text: 'License', link: '/en/project/license' },
      { text: 'About', link: '/en/project/about' },
      { text: 'Developer Specs & Contracts', link: 'https://docs.cbnv.me/weftale-spec/' },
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
        content: 'Weftale,织叙,视觉小说,ADV框架,Visual Novel,Game Framework,Tauri',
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
        content: 'User and creator guide for Weftale — a browser and Tauri 2 visual novel (ADV) framework.',
      },
    ],
    ['meta', { name: 'twitter:card', content: 'summary' }],
  ],

  vite: {
    server: {
      port: 5175,
    },
  },

  locales: {
    root: {
      label: '简体中文',
      lang: 'zh-CN',
      title: 'Weftale',
      description: '面向玩家、创作者与集成者的 Weftale · 织叙使用指南与常见概念说明',
      themeConfig: {
        nav: [
          { text: '首页', link: '/' },
          { text: '快速上手', link: '/guide/' },
          { text: '常见概念', link: '/concepts/' },
          { text: '项目与状态', link: '/project/status' },
          { text: '开发者规范', link: 'https://docs.cbnv.me/weftale-spec/' },
        ],
        sidebar: {
          '/guide/': zhSidebar,
          '/concepts/': zhSidebar,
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
          message: '网页与桌面／移动同构视觉小说框架 · AGPLv3',
          copyright: 'Weftale · AGPLv3',
        },
      },
    },
    en: {
      label: 'English',
      lang: 'en-US',
      link: '/en/',
      title: 'Weftale',
      description: 'User and creator guide for Weftale across web browsers and Tauri 2 native apps.',
      themeConfig: {
        nav: [
          { text: 'Home', link: '/en/' },
          { text: 'Getting Started', link: '/en/guide/' },
          { text: 'Concepts', link: '/en/concepts/' },
          { text: 'Project & Status', link: '/en/project/status' },
          { text: 'Developer Specs', link: 'https://docs.cbnv.me/weftale-spec/' },
        ],
        sidebar: {
          '/en/guide/': enSidebar,
          '/en/concepts/': enSidebar,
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
          message: 'Cross-platform Visual Novel Framework for Web & Tauri · AGPLv3',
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
              button: { buttonText: 'Search docs', buttonAriaLabel: 'Search documentation' },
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
