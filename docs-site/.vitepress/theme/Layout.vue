<script setup>
import DefaultTheme from "vitepress/theme";
import { ref, computed, onMounted, watch, provide } from "vue";
import { useRoute, useRouter, useData, dataSymbol } from 'vitepress';
import {
  checkAndApplyLanguageRedirect,
  setupLanguageSwitcherListener,
  syncLanguageOnRoute,
} from './i18n';

const route = useRoute();
const router = useRouter();
const data = useData();
const { frontmatter, site, lang } = data;

const UI_COPY = {
  zh: {
    readingLabel: "简约模式",
    fullLabel: "质感模式",
    readingMobileLabel: "简约模式（已开启）",
    fullMobileLabel: "质感模式（已开启）",
    readingTitle: "简约模式：已开启（极简阅读风格，点击切换质感模式）",
    fullTitle: "简约模式：已关闭（点击开启）",
    switchToFull: "切换到质感模式",
    switchToReading: "切换到简约模式",
    returnedHome: "已回到官网首页，为您恢复全效质感呈现。",
    autoReading: "检测到您正在读文档，已为您减少界面干扰。",
    undone: "已撤销简约模式，后续阅读文档将默认保持质感呈现。",
    manualReading: "已切换为简约模式，界面已精简为克制阅读风格。",
    manualFull: "已切换为质感模式，全站视觉特效已恢复。",
    undo: "点击撤销",
    dismiss: "关闭提示",
  },
  en: {
    readingLabel: "Reading mode",
    fullLabel: "Full effects",
    readingMobileLabel: "Reading mode (on)",
    fullMobileLabel: "Full effects (on)",
    readingTitle: "Reading mode: on. Switch to full effects.",
    fullTitle: "Reading mode: off. Switch to reading mode.",
    switchToFull: "Switch to full effects",
    switchToReading: "Switch to reading mode",
    returnedHome: "You are back on the home page. Full visual effects have been restored.",
    autoReading: "Reading mode is on to reduce distractions.",
    undone: "Automatic reading mode is off. Future documentation pages will keep full effects.",
    manualReading: "Reading mode is on. The page uses a simpler layout.",
    manualFull: "Full effects are on. Visual effects have been restored.",
    undo: "Undo",
    dismiss: "Dismiss notice",
  },
};
// 跟随 VitePress 当前页面语言，兼容服务端渲染、路由切换和部署子路径。
const uiCopy = computed(() =>
  String(lang.value).toLowerCase().startsWith("en") ? UI_COPY.en : UI_COPY.zh
);
const isRepoGuide = computed(() => Boolean(frontmatter.value?.repoGuideSource));

// 源码导读只有中文版：服务端与客户端都生成有效的英文架构入口。
// 仅为当前布局子树派生配置，避免改写共享站点数据或在水合前操作 DOM。
provide(dataSymbol, {
  ...data,
  site: computed(() => isRepoGuide.value
    ? {
        ...site.value,
        locales: {
          ...site.value.locales,
          en: { ...site.value.locales.en, link: '/en/architecture/' },
        },
      }
    : site.value),
  theme: computed(() => isRepoGuide.value
    ? { ...data.theme.value, i18nRouting: false }
    : data.theme.value),
});

const STORAGE_KEY_AUTO_DISABLED = "cbnv_serious_auto_disabled";
const STORAGE_KEY_MANUAL = "cbnv_serious_manual";

const isSeriousMode = ref(false);
const showToast = ref(false);
const toastKey = ref("");
const toastMessage = computed(() => uiCopy.value[toastKey.value] || "");
const hasUndoAction = ref(false);
let toastTimer = null;
let previousPathWasHome = true;

const isHome = computed(() => {
  return (
    route.path === "/" ||
    route.path === "/index.html" ||
    frontmatter.value?.layout === "home"
  );
});

function applyMode(serious) {
  isSeriousMode.value = serious;
  if (typeof document !== "undefined") {
    if (serious) {
      document.documentElement.classList.add("serious-mode");
    } else {
      document.documentElement.classList.remove("serious-mode");
    }
  }
}

function triggerToast(messageKey, showUndo = false, duration = 6500) {
  toastKey.value = messageKey;
  hasUndoAction.value = showUndo;
  showToast.value = true;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    showToast.value = false;
  }, duration);
}

function evaluateRouteMode(isUserNavigation = false) {
  if (typeof window === "undefined") return;
  const manual = localStorage.getItem(STORAGE_KEY_MANUAL);
  const autoDisabled =
    localStorage.getItem(STORAGE_KEY_AUTO_DISABLED) === "true";

  if (manual === "on") {
    applyMode(true);
    previousPathWasHome = isHome.value;
    return;
  }
  if (manual === "off") {
    applyMode(false);
    previousPathWasHome = isHome.value;
    return;
  }

  // 自动路由联动模式：支持双向过渡
  if (isHome.value) {
    // 官网部分：默认启用质感主题与动效
    const wasSerious = isSeriousMode.value;
    applyMode(false);
    // 从文档部分返回官网首页时，触发向质感模式过渡的反馈
    if (isUserNavigation && !previousPathWasHome && wasSerious) {
      triggerToast("returnedHome", false, 4500);
    }
    previousPathWasHome = true;
  } else {
    // 文档部分：自动进入极简克制的简约模式（若未撤销）
    const previousWasHome = previousPathWasHome;
    previousPathWasHome = false;
    if (!autoDisabled) {
      applyMode(true);
      // 若当前从官网进入文档部分，或首次进入文档，弹出 Toast
      if (
        isUserNavigation ||
        !sessionStorage.getItem("cbnv_serious_toast_shown")
      ) {
        sessionStorage.setItem("cbnv_serious_toast_shown", "true");
        triggerToast("autoReading", true, 7000);
      }
    } else {
      applyMode(false);
    }
  }
}

function undoSerious() {
  // 点击撤销：所有项目文档站都不会自动进入简约模式
  localStorage.setItem(STORAGE_KEY_AUTO_DISABLED, "true");
  localStorage.removeItem(STORAGE_KEY_MANUAL);
  applyMode(false);
  triggerToast("undone", false, 4500);
}

function toggleManual() {
  const next = !isSeriousMode.value;
  applyMode(next);
  localStorage.setItem(STORAGE_KEY_MANUAL, next ? "on" : "off");
  if (next) {
    triggerToast("manualReading", false, 4500);
  } else {
    triggerToast("manualFull", false, 4500);
  }
}

onMounted(() => {
  previousPathWasHome = isHome.value;
  evaluateRouteMode(false);
  setupLanguageSwitcherListener();
  checkAndApplyLanguageRedirect(site.value?.base || '/');

  // 等布局完成水合后再增强 DOM，避免热缓存模块抢先改写服务端节点。
  // 动效加载失败时仍保留完整的阅读与外观切换功能。
  void import('./toggle')
    .then(({ setupAppearanceToggle }) => setupAppearanceToggle())
    .catch(() => undefined);
  // 布局重新挂载时也只安装一套路由与观察器；加载失败允许下次挂载重试。
  if (!window.__advDocsMotion) {
    window.__advDocsMotion = true;
    void Promise.all([import('./vendor/animejs/anime.esm.min.js'), import('./motion')])
      .then(([anime, { setupDocsMotion }]) => setupDocsMotion(router, anime))
      .catch(() => { window.__advDocsMotion = false; });
  }
});

watch(
  () => route.path,
  (newPath) => {
    evaluateRouteMode(true);
    syncLanguageOnRoute(newPath, site.value?.base || '/');
  }
);
</script>

<template>
  <DefaultTheme.Layout>
    <template #layout-top>
      <!-- 动效光晕装饰带有平滑淡入淡出过渡，在质感模式下启用 -->
      <Transition name="cbnv-deco-fade">
        <div
          v-if="!isSeriousMode && isHome"
          class="adv-docs-deco"
          aria-hidden="true"
        >
          <i class="adv-docs-deco__band"></i>
          <i class="adv-docs-deco__orb adv-docs-deco__orb--a"></i>
          <i class="adv-docs-deco__orb adv-docs-deco__orb--b"></i>
          <i class="adv-docs-deco__orb adv-docs-deco__orb--c"></i>
        </div>
        <div
          v-else-if="!isSeriousMode"
          class="adv-docs-deco adv-docs-deco--subtle"
          aria-hidden="true"
        >
          <i class="adv-docs-deco__band"></i>
          <i class="adv-docs-deco__orb adv-docs-deco__orb--a"></i>
        </div>
      </Transition>
    </template>

    <template #nav-bar-content-after>
      <button
        type="button"
        class="cbnv-serious-toggle"
        :class="{ 'is-active': isSeriousMode }"
        :title="isSeriousMode ? uiCopy.readingTitle : uiCopy.fullTitle"
        :aria-label="isSeriousMode ? uiCopy.switchToFull : uiCopy.switchToReading"
        @click="toggleManual"
      >
        <span class="cbnv-serious-toggle__icon" aria-hidden="true">
          <svg
            v-if="isSeriousMode"
            viewBox="0 0 16 16"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
            <path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" />
          </svg>
          <svg
            v-else
            viewBox="0 0 16 16"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2.1 2.1M10.5 10.5l2.1 2.1M3.4 12.6l2.1-2.1M10.5 5.5l2.1-2.1"
            />
          </svg>
        </span>
        <span class="cbnv-serious-toggle__label">{{
          isSeriousMode ? uiCopy.readingLabel : uiCopy.fullLabel
        }}</span>
      </button>
    </template>

    <template #nav-screen-content-after>
      <div class="cbnv-serious-toggle-mobile-wrap">
        <button
          type="button"
          class="cbnv-serious-toggle cbnv-serious-toggle--mobile"
          :class="{ 'is-active': isSeriousMode }"
          :aria-label="isSeriousMode ? uiCopy.switchToFull : uiCopy.switchToReading"
          @click="toggleManual"
        >
          <span class="cbnv-serious-toggle__icon" aria-hidden="true">
            <svg
              v-if="isSeriousMode"
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
              <path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" />
            </svg>
            <svg
              v-else
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path
                d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2.1 2.1M10.5 10.5l2.1 2.1M3.4 12.6l2.1-2.1M10.5 5.5l2.1-2.1"
              />
            </svg>
          </span>
          <span class="cbnv-serious-toggle__label">{{
            isSeriousMode ? uiCopy.readingMobileLabel : uiCopy.fullMobileLabel
          }}</span>
        </button>
      </div>
    </template>

    <template #layout-bottom>
      <Transition name="cbnv-toast-slide">
        <div
          v-if="showToast"
          class="cbnv-serious-toast"
          role="status"
          aria-live="polite"
        >
          <div class="cbnv-serious-toast__body">
            <span class="cbnv-serious-toast__icon" aria-hidden="true">
              <!-- 质感模式图标：星芒 -->
              <svg
                v-if="!isSeriousMode"
                viewBox="0 0 16 16"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path
                  d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2.1 2.1M10.5 10.5l2.1 2.1M3.4 12.6l2.1-2.1M10.5 5.5l2.1-2.1"
                />
              </svg>
              <!-- 简约模式图标：文档 -->
              <svg
                v-else
                viewBox="0 0 16 16"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
                <path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" />
              </svg>
            </span>
            <span class="cbnv-serious-toast__message">
              {{ toastMessage }}
              <a
                v-if="hasUndoAction"
                href="javascript:void(0)"
                class="cbnv-serious-toast__undo"
                @click.prevent="undoSerious"
                >{{ uiCopy.undo }}</a
              >
            </span>
          </div>
          <button
            type="button"
            class="cbnv-serious-toast__close"
            :aria-label="uiCopy.dismiss"
            @click="showToast = false"
          >
            <svg
              viewBox="0 0 12 12"
              width="10"
              height="10"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M2 2l8 8M10 2l-8 8" />
            </svg>
          </button>
        </div>
      </Transition>
    </template>
  </DefaultTheme.Layout>
</template>
