function isValidHttpsOrigin(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

const CAPABILITY_MODULES = [
  {
    id: 'runtime-mods-loader',
    isActive: (p) => p?.capabilities?.mods === true,
  },
  {
    id: 'runtime-shop-client',
    isActive: (p) => p?.capabilities?.extensionShop?.mode !== undefined && p?.capabilities?.extensionShop?.mode !== 'disabled',
  },
  {
    id: 'runtime-skin-loader',
    isActive: (p) => p?.capabilities?.skins === true,
  },
  {
    id: 'official-plugin-battle',
    isActive: (p) => p?.officialPlugins?.battle === true,
  },
  {
    id: 'official-plugin-growth',
    isActive: (p) => p?.officialPlugins?.growth === true,
  },
  {
    id: 'official-plugin-collection',
    isActive: (p) => p?.officialPlugins?.collection === true,
  },
  {
    id: 'official-plugin-explore',
    isActive: (p) => p?.officialPlugins?.explore === true,
  },
  {
    id: 'official-plugin-translate',
    isActive: (p) =>
      p?.capabilities?.translation === true || p?.officialPlugins?.translate === true,
  },
  {
    id: 'official-plugin-online',
    isActive: (p) => p?.capabilities?.online === true || p?.officialPlugins?.online === true,
  },
  {
    id: 'cloud-save-sync',
    isActive: (p) => p?.capabilities?.cloudSave === true,
  },
  {
    id: 'telemetry-sink-client',
    isActive: (p) =>
      p?.capabilities?.telemetry?.enabled === true || p?.officialPlugins?.telemetry === true,
  },
  {
    id: 'debug-mount-devtools',
    isActive: (p) => p?.capabilities?.devTools === true && p?.buildMode === 'debug',
  },
  {
    id: 'shell-launcher-hub',
    isActive: (p) => p?.shellMode !== undefined && p?.shellMode !== 'standalone',
  },
];

/**
 * 依据 Distribution Profile 校验跨字段不变量并计算静态裁剪闭环。
 * 独立编辑器 IDE（editor-ide）恒定归入被排除集合。
 */
export function evaluateDistributionProfile(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    return {
      ok: false,
      errors: ['DIST_PROFILE_SCHEMA_INVALID'],
      activeModules: [],
      prunedModules: ['editor-ide', ...CAPABILITY_MODULES.map((mod) => mod.id)],
    };
  }
  const errors = [];
  const caps = profile.capabilities && typeof profile.capabilities === 'object' ? profile.capabilities : {};
  const shop = caps.extensionShop && typeof caps.extensionShop === 'object' ? caps.extensionShop : {};
  const telemetry = caps.telemetry && typeof caps.telemetry === 'object' ? caps.telemetry : {};
  const plugins = profile.officialPlugins && typeof profile.officialPlugins === 'object' ? profile.officialPlugins : {};

  if (caps.cloudSave && !caps.online) {
    errors.push('DIST_CLOUD_REQUIRES_ONLINE');
  }
  if (caps.online && !plugins.online) {
    errors.push('DIST_ONLINE_REQUIRES_PLUGIN');
  }
  if (caps.translation && !plugins.translate) {
    errors.push('DIST_TRANSLATE_REQUIRES_PLUGIN');
  }
  if (
    telemetry.enabled &&
    (!plugins.telemetry ||
      telemetry.requireExplicitConsent !== true ||
      !isValidHttpsOrigin(telemetry.endpoint))
  ) {
    errors.push('DIST_TELEMETRY_REQUIRES_PLUGIN_AND_CONSENT');
  }
  if (
    shop.mode === 'custom' &&
    (!isValidHttpsOrigin(shop.registryOrigin) || !isValidHttpsOrigin(shop.trustOrigin))
  ) {
    errors.push('DIST_CUSTOM_SHOP_REQUIRES_ORIGINS');
  }
  if (
    shop.mode === 'disabled' &&
    (shop.registryOrigin !== undefined || shop.trustOrigin !== undefined)
  ) {
    errors.push('DIST_DISABLED_SHOP_FORBIDS_ORIGINS');
  }
  if (
    shop.mode !== 'disabled' &&
    profile?.shellMode === 'standalone' &&
    caps.mods !== true
  ) {
    errors.push('DIST_SHOP_REQUIRES_MODS_OR_NON_STANDALONE');
  }
  if (profile?.buildMode === 'release' && caps.devTools === true) {
    errors.push('DIST_RELEASE_FORBIDS_DEVTOOLS');
  }

  const activeModules = ['core-kernel', 'host-bridge', 'shell-base'];
  const prunedModules = ['editor-ide'];

  for (const mod of CAPABILITY_MODULES) {
    if (mod.isActive(profile)) {
      activeModules.push(mod.id);
    } else {
      prunedModules.push(mod.id);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    activeModules,
    prunedModules,
  };
}
