import { enrichDeviceProfile, getAppErrorArea, getDeviceProfile, getDiagnosticDeviceId, getErrorEnvironment, type AppErrorContext } from './appErrorContext.ts';

export type ErrorSource = 'console' | 'runtime' | 'promise' | 'render' | 'resource' | 'fetch' | 'upload';
type BrowserEvent = {
  source: ErrorSource;
  code: string;
  screen: string;
  browser: string;
  app_version?: string;
  frame?: string;
  endpoint?: string;
  method?: string;
  http_status?: number;
  duration_ms?: number;
  context?: AppErrorContext;
};

const screenGroups: Record<string, string> = {
  '': 'home', login: 'auth', signup: 'auth', auth: 'auth',
  circle: 'circle', circles: 'circle', create: 'publish', wallet: 'wallet', messages: 'messages',
  story: 'stories', stories: 'stories', video: 'video', videos: 'video',
  profile: 'profile', admin: 'admin',
};
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const nativeFetch = globalThis.fetch?.bind(globalThis);
let backendOrigin = '';
let reportUrl = '';
let apiKey = '';
let account: string | undefined;
let accessToken: string | undefined;
let sessionId: string | undefined;
let deviceId: string | undefined;
let deviceProfile: ReturnType<typeof getDeviceProfile> | undefined;
let sending = false;
let nextAttempt = 0;
let pending: BrowserEvent[] = [];
const recentlySeen = new Map<string, number>();

function addEvent(fields: Omit<BrowserEvent, 'screen' | 'browser' | 'app_version' | 'context'>, requestContext?: AppErrorContext) {
  if (!sessionId || pending.length >= 45) return;
  const version = import.meta.env.VITE_APP_VERSION;
  const route = location.pathname.split('/')[1];
  const now = Date.now();
  const place = requestContext ?? getAppErrorArea(location.pathname);
  const event = {
    ...fields,
    screen: Object.prototype.hasOwnProperty.call(screenGroups, route) ? screenGroups[route] : 'other',
    browser: deviceProfile?.browser ?? 'Other',
    app_version: typeof version === 'string' && /^[\w.-]{1,64}$/.test(version) ? version : undefined,
    context: { ...deviceProfile?.context, ...getErrorEnvironment(), ...place, device_id: deviceId, occurred_ms: now },
  };
  const key = JSON.stringify({ ...fields, duration_ms: undefined, ...place });
  const previous = recentlySeen.get(key);
  if (previous !== undefined && now - previous < 3000) return;
  if (recentlySeen.size >= 60) recentlySeen.clear();
  recentlySeen.set(key, now);
  pending.push(event);
}

function codeLocation(error: unknown) {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return undefined;
  const matches = error.stack.matchAll(/(https?:\/\/[^\s()]+?)\/assets\/([\w.-]{1,90}\.(?:js|mjs):\d{1,8}:\d{1,8})/g);
  for (const [, origin, frame] of matches) {
    if (origin === location.origin) return frame;
  }
  return undefined;
}

export function reportAppError(source: 'console' | 'runtime' | 'promise' | 'render', value: unknown) {
  if (!sessionId) return;
  try {
    const error = value instanceof Error ? value : undefined;
    const message = error?.message ?? (typeof value === 'string' ? value : '');
    const code = /dynamically imported module|loading chunk|module script/i.test(message.slice(0, 200))
      ? 'chunk_load'
      : error instanceof TypeError ? 'type_error'
      : error instanceof ReferenceError ? 'reference_error' : 'app_error';
    addEvent({ source, code, frame: codeLocation(error) });
  } catch {
    // Diagnostics must never interrupt the caller.
  }
}

function endpointFor(url: URL) {
  if (url.origin === backendOrigin) {
    if (url.pathname.startsWith('/auth/')) return 'auth';
    if (url.pathname.startsWith('/rest/')) return 'database';
    if (url.pathname.startsWith('/storage/')) return 'storage';
    if (url.pathname.startsWith('/functions/v1/chapa-')) return 'checkout';
    if (url.pathname.startsWith('/functions/')) return 'functions';
  }
  if (url.hostname === 'chapa.co' || url.hostname.endsWith('.chapa.co')) return 'checkout';
  return url.origin === location.origin ? 'app' : 'external';
}

const operations: [RegExp, string][] = [
  [/^\/functions\/v1\/chapa-initialize$/, 'Initialize checkout'],
  [/^\/functions\/v1\/chapa-verify$/, 'Verify checkout'],
  [/^\/functions\/v1\/chapa-transfer$/, 'Wallet transfer'],
  [/^\/functions\/v1\/chapa-reconcile$/, 'Reconcile wallet'],
  [/^\/rest\/v1\/posts$/, 'Posts API'],
  [/^\/rest\/v1\/videos$/, 'Videos API'],
  [/^\/rest\/v1\/messages$/, 'Messages API'],
  [/^\/rest\/v1\/circles$/, 'Circles API'],
  [/^\/storage\/v1\/upload\/resumable(?:\/|$)/, 'Resumable media upload'],
  [/^\/storage\/v1\/object\/upload\/sign\//, 'Signed media upload'],
  [/^\/auth\/v1\/token$/, 'Authentication token request'],
];

function reportRequestFailure(source: 'fetch' | 'upload', requestUrl: string, method: string, started: number, place: AppErrorContext, status?: number, timeout = false) {
  if (!sessionId) return;
  try {
    const url = new URL(requestUrl, location.href);
    if (url.href === reportUrl || (url.protocol !== 'https:' && url.protocol !== 'http:')) return;
    const httpStatus = status && status >= 400 && status <= 599 ? status : undefined;
    const verb = method.toUpperCase();
    addEvent({
      source,
      code: timeout ? 'timeout' : httpStatus ? 'http_error' : 'network_error',
      endpoint: endpointFor(url),
      method: methods.has(verb) ? verb : undefined,
      http_status: httpStatus,
      duration_ms: Math.min(600000, Math.max(0, Math.round(performance.now() - started))),
    }, { ...place, operation: url.origin === backendOrigin ? operations.find(([pattern]) => pattern.test(url.pathname))?.[1] : undefined });
  } catch {
    // A malformed URL or unavailable browser API must never affect the request.
  }
}

export function trackUploadRequest(url: string) {
  const session = sessionId;
  const started = performance.now();
  const place = session ? getAppErrorArea(location.pathname) : {};
  return (status?: number, timeout = false) => {
    if (session && session === sessionId) reportRequestFailure('upload', url, 'PUT', started, place, status, timeout);
  };
}

async function flushErrors() {
  if (!nativeFetch || !accessToken || !sessionId || sending || !pending.length || Date.now() < nextAttempt || !navigator.onLine) return;
  const events = pending.splice(0, 15);
  const session = sessionId;
  sending = true;
  try {
    const response = await nativeFetch(reportUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey, Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ _session: session, _events: events }),
      keepalive: true,
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(10_000) : undefined,
    });
    if (response.status >= 500 || response.status === 429) throw new Error('Diagnostics unavailable');
    if (!response.ok && session === sessionId) nextAttempt = Date.now() + 60_000;
  } catch {
    if (session === sessionId) {
      pending = [...events, ...pending].slice(0, 45);
      nextAttempt = Date.now() + 30_000;
    }
  } finally {
    sending = false;
  }
}

export function configureAppErrorTracking(supabaseUrl: string, publishableKey: string) {
  backendOrigin = new URL(supabaseUrl).origin;
  reportUrl = new URL('/rest/v1/rpc/report_app_errors', supabaseUrl).href;
  apiKey = publishableKey;
}

export function setAppErrorAccount(accountId?: string, token?: string) {
  if (account !== accountId) {
    account = accountId;
    sessionId = accountId ? globalThis.crypto?.randomUUID?.() : undefined;
    deviceId = sessionId && accountId ? getDiagnosticDeviceId(accountId) : undefined;
    if (sessionId && !deviceProfile) {
      deviceProfile = getDeviceProfile();
      void enrichDeviceProfile(deviceProfile);
    }
    pending = [];
    recentlySeen.clear();
    nextAttempt = 0;
  }
  accessToken = token;
}

if (typeof window !== 'undefined' && import.meta.env?.PROD && nativeFetch) {
  const originalConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    originalConsoleError(...args);
    reportAppError('console', args.find((arg) => arg instanceof Error) ?? args[0]);
  };
  window.addEventListener('error', (event) => {
    if (event instanceof ErrorEvent) {
      reportAppError('runtime', event.error ?? event.message);
    } else if (event.target instanceof Element && ['IMG', 'SCRIPT', 'LINK', 'VIDEO', 'AUDIO', 'SOURCE'].includes(event.target.tagName)) {
      addEvent({ source: 'resource', code: 'resource_load' });
    }
  }, true);
  window.addEventListener('unhandledrejection', (event) => reportAppError('promise', event.reason));

  window.fetch = async (input, init) => {
    const session = sessionId;
    if (!session) return nativeFetch(input, init);
    const started = performance.now();
    const place = getAppErrorArea(location.pathname);
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    try {
      const response = await nativeFetch(input, init);
      if (session === sessionId && response.status >= 400) reportRequestFailure('fetch', url, method, started, place, response.status);
      return response;
    } catch (error) {
      if (session === sessionId && !(error instanceof Error && error.name === 'AbortError')) {
        reportRequestFailure('fetch', url, method, started, place, undefined, error instanceof Error && error.name === 'TimeoutError');
      }
      throw error;
    }
  };
  window.setInterval(() => { void flushErrors(); }, 5000);
  window.addEventListener('online', () => { void flushErrors(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushErrors();
  });
}
