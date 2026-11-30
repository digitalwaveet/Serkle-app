import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, expect, type Browser } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

let server: ViteDevServer;
let browser: Browser;
let base: string;

const fixture = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { MemoryRouter, Route, Routes } from 'react-router-dom';
  import { ThemeProvider } from '/src/contexts/ThemeContext.tsx';
  import AdminRoute from '/src/components/AdminRoute.tsx';
  import AdminLayout from '/src/pages/admin/AdminLayout.tsx';
  import AdminDashboard from '/src/pages/admin/AdminDashboard.tsx';
  import AdminPlatformHealth from '/src/pages/admin/AdminPlatformHealth.tsx';
  import AdminAppErrors from '/src/pages/admin/AdminAppErrors.tsx';
  import AdminWalletOperations from '/src/pages/admin/AdminWalletOperations.tsx';
  import '/src/index.css';

  document.title = 'Serkle admin test fixture';
  const h = React.createElement;
  const query = new URLSearchParams(location.search);
  createRoot(document.getElementById('root')).render(
    h(QueryClientProvider, { client: new QueryClient() },
      h(ThemeProvider, {},
        h(MemoryRouter, { initialEntries: [query.get('path') || '/admin/dashboard'] },
          h(Routes, {},
            h(Route, { path: '/admin', element: h(AdminRoute, {}, h(AdminLayout)) },
              h(Route, { path: 'dashboard', element: h(AdminDashboard) }),
              h(Route, { path: 'platform-health', element: h(AdminPlatformHealth) }),
              h(Route, { path: 'app-errors', element: h(AdminAppErrors) }),
              h(Route, { path: 'wallet', element: h(AdminWalletOperations) })
            ),
            h(Route, { path: '/login', element: h('h1', {}, 'Sign in') })
          )
        )
      )
    )
  );
`;

const userContext = `
  import { useEffect, useState } from 'react';
  const initial = new URLSearchParams(location.search).get('account') || 'admin';
  export function useUser() {
    const [account, setAccount] = useState(initial);
    useEffect(() => {
      const update = (event) => setAccount(event.detail);
      window.addEventListener('fixture-account', update);
      return () => window.removeEventListener('fixture-account', update);
    }, []);
    return { isSessionReady: true, session: account === 'anonymous' ? null : { user: { id: account } } };
  }
`;

const client = `
  const query = new URLSearchParams(location.search);
  let attempts = 0;
  let activeMode = 'test';
  let withdrawalChecked = false;
  let latestReview = null;
  let healthRuns = 0;
  const counts = Object.fromEntries([
    'profiles', 'banned_profiles', 'posts', 'videos', 'stories', 'comments', 'messages',
    'circles', 'questions', 'orders', 'live_streams', 'pending_reports', 'pending_appeals',
    'pending_reviews', 'open_disputes', 'active_sos',
  ].map(key => [key, key === 'pending_reports' ? 6 : 0]));
  export const supabase = {
    channel() {
      let receive;
      return {
        on(_type, _filter, callback) { receive = callback; return this; },
        subscribe(callback) { queueMicrotask(() => callback('SUBSCRIBED')); return this; },
        async send({ payload }) { receive({ payload }); return 'ok'; },
      };
    },
    async removeChannel() {},
    from() {
      let account;
      return {
        select() { return this; },
        eq(column, value) { account = value; return this; },
        in() { return this; },
        async abortSignal() {
          if (account === 'retry' && ++attempts === 1) return { error: new Error('Role check temporarily unavailable') };
          const role = { admin: 'admin', retry: 'admin', super: 'super_admin' }[account];
          return { data: role ? [{ role }] : [], error: null };
        },
      };
    },
    rpc(name, args) {
      if (name === 'send_wallet_payment_review') {
        latestReview = { message: args._message, reason: args._reason, created_at: '2026-11-27T11:35:00Z' };
        return Promise.resolve({ data: { sent_at: latestReview.created_at } });
      }
      return { async abortSignal() {
        if (name === 'get_admin_app_errors_with_context') {
          const entry = {
            id: 1, account_id: '0e965425-6676-41d7-999d-5b8408529357',
            session_id: '2b23efb2-6992-4aa4-87d6-a3c8053b6c26',
            received_at: '2026-11-27T11:35:00Z', source: 'fetch', code: 'http_error',
            screen: 'publish', browser: 'Safari', endpoint: 'storage', method: 'PUT', http_status: 503, duration_ms: 380,
            account_name: 'Test Member', account_username: 'testmember',
            context: { device_id: '8fd73473-f287-420a-bb56-f00e13a56b05', device_type: 'Phone',
              os: 'iOS', os_version: '18.3', model: 'iPhone', browser_version: '18.3',
              area: 'Publishing', route: '/create/:type', runtime: 'Installed web app', viewport: '390x844',
              operation: 'Signed media upload', online: true, app_uptime_ms: 92000 },
          };
          const unmatched = args._source === 'console' ||
            (args._session && args._session !== entry.session_id) ||
            (args._device && (args._device !== entry.context.device_id || args._account !== entry.account_id));
          return { data: unmatched ? [] : [entry] };
        }
        if (name === 'get_admin_coin_holdings') {
          if (query.has('holdings-error')) return { error: new Error('Holdings unavailable') };
          const holders = Array.from({length: 12}, (_, i) => ({
            user_id: 'holder-' + (i + 1), balance: 1000 - i * 10, name: 'Wallet user ' + (i + 1), username: 'walletuser' + (i + 1),
          }));
          const start = args._before_user_id ? holders.findIndex(holder => holder.user_id === args._before_user_id) + 1 : 0;
          return { data: {
            checked_at: '2026-11-27T11:35:00Z', summary: { circulating_coins: '11340', holders: '12' },
            items: holders.slice(start, start + args._limit + 1),
          } };
        }
        if (name === 'get_admin_coin_holder_activity') return { data: {
          user_id: args._user_id, balance: 65, total_earned: 65, total_spent: 0, baseline: null,
          integrity: { status: 'balanced', expectedBalance: 65 },
          items: [{ sequence: '2', created_at: '2026-11-28T14:04:49Z', amount: 10, type: 'topup',
            description: 'Verified Chapa top-up', balance_after: 65, payment_ref: 'serkle-paid' },
          { sequence: '1', created_at: '2026-11-28T10:19:30Z', amount: 50, type: 'tip_received',
            description: 'Star gift on comment', balance_after: 55, sender_username: 'tipper' }],
        } };
        if (name === 'get_admin_payment_diagnostics') return { data: {
          status: 'pending', mode: 'live', kind: 'topup', checkout_state: 'ready', checkout_return_seen_at: null,
          verified_at: null, provider_reference: null, last_error_code: 'provider_timeout', review_code: null,
          events: [], latest_review: latestReview,
        } };
        if (name === 'get_admin_wallet_operations') {
          const live = args._mode === 'live';
          const tx = live ? 'serkle-live-fixture' : 'serkle-test-fixture';
          const matches = !args._reference || args._reference === tx;
          return { data: {
            checked_at: '2026-11-27T11:30:00Z', summary: { pending: live ? 1 : 0, failed: live ? 0 : 1, due: 0 },
            latest_run: live ? { started_at: '2026-11-27T11:28:00Z', completed_at: '2026-11-27T11:29:00Z', checked: 1, errors: 0 } : null,
            items: matches && (!args._kind || args._kind === 'all' || args._kind === (live ? 'withdrawal' : 'topup')) ? [{ id: 'one', tx_ref: tx, kind: live ? 'withdrawal' : 'topup', status: live ? (withdrawalChecked ? 'succeeded' : 'pending') : 'failed', amount: 500,
              currency: 'ETB', created_at: '2026-11-27T11:30:00Z', attempts: 1, has_check_error: !live, review_sent_at: latestReview?.created_at }] : [],
          } };
        }
        if (query.has('snapshot-error')) return { error: new Error('Snapshot unavailable') };
        return { data: {
          checked_at: '2026-11-27T11:30:00Z', counts,
          signups: Array.from({ length: 7 }, (_, index) => ({ day: '2026-11-' + (21 + index), count: index })),
        } };
      } };
    },
    functions: { async invoke(name, { body } = {}) {
      if (name === 'admin-platform-health') {
        const run = ++healthRuns;
        if (run > 1) return { error: new Error('Health backend timed out') };
        const result = (status, detail) => ({ status, detail, checkedAt: Date.now(), elapsedMs: 5 });
        return { data: {
          storage: result('Passed', 'Public test file returned data.'),
          edge: result('Passed', 'Edge Function responded.'),
          messaging: result('Limited', 'SMTP responded.'),
          push: result('Limited', 'Delivery was not verified.'),
          payments: result('Limited', 'Chapa API accepted the bank-list request.'),
          location: result('Passed', 'Geocoder is healthy.'),
        } };
      }
      if (name === 'get-mapbox-token') return { error: new Error('Mapbox unavailable') };
      if (name !== 'chapa-admin') throw new Error('Unexpected function');
      if (body.action === 'check_withdrawal') {
        withdrawalChecked = true;
        return { data: { reference: body.reference, status: 'succeeded' } };
      }
      if (body.action === 'check_payment') return { data: { reference: body.reference, status: 'pending' } };
      if (body.action === 'set_mode') activeMode = body.mode;
      return { data: { activeMode, availableModes: ['live', 'test'] } };
    } },
    auth: { async getUser() { return { data: { user: { id: query.get('account') || 'admin' } } }; } },
  };
`;

before(async () => {
  server = await createServer({
    configFile: false,
    cacheDir: 'node_modules/.vite-admin-operations-ui',
    resolve: { alias: { '@': fileURLToPath(new URL('../', import.meta.url)) } },
    optimizeDeps: {
      entries: ['src/components/AdminRoute.tsx', 'src/pages/admin/Admin{Layout,Dashboard,PlatformHealth,AppErrors,WalletOperations}.tsx', 'src/lib/appErrorTracking.ts'],
      include: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom/client', 'react-router-dom', '@tanstack/react-query', '@capacitor/core', '@capacitor/app'],
    },
    server: { host: '127.0.0.1', port: 8898, strictPort: true, hmr: false, watch: null },
    plugins: [{
      name: 'admin-operations-fixture',
      enforce: 'pre',
      transform(code, id) {
        if (id.replace(/\\/g, '/').endsWith('/src/lib/appErrorTracking.ts')) {
          return code.replace('import.meta.env?.PROD', 'true');
        }
      },
      resolveId(id) {
        const path = id.replace(/\\/g, '/');
        if (path === '/admin-operations-fixture.js') return '\0admin-operations-fixture';
        if (path.endsWith('/contexts/UserContext') || path.endsWith('/contexts/UserContext.tsx')) return '\0admin-operations-user';
        if (path.endsWith('/integrations/supabase/client')) return '\0admin-operations-client';
      },
      load(id) {
        if (id === '\0admin-operations-fixture') return fixture;
        if (id === '\0admin-operations-user') return userContext;
        if (id === '\0admin-operations-client') return client;
      },
      configureServer(vite) {
        vite.middlewares.use((request, response, next) => {
          if (request.url?.split('?')[0] !== '/admin-operations-test') return next();
          response.setHeader('Content-Type', 'text/html');
          response.end('<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/admin-operations-fixture.js"></script></body></html>');
        });
      },
    }],
  });
  await server.listen();
  const address = server.httpServer?.address();
  assert(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-proxy-server'] });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function adminPage(query: string) {
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  await page.addInitScript(() => { Object.defineProperty(window, 'RTCPeerConnection', { value: undefined }); });
  await page.route('**/*', (route) => route.request().url().startsWith(`${base}/`) ? route.continue() : route.abort());
  page.on('pageerror', (error) => process.stderr.write(`${error.message}\n`));
  await page.goto(`${base}/admin-operations-test?${query}`, { waitUntil: 'commit' });
  return page;
}

test('role check retries, renders verified counts on mobile and drops access after switching accounts', async () => {
  const page = await adminPage('account=retry');
  try {
    await expect(page.getByRole('heading', { name: 'Could not verify admin access' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Operations dashboard' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('link', { name: /6 Pending reports/ })).toBeVisible({ timeout: 15_000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-account', { detail: 'member' })));
    await expect(page.getByRole('heading', { name: 'Admin access required' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Pending reports/ })).toHaveCount(0);
  } finally {
    await page.context().close();
  }
});

test('health shows live service results and reruns probes despite a failed database snapshot', async () => {
  const page = await adminPage('account=super&path=/admin/platform-health&snapshot-error');
  try {
    await expect(page.getByRole('heading', { name: 'Platform health' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('listitem').filter({ hasText: 'Admin database request' })).toContainText('Unavailable');
    await expect(page.getByRole('listitem').filter({ hasText: 'Authentication session' })).toContainText('Passed');
    const row = (label: string) => page.getByRole('listitem').filter({ hasText: label });
    await expect(row('Realtime updates')).toContainText('Passed');
    await expect(row('Storage and media')).toContainText('Passed');
    await expect(row('Edge Functions')).toContainText('Passed');
    await expect(row('Email and SMS delivery')).toContainText('Limited');
    await expect(row('Push delivery')).toContainText('Limited');
    await expect(row('Payment provider and webhooks')).toContainText('Chapa API accepted the bank-list request.');
    await expect(row('Maps and location services')).toContainText('Limited');
    await expect(row('Live video delivery')).toContainText('Limited');
    await expect(row('Storage and media').locator('time')).toBeVisible();
    await page.getByRole('button', { name: 'Run checks', exact: true }).click();
    await expect(row('Edge Functions')).toContainText('Unavailable');
    await expect(row('Realtime updates')).toContainText('Passed');
  } finally {
    await page.context().close();
  }
});

test('app errors filters reports and opens account and session context', async () => {
  const page = await adminPage('account=admin&path=/admin/app-errors');
  try {
    await page.getByRole('button', { name: /HTTP error 503/ }).click({ timeout: 30_000 });
    const dialog = page.getByRole('dialog', { name: 'HTTP error 503' });
    await expect(dialog.getByText('storage')).toBeVisible();
    await expect(dialog.getByText('380 ms')).toBeVisible();
    await expect(dialog.getByText('Test Member · @testmember')).toBeVisible();
    await expect(dialog.getByText('iOS 18.3')).toBeVisible();
    await expect(dialog.getByText('Installed web app')).toBeVisible();
    await expect(dialog.getByText('/create/:type')).toBeVisible();
    await expect(dialog.getByText('Signed media upload')).toBeVisible();
    await expect(dialog.getByText('1m 32s')).toBeVisible();
    await dialog.getByRole('button', { name: 'Errors from this device' }).click();
    await expect(page.getByRole('button', { name: 'Clear device filter' })).toBeVisible();
    await page.getByRole('button', { name: /HTTP error 503/ }).click();
    await dialog.getByRole('button', { name: 'Errors from this session' }).click();
    await expect(page.getByRole('button', { name: 'Clear session filter' })).toBeVisible();
    await page.getByRole('button', { name: 'Console', exact: true }).click();
    await expect(page.getByText('No errors match these filters.')).toBeVisible();
  } finally {
    await page.context().close();
  }
});

test('native collector batches console and HTTP failures without raw user data', async () => {
  const page = await adminPage('account=admin');
  try {
    let resolveReport: (report: unknown) => void;
    const report = new Promise<unknown>((resolve) => { resolveReport = resolve; });
    await page.route('**/rest/v1/rpc/report_app_errors', async (route) => {
      resolveReport(route.request().postDataJSON());
      await route.fulfill({ status: 204 });
    });
    await page.route('**/functions/v1/chapa-verify?*', (route) => route.fulfill({ status: 502, body: 'private response' }));
    await page.evaluate(async (moduleUrl) => {
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (Linux; Android 15; Test Device) Chrome/129.0.0.0 Mobile Safari/537.36',
      });
      Object.defineProperty(navigator, 'userAgentData', {
        value: { mobile: true, getHighEntropyValues: async () => ({ model: 'Test Device', platformVersion: '15.0.0' }) },
      });
      history.replaceState(null, '', '/circle/private-id/post/private-post?key=private-query');
      const tracking = await import(moduleUrl);
      tracking.configureAppErrorTracking(location.origin, 'test-publishable-key');
      tracking.setAppErrorAccount('test-account', 'test-access-token');
      console.error('private console message', { nested: 'private console object' });
      const response = fetch('/functions/v1/chapa-verify?secret=private-query', {
        method: 'POST',
        body: 'private request',
      });
      history.replaceState(null, '', '/messages');
      await response;
      window.dispatchEvent(new Event('online'));
    }, '/src/lib/appErrorTracking.ts');
    const batch = await Promise.race([
      report,
      page.waitForTimeout(6000).then(() => { throw new Error('No diagnostic batch was submitted'); }),
    ]) as { _session: string; _events: Array<Record<string, unknown> & { context: Record<string, unknown> }> };
    assert.match(batch._session, /^[\da-f-]{36}$/i);
    assert.equal(batch._events.some((event) => event.source === 'console' && event.code === 'app_error'), true);
    assert.equal(batch._events.some((event) => event.source === 'fetch' && event.endpoint === 'checkout' &&
      event.method === 'POST' && event.http_status === 502), true);
    const requestContext = batch._events.find((event) => event.source === 'fetch')?.context;
    assert.equal(requestContext?.area, 'Circle post');
    assert.equal(requestContext?.route, '/circle/:id/post/:id');
    assert.equal(requestContext?.operation, 'Verify checkout');
    assert.equal(requestContext?.os, 'Android');
    assert.equal(requestContext?.browser_version, '129.0.0.0');
    assert.equal(requestContext?.model, 'Test Device');
    assert.equal(requestContext?.device_id, await page.evaluate(() => localStorage.getItem('serkle-diagnostics-device:test-account')));
    assert.doesNotMatch(JSON.stringify(batch), /private|test-access-token|test-account/);
  } finally {
    await page.context().close();
  }
});

test('mobile navigation searches workspace pages and closes after opening a destination', async () => {
  const page = await adminPage('account=super');
  try {
    await expect(page.getByRole('heading', { name: 'Operations dashboard' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Open admin navigation' }).click();
    const drawer = page.getByRole('dialog', { name: 'Admin navigation' });
    await drawer.getByRole('textbox', { name: 'Find an admin page' }).fill('health');
    await expect(drawer.getByRole('link', { name: 'Users', exact: true })).toHaveCount(0);
    await drawer.getByRole('link', { name: 'Platform health', exact: true }).click();
    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Platform health' })).toBeVisible();
  } finally {
    await page.context().close();
  }
});

test('wallet support filters live and test receipts and keeps financial details behind the super-admin state', async () => {
  const denied = await adminPage('account=admin&path=/admin/wallet');
  try {
    await expect(denied.getByText('Payment monitoring is available to super admins.')).toBeVisible({ timeout: 30_000 });
    await expect(denied.getByText('serkle-live-fixture')).toHaveCount(0);
  } finally {
    await denied.context().close();
  }

  const page = await adminPage('account=super&path=/admin/wallet');
  try {
    await expect(page.getByText('serkle-live-fixture')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Test payments' }).click();
    await expect(page.getByText('serkle-live-fixture')).toHaveCount(0);
    await page.getByText('serkle-test-fixture').click();
    await expect(page.getByText('Test payments do not create spendable coins.')).toBeVisible();
    await page.getByRole('textbox', { name: 'Exact transaction reference' }).fill('wrong-reference');
    await page.getByRole('button', { name: 'Search payments' }).click();
    await expect(page.getByText('No payments match these filters.')).toBeVisible();
  } finally {
    await page.context().close();
  }
});

test('a mode change requires confirmation and withdrawal checks refresh the recorded outcome', async () => {
  const page = await adminPage('account=super&path=/admin/wallet');
  try {
    await page.getByRole('button', { name: 'Use live mode' }).click({ timeout: 30_000 });
    const dialog = page.getByRole('dialog', { name: 'Switch to live mode?' });
    await expect(dialog.getByText(/will use real money/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Use live mode' })).toBeEnabled();
    await page.getByRole('button', { name: 'Use live mode' }).click();
    await dialog.getByRole('button', { name: 'Confirm mode change' }).click();
    await expect(page.getByRole('button', { name: 'Use live mode' })).toBeDisabled();
    await page.getByText('serkle-live-fixture').click();
    await page.getByRole('button', { name: 'Check withdrawal status' }).click();
    await expect(page.getByText('Succeeded', { exact: true })).toBeVisible();
  } finally {
    await page.context().close();
  }
});

test('payment review shows evidence, checks Chapa, and explicitly sends the edited message', async () => {
  const page = await adminPage('account=super&path=/admin/wallet');
  try {
    await page.getByText('serkle-live-fixture').click({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Review payment' }).click();
    const dialog = page.getByRole('dialog', { name: 'Review Chapa payment' });
    await expect(dialog).toContainText('Request to Chapa timed out');
    await expect(dialog).toContainText('No visit recorded');
    await dialog.getByRole('button', { name: 'Check with Chapa' }).click();
    await dialog.getByRole('button', { name: 'Write review message' }).click();
    await expect(dialog.getByRole('combobox', { name: 'Reason' })).toContainText('Request to Chapa timed out');
    const note = 'The confirmation request timed out. Please keep your receipt.';
    await dialog.getByRole('textbox', { name: 'Message to the user' }).fill(note);
    await dialog.getByRole('button', { name: 'Send review message' }).click();
    await expect(dialog.getByRole('region', { name: 'Last review sent' })).toContainText(note);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText('Review message sent', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review payment' })).toBeFocused();
  } finally { await page.context().close(); }
});

test('wallet operations shows live coin circulation and pages through the highest balances', async () => {
  const page = await adminPage('account=super&path=/admin/wallet');
  try {
    await page.setViewportSize({ width: 320, height: 760 });
    const section = page.getByRole('region', { name: 'Coin circulation' });
    const list = section.getByRole('list', { name: 'Coin holders ranked by balance' });
    await expect(section.getByText('11,340', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(section.getByText('12', { exact: true })).toBeVisible();
    await expect(list.getByRole('listitem')).toHaveCount(10);
    await expect(list.getByRole('listitem').first()).toContainText('Wallet user 1');
    await expect(list.getByRole('listitem').first()).toContainText('1,000 coins');
    await section.getByRole('button', { name: 'Next' }).click();
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list.getByRole('listitem').first()).toContainText('Wallet user 11');
    const holder = list.getByRole('button', { name: /Wallet user 11/ });
    await holder.click();
    const wallet = page.getByRole('dialog', { name: 'Wallet activity' });
    await expect(wallet.getByText('Wallet user 11 · @walletuser11')).toBeVisible();
    await expect(wallet.getByText('Star gift on comment')).toBeVisible();
    await expect(wallet.getByText('From @tipper')).toBeVisible();
    await expect(wallet.getByText('Chapa reference serkle-paid')).toBeVisible();
    await expect(wallet.getByText('Wallet and ledger balance agree.')).toBeVisible();
    assert.equal(await wallet.evaluate(element => element.scrollWidth <= element.clientWidth), true);
    await page.keyboard.press('Escape');
    await expect(holder).toBeFocused();
    await expect(section.getByRole('button', { name: 'Next' })).toBeDisabled();
    await page.getByRole('button', { name: 'Test payments' }).click();
    await expect(section.getByText('11,340', { exact: true })).toBeVisible();
    await section.getByRole('button', { name: 'Refresh holdings' }).click();
    await expect(list.getByRole('listitem')).toHaveCount(10);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally { await page.context().close(); }
});
