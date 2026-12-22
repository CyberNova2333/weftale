function isPrivateOrLoopbackIPv4(octets) {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function parseIPv4Octets(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const nums = m.slice(1).map((part) => Number(part));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function parseIPv6Hextets(raw) {
  const ip = raw.toLowerCase();
  const doubleColon = ip.indexOf('::');
  if (doubleColon !== -1 && ip.indexOf('::', doubleColon + 2) !== -1) return null;
  const expandSide = (part) => {
    if (!part) return [];
    const pieces = part.split(':');
    const out = [];
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (i === pieces.length - 1 && piece.includes('.')) {
        const octets = parseIPv4Octets(piece);
        if (!octets) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
        out.push(Number.parseInt(piece, 16));
      }
    }
    return out;
  };
  if (doubleColon === -1) {
    const groups = expandSide(ip);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = expandSide(ip.slice(0, doubleColon));
  const right = expandSide(ip.slice(doubleColon + 2));
  if (!left || !right || left.length + right.length >= 8) return null;
  return [...left, ...new Array(8 - left.length - right.length).fill(0), ...right];
}

function isPrivateOrLoopbackHost(hostname) {
  const raw = hostname.toLowerCase().replace(/\.$/, '');
  if (!raw || raw === 'localhost' || raw.endsWith('.localhost')) return true;
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const groups = parseIPv6Hextets(raw.slice(1, -1));
    if (!groups) return true;
    const allZeroPrefix = groups.slice(0, 5).every((g) => g === 0);
    if (allZeroPrefix && groups[5] === 0 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
      return true;
    }
    if (allZeroPrefix && groups[5] === 0xffff) {
      const octets = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
      return isPrivateOrLoopbackIPv4(octets);
    }
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
      const octets = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
      return isPrivateOrLoopbackIPv4(octets);
    }
    if ((groups[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  const v4 = parseIPv4Octets(raw);
  if (v4) return isPrivateOrLoopbackIPv4(v4);
  return false;
}

function isValidHttpsOrigin(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.length > 0 &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.origin === value &&
      !isPrivateOrLoopbackHost(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function isValidHttpsEndpoint(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.length > 0 &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.hash === '' &&
      !isPrivateOrLoopbackHost(parsed.hostname)
    );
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
      !isValidHttpsEndpoint(telemetry.endpoint))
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
