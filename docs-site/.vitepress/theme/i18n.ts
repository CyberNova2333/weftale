import type { Router } from 'vitepress';

export const STORAGE_KEY_USER_LANG = 'cbnv_user_lang';

/**
 * 检测访客浏览器首选语言。
 * 若首选或支持列表中包含英文（en-XX），返回 'en'；
 * 若包含中文（zh-XX），返回 'zh'；
 * 无法识别（如法文、日文、德文等或其他未知语言）时，按需求严格默认为中文 'zh'。
 */
export function detectBrowserLanguage(): 'en' | 'zh' {
  if (typeof navigator === 'undefined') return 'zh';
  const langs =
    navigator.languages && navigator.languages.length
      ? navigator.languages
      : [navigator.language || (navigator as any).userLanguage || ''];

  for (const lang of langs) {
    if (!lang || typeof lang !== 'string') continue;
    const lower = lang.trim().toLowerCase();
    if (lower.startsWith('en')) return 'en';
    if (lower.startsWith('zh')) return 'zh';
  }
  return 'zh'; // 无法识别时默认为中文
}

/**
 * 判断指定路径是否属于英文语言分区。
 */
export function isEnglishPath(path: string): boolean {
  if (!path) return false;
  return path === '/en' || path === '/en/' || path.startsWith('/en/');
}

/**
 * 将相对路径在中文路径与英文路径之间转换。
 */
export function getTargetRedirectUrl(
  targetLang: 'en' | 'zh',
  currentPath: string,
  base: string = '/'
): string | null {
  const normalizedBase = base.startsWith('/')
    ? base.endsWith('/')
      ? base
      : base + '/'
    : '/' + base + '/';

  let relPath = currentPath;
  if (currentPath.startsWith(normalizedBase)) {
    relPath = '/' + currentPath.slice(normalizedBase.length);
  }

  const isEn = isEnglishPath(relPath);
  const isRepoGuide = /^\/repo-guide(?:\/|\.html$|$)/.test(relPath);
  let targetRelPath = relPath;

  if (targetLang === 'en' && !isEn) {
    if (isRepoGuide) {
      // 源码导读仅有中文版，与布局语言菜单共用英文架构入口。
      targetRelPath = '/en/architecture/';
    } else if (relPath === '/' || relPath === '/index.html' || relPath === '') {
      targetRelPath = '/en/';
    } else {
      targetRelPath =
        '/en' + (relPath.startsWith('/') ? relPath : '/' + relPath);
    }
  } else if (targetLang === 'zh' && isEn) {
    if (
      relPath === '/en' ||
      relPath === '/en/' ||
      relPath === '/en/index.html'
    ) {
      targetRelPath = '/';
    } else {
      targetRelPath = relPath.replace(/^\/en(\/|$)/, '/');
      if (!targetRelPath) targetRelPath = '/';
    }
  } else {
    return null; // 无需重定向
  }

  const basePrefix = normalizedBase.slice(0, -1);
  const search = typeof window !== 'undefined' ? window.location.search : '';
  const hash = !isRepoGuide && typeof window !== 'undefined' ? window.location.hash : '';
  return basePrefix + targetRelPath + search + hash;
}

/**
 * 执行初次进入或带存储偏好的语言自动路由导流。
 */
export function checkAndApplyLanguageRedirect(base: string = '/'): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = localStorage.getItem(STORAGE_KEY_USER_LANG);
    let targetLang: 'en' | 'zh';
    if (saved === 'en' || saved === 'zh') {
      targetLang = saved;
    } else {
      // 首次访问：根据浏览器语言自动选择，无法识别默认为中文
      targetLang = detectBrowserLanguage();
      localStorage.setItem(STORAGE_KEY_USER_LANG, targetLang);
    }

    const currentPath = window.location.pathname;
    const redirectUrl = getTargetRedirectUrl(targetLang, currentPath, base);
    if (redirectUrl && redirectUrl !== currentPath) {
      window.location.replace(redirectUrl);
      return true;
    }
  } catch {
    // 捕获 localStorage 限制或异常
  }
  return false;
}

/**
 * VitePress 在 window 的捕获监听器中先读取链接；通过路由钩子移除仅中文页面遗留的锚点。
 * 原始 hash 仍交给默认主题，用于本页目录及侧栏激活状态。
 */
export function setupLanguageRouteFallback(router: Router, base: string = '/'): void {
  if (typeof window === 'undefined') return;
  const previous = router.onBeforeRouteChange;
  router.onBeforeRouteChange = (to) => {
    const currentPath = window.location.pathname;
    if (/(?:^|\/)repo-guide(?:\/|\.html$|$)/.test(currentPath)) {
      const fallback = getTargetRedirectUrl('en', currentPath, base);
      const target = new URL(to, window.location.href);
      if (fallback && target.origin === window.location.origin &&
          target.pathname === new URL(fallback, window.location.href).pathname &&
          target.hash && target.hash === window.location.hash) {
        target.hash = '';
        void router.go(target.href);
        return false;
      }
    }
    return previous?.call(router, to);
  };
}

let isListenerAttached = false;

/**
 * 监听 VitePress 顶栏与移动端下拉菜单中的语言切换点击，持久化用户偏好。
 */
export function setupLanguageSwitcherListener(): void {
  if (typeof document === 'undefined' || isListenerAttached) return;
  isListenerAttached = true;

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!target || !(target instanceof Element)) return;
      const link = target.closest('a');
      if (!link) return;

      const inTranslationMenu = !!link.closest(
        '.VPNavBarTranslations, .VPNavScreenTranslations, .VPNavBarMenuLink, .VPNavScreenMenuLink'
      );
      const hreflang = (
        link.getAttribute('hreflang') ||
        link.getAttribute('lang') ||
        ''
      ).toLowerCase();
      const href = link.getAttribute('href') || '';
      const isEnglishLink = hreflang.startsWith('en') || href.includes('/en/') || href.endsWith('/en');

      // 仅清除跨到英文入口时失效的中文锚点，保留页面与侧栏的真实 hash 响应。
      if (inTranslationMenu && isEnglishLink && /(?:^|\/)repo-guide(?:\/|\.html$|$)/.test(window.location.pathname)) {
        link.hash = '';
      }

      if (
        inTranslationMenu ||
        hreflang.startsWith('en') ||
        hreflang.startsWith('zh')
      ) {
        try {
          if (isEnglishLink) {
            localStorage.setItem(STORAGE_KEY_USER_LANG, 'en');
          } else if (
            hreflang.startsWith('zh') ||
            (!href.includes('/en/') && !href.endsWith('/en'))
          ) {
            localStorage.setItem(STORAGE_KEY_USER_LANG, 'zh');
          }
        } catch {}
      }
    },
    true // capture 阶段触发，确保在路由跳转前写入
  );
}

/**
 * 路由变化时，若用户发生了跨语言分区跳转，同步更新本地偏好。
 */
export function syncLanguageOnRoute(currentPath: string, base: string = '/'): void {
  if (typeof window === 'undefined') return;
  try {
    const normalizedBase = '/' + base.replace(/^\/+|\/+$/g, '') + '/';
    const prefix = normalizedBase === '//' ? '/' : normalizedBase;
    const relPath = currentPath.startsWith(prefix)
      ? '/' + currentPath.slice(prefix.length)
      : currentPath;
    const isEn = isEnglishPath(relPath);
    const expectedLang = isEn ? 'en' : 'zh';
    const saved = localStorage.getItem(STORAGE_KEY_USER_LANG);
    if (saved !== expectedLang) {
      localStorage.setItem(STORAGE_KEY_USER_LANG, expectedLang);
    }
  } catch {}
}
