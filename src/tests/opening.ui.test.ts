import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { preview, type PreviewServer } from 'vite';

let server: PreviewServer;
let browser: Browser;
let origin: string;
const viewport = { width: 390, height: 844 };
const opening = '.serkle-k-opening';

before(async () => {
  server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  const address = server.httpServer.address();
  assert(address && typeof address === 'object');
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-proxy-server'] });
});

after(async () => {
  await browser?.close();
  await new Promise<void>((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve()));
});

async function launch(options: Parameters<Browser['newContext']>[0] = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', ...options });
  await context.route('**/*', (route) => route.request().url().startsWith(origin)
    ? route.continue() : route.abort());
  return context;
}

async function observeTimeline(page: Page) {
  await page.addInitScript(() => {
    const times: { motion?: number; hold?: number; exit?: number; white?: string; stage?: DOMRectJSON } = {};
    (window as Window & { openingTimes?: typeof times }).openingTimes = times;
    const observer = new MutationObserver(() => {
      const splash = document.querySelector('.serkle-k-opening');
      if (!splash) return;
      const moving = splash.querySelector<HTMLImageElement>('.serkle-k-frame[src^="blob:"]');
      if (moving && times.motion === undefined && !moving.complete) {
        moving.addEventListener('load', () => { times.motion = performance.now(); }, { once: true });
      } else if (moving && times.motion === undefined && moving.naturalWidth) {
        times.motion = performance.now();
      }
      if (splash.querySelector('.serkle-k-word') && times.hold === undefined) {
        times.hold = performance.now();
        times.white = getComputedStyle(splash).backgroundColor;
        times.stage = splash.querySelector('.serkle-k-stage')?.getBoundingClientRect().toJSON();
      }
      if (splash.classList.contains('is-exiting')) times.exit ??= performance.now();
    });
    observer.observe(document, { childList: true, attributes: true, subtree: true, attributeFilter: ['src', 'class'] });
  });
}

async function start(page: Page) {
  await observeTimeline(page);
  await page.goto(`${origin}/login`, { waitUntil: 'commit' });
}

async function expectApp(page: Page) {
  await expect(page.locator(opening)).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.serkle-app-layer')).toHaveClass(/is-visible/);
}

test('fast cold launch shows the snow pattern before React paints and crossfades once after the wordmark hold', async () => {
  const context = await launch({ colorScheme: 'dark' });
  try {
    await context.addInitScript(() => localStorage.setItem('theme', 'dark'));
    const page = await context.newPage();
    const html = await readFile('dist/index.html', 'utf8');
    const entry = html.match(/<script\b[^>]+\bsrc="([^"]+)"/)?.[1];
    assert(entry);
    let unblock = () => {};
    const gate = new Promise<void>((resolve) => { unblock = resolve; });
    await page.route(`${origin}${entry}`, async (route) => { await gate; await route.continue(); });
    await start(page);
    try {
      await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect(page.locator('html')).toHaveCSS('background-image', /serkle-snow-pattern\.png/);
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#FFFFFF');
    } finally {
      unblock();
    }
    const splash = page.locator(opening);
    await expect(splash).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(splash).toHaveCSS('background-image', /serkle-snow-pattern\.png/);
    const stage = await splash.locator('.serkle-k-stage').boundingBox();
    await expectApp(page);
    const times = await page.evaluate(() => (window as Window & { openingTimes: {
      motion: number; hold: number; exit: number; white: string; stage: DOMRectJSON;
    } }).openingTimes);
    assert(stage);
    assert.equal(times.white, 'rgb(255, 255, 255)');
    assert.equal(times.stage.width, stage.width);
    assert.equal(times.stage.y, stage.y);
    assert.ok(Math.abs(times.hold - times.motion - 1220) < 100, JSON.stringify(times));
    assert.ok(Math.abs(times.exit - times.motion - 1550) < 110, JSON.stringify(times));
    await expect(page.locator('html')).not.toHaveClass(/serkle-launching/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#713A20');
    const session = await context.newCDPSession(page);
    await session.send('Page.setWebLifecycleState', { state: 'frozen' });
    await session.send('Page.setWebLifecycleState', { state: 'active' });
    await expectApp(page);
    await page.getByRole('button', { name: 'Sign up' }).click();
    await expect(page).toHaveURL(/\/signup/);
    await expect(page.locator(opening)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('slow route holds the wordmark and shows the existing loading cue', async () => {
  const context = await launch({ viewport: { width: 720, height: 1280 } });
  try {
    const page = await context.newPage();
    let unblock = () => {};
    const gate = new Promise<void>((resolve) => { unblock = resolve; });
    await page.route('**/assets/Login-*.js', async (route) => { await gate; await route.continue(); });
    await start(page);
    const splash = page.locator(opening);
    try {
      await expect(splash.locator('.serkle-k-word')).toBeVisible();
      await expect(splash.locator('.serkle-k-wait')).toHaveCSS('opacity', '1');
      await expect(splash).not.toHaveClass(/is-exiting/);
      const word = await splash.locator('.serkle-k-word').boundingBox();
      assert(word && Math.abs(word.width - 363) < 2);
    } finally {
      unblock();
    }
    await expectApp(page);
  } finally {
    await context.close();
  }
});

test('a stalled route releases the opening at the eight-second fallback', async () => {
  const context = await launch();
  try {
    const page = await context.newPage();
    let unblock = () => {};
    const gate = new Promise<void>((resolve) => { unblock = resolve; });
    await page.route('**/assets/Login-*.js', async (route) => { await gate; await route.continue(); });
    const fallback = page.waitForEvent('console', {
      predicate: (message) => message.text().includes('Startup readiness timed out'),
      timeout: 13_000,
    });
    try {
      await start(page);
      await expect(page.locator(`${opening} .serkle-k-word`)).toBeVisible();
      await fallback;
      await expectApp(page);
    } finally {
      unblock();
    }
  } finally {
    await context.close();
  }
});

test('reduced motion shows the static wordmark and skips the WebP request', async () => {
  const context = await launch({ reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const motionRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/serkle-k-opening.webp')) motionRequests.push(request.url());
    });
    await start(page);
    const splash = page.locator(opening);
    await expect(splash).toHaveClass(/is-reduced-motion/);
    await expect(splash.locator('.serkle-k-word')).toBeVisible();
    await expect(splash).toHaveCSS('transition-duration', '0.18s');
    await expectApp(page);
    assert.deepEqual(motionRequests, []);
  } finally {
    await context.close();
  }
});

test('an installed service worker supplies the full opening on an offline cold launch', async () => {
  const context: BrowserContext = await launch({ serviceWorkers: 'allow' });
  try {
    const online = await context.newPage();
    await online.goto(`${origin}/login`);
    await online.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => online.evaluate(async () => Boolean(await caches.match('/opening/serkle-k-opening.webp', { ignoreSearch: true })))).toBe(true);
    await expect.poll(() => online.evaluate(async () => Boolean(await caches.match('/opening/serkle-snow-pattern.png', { ignoreSearch: true })))).toBe(true);
    await online.close();
    await context.setOffline(true);
    const offline = await context.newPage();
    await start(offline);
    await expect(offline.locator(`${opening} img[src^="blob:"]`)).toBeVisible();
    await expectApp(offline);
    const times = await offline.evaluate(() => (window as Window & {
      openingTimes: { motion?: number; hold?: number; exit?: number };
    }).openingTimes);
    assert(times?.motion !== undefined && times.hold !== undefined && times.exit !== undefined);
    assert.ok(Math.abs(times.hold - times.motion - 1220) < 100, JSON.stringify(times));
  } finally {
    await context.close();
  }
});
