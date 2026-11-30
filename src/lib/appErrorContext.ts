import { Capacitor } from '@capacitor/core';

export type AppErrorContext = {
  device_id?: string;
  device_type?: string;
  model?: string;
  os?: string;
  os_version?: string;
  browser_version?: string;
  runtime?: string;
  native_version?: string;
  native_build?: string;
  web_build?: string;
  viewport?: string;
  display?: string;
  pixel_ratio?: number;
  connection?: string;
  effective_connection?: string;
  online?: boolean;
  area?: string;
  route?: string;
  operation?: string;
  occurred_ms?: number;
  app_uptime_ms?: number;
};

const routePatterns: [RegExp, string, string][] = [
  [/^\/$/, 'Feed', '/'],
  [/^\/(login|signup|verify-account|reset-password|email-address|verify)\/?$/, 'Sign-in', '/auth'],
  [/^\/create\/(post|video|circle|shop)\/?$/, 'Publishing', '/create/:type'],
  [/^\/circle\/[^/]+\/post\/[^/]+\/?$/, 'Circle post', '/circle/:id/post/:id'],
  [/^\/circle\/[^/]+\/dashboard\/?$/, 'Circle dashboard', '/circle/:id/dashboard'],
  [/^\/circle\/[^/]+\/?$/, 'Circles', '/circle/:id'],
  [/^\/post\/[^/]+\/?$/, 'Posts', '/post/:id'],
  [/^\/video\/[^/]+\/?$/, 'Video', '/video/:id'],
  [/^\/profile\/[^/]+\/?$/, 'Profile', '/profile/:id'],
  [/^\/join\/[^/]+\/?$/, 'Circle invitation', '/join/:code'],
  [/^\/messages(?:\/[^/]+)?\/?$/, 'Messages', '/messages'],
  [/^\/notifications\/?$/, 'Notifications', '/notifications'],
  [/^\/ask(?:\/.*)?$/, 'Ask', '/ask'],
  [/^\/(?:shop|seller|cart|orders?|wishlist|disputes|shipping-addresses)(?:\/.*)?$/, 'Shop', '/shop'],
  [/^\/sos(?:\/.*)?$/, 'Safety', '/sos'],
  [/^\/wallet(?:\/.*)?$/, 'Wallet', '/wallet'],
  [/^\/admin(?:\/.*)?$/, 'Admin', '/admin'],
];

export type AppArea = 'Feed' | 'Relax' | 'Circles' | 'Publishing' | 'Wallet' | 'Notifications' | 'Safety' | 'Live video' | 'Settings' | 'Profile' | 'Shop' | 'Messages' | 'Ask';
const activeAreas = new Set<{ area: AppArea; pathname: string; overlay: boolean }>();

export function registerAppErrorArea(area: AppArea, overlay = false) {
  const entry = { area, pathname: window.location.pathname, overlay };
  activeAreas.add(entry);
  return () => { activeAreas.delete(entry); };
}

export function getAppErrorArea(pathname: string): Pick<AppErrorContext, 'area' | 'route'> {
  const match = routePatterns.find(([pattern]) => pattern.test(pathname));
  const active = [...activeAreas].reverse().filter((entry) => entry.pathname === pathname);
  return {
    area: active.find((entry) => entry.overlay)?.area ?? active[0]?.area ?? match?.[1] ?? 'Other',
    route: match?.[2],
  };
}

type DeviceNavigator = Navigator & {
  standalone?: boolean;
  connection?: { type?: string; effectiveType?: string };
  userAgentData?: {
    mobile?: boolean;
    getHighEntropyValues?: (hints: string[]) => Promise<{ model?: string; platformVersion?: string }>;
  };
};
const validVersion = (value?: string) => value && /^\d{1,6}(?:\.\d{1,6}){0,3}$/.test(value) ? value : undefined;

function browserDetails(agent: string, native: boolean) {
  const matches = [
    ['Edge', /(?:Edg|EdgA|EdgiOS)\/([\d.]+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
    ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
    ['Safari', /Version\/([\d.]+).*Safari\//],
  ] as const;
  for (const [browser, pattern] of matches) {
    const version = pattern.exec(agent)?.[1];
    if (version) return { browser, version: validVersion(version) };
  }
  return { browser: native || !agent.includes('Safari/') ? 'Other' : 'Safari', version: undefined };
}

export function getDeviceProfile() {
  const agent = navigator.userAgent;
  const nav = navigator as DeviceNavigator;
  const native = Capacitor.isNativePlatform();
  const ios = /iPhone|iPad|iPod/.test(agent) || (agent.includes('Macintosh') && nav.maxTouchPoints > 1);
  const android = agent.includes('Android');
  const ipad = agent.includes('iPad') || (ios && agent.includes('Macintosh'));
  const os = ios ? 'iOS' : android ? 'Android' : /Windows/.test(agent) ? 'Windows'
    : /CrOS/.test(agent) ? 'ChromeOS' : /Macintosh/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : 'Other';
  const parsedVersion = ios ? /(?:CPU (?:iPhone )?OS|iPhone OS) ([\d_]+)/.exec(agent)?.[1]
    : android ? /Android ([\d.]+)/.exec(agent)?.[1]
    : os === 'macOS' ? /Mac OS X ([\d_.]+)/.exec(agent)?.[1] : undefined;
  const { browser, version } = browserDetails(agent, native);
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/index-"]');
  const webBuild = entry?.getAttribute('src')?.match(/^\/assets\/(index-[A-Za-z0-9_-]{6,32}\.(?:js|mjs))$/)?.[1];
  const context: AppErrorContext = {
    device_type: ipad || (android && !agent.includes('Mobile')) ? 'Tablet'
      : ios || android || nav.userAgentData?.mobile ? 'Phone' : os === 'Other' ? 'Other' : 'Desktop',
    model: ios ? ipad ? 'iPad' : /iPod/.test(agent) ? 'iPod' : 'iPhone' : undefined,
    os,
    os_version: validVersion(parsedVersion?.replace(/_/g, '.')),
    browser_version: version,
    web_build: webBuild,
    runtime: native ? 'Native app'
      : nav.standalone || window.matchMedia?.('(display-mode: standalone)').matches ? 'Installed web app' : 'Browser',
  };
  return { browser, context, native, hints: nav.userAgentData };
}

export async function enrichDeviceProfile(profile: ReturnType<typeof getDeviceProfile>) {
  const { context, native, hints } = profile;
  if (native) {
    try {
      const { App } = await import('@capacitor/app');
      const info = await App.getInfo();
      context.native_version = validVersion(info.version);
      context.native_build = validVersion(info.build);
    } catch { /* App metadata is optional. */ }
  }
  try {
    const result = await hints?.getHighEntropyValues?.(['model', 'platformVersion']);
    if (!result) return;
    const version = validVersion(result.platformVersion);
    if (context.os === 'Windows' && version && Number(version.split('.')[0]) > 0) {
      context.os_version = Number(version.split('.')[0]) >= 13 ? '11' : '10';
    } else if (version && ['Android', 'macOS', 'ChromeOS'].includes(context.os ?? '')) {
      context.os_version = version;
    }
    const model = result.model?.trim();
    if (context.os === 'Android' && model && /^[A-Za-z0-9][A-Za-z0-9 .+_-]{0,47}$/.test(model)) context.model = model;
  } catch { /* The browser can withhold Client Hints. */ }
}

export function getDiagnosticDeviceId(account: string) {
  const key = `serkle-diagnostics-device:${account}`;
  try {
    const existing = localStorage.getItem(key);
    if (existing && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(existing)) return existing;
    const id = globalThis.crypto?.randomUUID?.();
    if (id) localStorage.setItem(key, id);
    return id;
  } catch {
    return undefined;
  }
}

export function getErrorEnvironment(): AppErrorContext {
  const connection = (navigator as DeviceNavigator).connection;
  const size = (width: number, height: number) =>
    width > 0 && height > 0 && width <= 99999 && height <= 99999 ? `${Math.round(width)}x${Math.round(height)}` : undefined;
  const ratio = window.devicePixelRatio;
  const uptime = Math.round(performance.now());
  return {
    viewport: size(window.innerWidth, window.innerHeight),
    display: size(window.screen.width, window.screen.height),
    pixel_ratio: Number.isFinite(ratio) && ratio > 0 && ratio <= 10 ? Math.round(ratio * 100) / 100 : undefined,
    connection: ['wifi', 'cellular', 'ethernet', 'bluetooth', 'wimax', 'other', 'none'].includes(connection?.type ?? '') ? connection?.type : undefined,
    effective_connection: ['slow-2g', '2g', '3g', '4g'].includes(connection?.effectiveType ?? '') ? connection?.effectiveType : undefined,
    online: navigator.onLine,
    app_uptime_ms: Number.isSafeInteger(uptime) && uptime >= 0 && uptime <= 2_592_000_000 ? uptime : undefined,
  };
}
