import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import Layout from './Layout.vue'
import ApiExplorer from './components/ApiExplorer.vue'
import DiagramFrame from './components/DiagramFrame.vue'
import {
  checkAndApplyLanguageRedirect,
  setupLanguageSwitcherListener,
  setupLanguageRouteFallback,
} from './i18n';
import './style.css'

const theme: Theme = {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app, router, siteData }) {
    app.component('ApiExplorer', ApiExplorer)
    app.component('DiagramFrame', DiagramFrame)
    if (typeof window === 'undefined') return;
    setupLanguageSwitcherListener();
    setupLanguageRouteFallback(router, siteData.value?.base || '/');
    checkAndApplyLanguageRedirect(siteData.value?.base || '/');
  },
}

export default theme
