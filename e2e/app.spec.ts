import { expect, test, type Cookie, type Page, type Request } from '@playwright/test';
import fs from 'node:fs';

/**
 * SubsTracker v4 browser E2E — runs against a real `wrangler dev` worker on
 * 127.0.0.1:8788 serving the built ./dist SPA, the real API and a fresh local
 * D1 database (`.wrangler/e2e-<port>`). See playwright.config.ts + scripts/e2e-server.mjs.
 *
 * The suite is an ordered, single-worker (workers: 1) journey through the app:
 *   A. first-run setup (Chinese default -> EN -> ZH -> EN, admin creation, empty Overview)
 *   B. centered New-subscription modal (validation, fields, create)
 *   C. table search/status/category filters, sort, row click edit, quick renew,
 *      payment history + remove, Escape/backdrop close + focus restore, hold-to-delete
 *   D. command menu (Ctrl/Cmd+K, run New subscription, Escape), G-shortcuts, N, live system theme
 *   E. Analytics, Logs, Settings, centered channel dialog (save + graceful test error),
 *      JSON backup download, invalid restore JSON toast
 *   F. full Chinese UI (nav, overview, modal, table, date picker, pages, persistence, back to EN)
 *   G. mobile 390x844 (bottom nav, stacked card table, no horizontal overflow,
 *      fullscreen modal, create/close)
 *   H. auth (sign out, wrong password EN + ZH, old session cookie revoked, login, reload)
 *   I. channel secret autofill opt-out, clearSecrets on Send test, secret cleanup
 *   J. UI regressions: in-flow accordion, keyboard-safe confirm Dialog, mobile Logs tabs
 *
 * Tests B–J are independent enough to be retried individually (each starts by
 * signing in through the API if the browser context has no valid session) and
 * clean up the records they create. The DB is fresh for every full run.
 */

const BASE_URL = process.env.E2E_BASE_URL || `http://127.0.0.1:${process.env.E2E_PORT || 8788}`;

const ADMIN = { username: 'admin', password: 'E2ePassw0rd!' };
const SESSION_COOKIE = 'substracker_session';
const SETUP_HEADING_EN = 'Initialize workspace';
const SETUP_HEADING_ZH = '初始化工作区';
const OVERVIEW_HEADING_EN = 'Overview & Subscriptions';
const OVERVIEW_HEADING_ZH = '订阅总览';

/** Session cookies captured after setup/login and reused by the authenticated tests. */
let sessionCookies: Cookie[] = [];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Add `offsetDays` to a YYYY-MM-DD civil date (timezone-safe, UTC math on the date only). */
function addDaysYmd(ymd: string, offsetDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

type ApiSubscription = {
  id: string;
  name: string;
  category: string;
  status: string;
  nextBillingDate: string;
  amount: number | null;
  currency: string;
  intervalValue: number;
  intervalUnit: string;
  renewalPolicy: string;
};

async function apiListSubscriptions(page: Page): Promise<ApiSubscription[]> {
  const res = await page.request.get(`${BASE_URL}/api/subscriptions`);
  expect(res.status(), `GET /api/subscriptions -> ${res.status()}`).toBe(200);
  return ((await res.json()) as { items: ApiSubscription[] }).items;
}

async function apiDashboardToday(page: Page): Promise<string> {
  const res = await page.request.get(`${BASE_URL}/api/dashboard`);
  expect(res.status(), `GET /api/dashboard -> ${res.status()}`).toBe(200);
  return ((await res.json()) as { today: string }).today;
}

async function deleteSubscriptionsByName(page: Page, names: string[]): Promise<void> {
  const wanted = new Set(names);
  const existing = await apiListSubscriptions(page);
  for (const sub of existing) {
    if (!wanted.has(sub.name)) continue;
    const res = await page.request.delete(`${BASE_URL}/api/subscriptions/${sub.id}`);
    expect(res.ok(), `DELETE subscription ${sub.name} -> ${res.status()}`).toBeTruthy();
  }
}

async function createSubscriptionApi(page: Page, input: Record<string, unknown>): Promise<void> {
  const res = await page.request.post(`${BASE_URL}/api/subscriptions`, { data: input });
  expect(res.status(), `POST /api/subscriptions -> ${res.status()} ${await res.text()}`).toBe(201);
}

const BASE_SUBS = {
  cloudflare: {
    name: 'Cloudflare Pro',
    category: 'Cloud & Hosting',
    status: 'active',
    renewalPolicy: 'manual_renew',
    calendarType: 'solar',
    intervalValue: 1,
    intervalUnit: 'month',
    amount: 25,
    currency: 'USD',
    reminderOffsetsDays: [7, 3, 1, 0],
  },
  streaming: {
    name: 'Streaming Plus',
    category: 'Media & Streaming',
    status: 'active',
    renewalPolicy: 'manual_renew',
    calendarType: 'solar',
    intervalValue: 1,
    intervalUnit: 'month',
    amount: 68,
    currency: 'CNY',
    reminderOffsetsDays: [7, 1],
  },
  paused: {
    name: 'Paused Tool',
    category: 'Productivity',
    status: 'paused',
    renewalPolicy: 'manual_renew',
    calendarType: 'solar',
    intervalValue: 1,
    intervalUnit: 'month',
    amount: 30,
    currency: 'CNY',
    reminderOffsetsDays: [3],
  },
} as const;

/**
 * Guarantee the two baseline subscriptions exist (used by tests that read the
 * table/pages rather than creating data themselves, so a retried test still works).
 */
async function ensureBaseSubscriptions(page: Page): Promise<void> {
  const today = await apiDashboardToday(page);
  const existing = await apiListSubscriptions(page);
  if (!existing.some((s) => s.name === BASE_SUBS.cloudflare.name)) {
    await createSubscriptionApi(page, { ...BASE_SUBS.cloudflare, nextBillingDate: today });
  }
  if (!existing.some((s) => s.name === BASE_SUBS.streaming.name)) {
    await createSubscriptionApi(page, {
      ...BASE_SUBS.streaming,
      nextBillingDate: addDaysYmd(today, -5),
    });
  }
}

/** Wait until the Overview page is rendered and its table has real data (rows or empty state). */
async function waitForData(page: Page): Promise<void> {
  await expect(page.getByTestId('new-subscription-btn')).toBeVisible();
  await expect(
    page
      .locator(
        'section[data-testid="subscriptions-section"] tbody tr[data-id], ' +
          'section[data-testid="subscriptions-section"] tbody tr.dt__empty',
      )
      .first(),
  ).toBeVisible();
  // Let menu/command-palette texture preparation and post-load renders settle so
  // keyboard shortcuts are not racing a rebuild.
  await page.waitForTimeout(450);
}

/** Sign in via the API in the current browser context (used for retries / missing session). */
async function signInViaApi(page: Page): Promise<void> {
  const res = await page.context().request.post(`${BASE_URL}/api/auth/login`, { data: ADMIN });
  expect(res.ok(), `API login failed: ${res.status()} ${await res.text()}`).toBeTruthy();
  sessionCookies = await page.context().cookies();
}

/** Open the Overview page with a valid session, reusing the captured cookie if it still works. */
async function gotoOverview(page: Page): Promise<void> {
  // Product default is Chinese. Most of this English-path suite opts into English explicitly
  // without overwriting a choice made inside a test (test F switches language and reloads).
  await page.addInitScript(() => {
    try {
      if (!localStorage.getItem('substracker_locale')) localStorage.setItem('substracker_locale', 'en');
    } catch {
      // ignore storage failures
    }
  });
  if (sessionCookies.length > 0) await page.context().addCookies(sessionCookies);
  await page.goto('/');
  const overviewBtn = page.getByTestId('new-subscription-btn');
  const loginInput = page.locator('input[autocomplete="username"]');
  await expect(
    page.locator('[data-testid="new-subscription-btn"], input[autocomplete="username"]').first(),
  ).toBeVisible();
  if (await loginInput.isVisible().catch(() => false)) {
    await signInViaApi(page);
    await page.goto('/');
  }
  await expect(overviewBtn).toBeVisible();
  await waitForData(page);
}

function sectionOf(page: Page) {
  return page.getByTestId('subscriptions-section');
}

/** Resolve the tabpanel controlled by the tab whose accessible name matches `name`. */
async function panelForTab(page: Page, name: RegExp) {
  const tab = page.getByRole('tab', { name });
  const controls = await tab.getAttribute('aria-controls');
  expect(controls, `tab ${name} should have aria-controls`).toBeTruthy();
  return page.locator(`[id="${controls}"]`);
}

// ---------------------------------------------------------------------------
// A. First-run setup on a fresh database
// ---------------------------------------------------------------------------

test.describe('fresh install', () => {
  test('A. default Chinese setup -> EN -> 中文 -> EN, create admin, land on empty Overview', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    const setupPassword = page.locator('input[autocomplete="new-password"]').first();
    const loginInput = page.locator('input[autocomplete="username"]');
    const overviewBtn = page.getByTestId('new-subscription-btn');
    await expect(
      page
        .locator(
          'input[autocomplete="new-password"], input[autocomplete="username"], [data-testid="new-subscription-btn"]',
        )
        .first(),
    ).toBeVisible();

    const freshSetup = await setupPassword.isVisible();
    const heading = page.getByRole('heading', { level: 1 });

    if (freshSetup) {
      // Chinese is the default regardless of the browser language (this context is en-US).
      expect(await page.evaluate(() => navigator.language)).toBe('en-US');
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
      await expect(page.locator('html')).toHaveAttribute('data-locale', 'zh');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(heading).toHaveText(SETUP_HEADING_ZH);
      const submitBtn = page.locator('button[type="submit"]');
      await expect(submitBtn).toHaveText('创建管理员并继续');
      await expect(page.locator('.st-auth-card')).toContainText('创建管理员账号与默认账单偏好');
      await expect(page.locator('.st-auth-card')).not.toContainText(SETUP_HEADING_EN);
      expect(await page.evaluate(() => localStorage.getItem('substracker_locale'))).toBeNull();

      // 中文 -> EN -> 中文 -> EN: heading, button and html/lang update; the choice is persisted.
      await page.locator('button[data-locale="en"]').click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.locator('html')).toHaveAttribute('data-locale', 'en');
      await expect(heading).toHaveText(SETUP_HEADING_EN);
      await expect(submitBtn).toHaveText('Create admin & continue');
      await expect(page.locator('.st-auth-card')).toContainText("No default password is pre-configured");
      expect(await page.evaluate(() => localStorage.getItem('substracker_locale'))).toBe('en');

      await page.locator('button[data-locale="zh"]').click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
      await expect(heading).toHaveText(SETUP_HEADING_ZH);
      await expect(submitBtn).toHaveText('创建管理员并继续');

      // Continue in English before creating the account.
      await page.locator('button[data-locale="en"]').click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(heading).toHaveText(SETUP_HEADING_EN);
      await expect(submitBtn).toHaveText('Create admin & continue');

      // Defaults detected from the browser context: Asia/Shanghai timezone + CNY currency.
      await expect(page.locator('.sel__trigger').filter({ hasText: 'Asia/Shanghai' })).toBeVisible();
      await expect(page.locator('.sel__trigger').filter({ hasText: 'CNY' })).toBeVisible();

      // Create the administrator.
      await loginInput.fill(ADMIN.username);
      const passwords = page.locator('input[autocomplete="new-password"]');
      await passwords.nth(0).fill(ADMIN.password);
      await passwords.nth(1).fill(ADMIN.password);
      await submitBtn.click();

      await expect(overviewBtn).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(heading).toHaveText(OVERVIEW_HEADING_EN);
      await expect(page.locator('.toast__title').filter({ hasText: 'Workspace initialized' })).toBeVisible();

      // Overview empty state on a brand-new workspace.
      await expect(sectionOf(page)).toContainText('No subscriptions yet');
      await expect(sectionOf(page)).toContainText('Click "New subscription" or press Ctrl/⌘ K');
      await expect(sectionOf(page).locator('tbody tr[data-id]')).toHaveCount(0);
    } else {
      // Retry path: a previous attempt already created the workspace — sign in instead.
      test.info().annotations.push({
        type: 'note',
        description: 'Workspace already initialized; signed in instead of re-running the setup form',
      });
      await page.locator('button[data-locale="en"]').click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await loginInput.fill(ADMIN.username);
      await page.locator('input[type="password"]').fill(ADMIN.password);
      await page.locator('button[type="submit"]').click();
      await expect(overviewBtn).toBeVisible({ timeout: 15_000 });
      await expect(heading).toHaveText(OVERVIEW_HEADING_EN);
    }

    await waitForData(page);
    sessionCookies = await context.cookies();
    expect(sessionCookies.find((c) => c.name === SESSION_COOKIE)?.value).toBeTruthy();

    // Production asset responses carry the hardened headers (CSP with external-only scripts,
    // clickjacking protection, no-store on API).
    const homeRes = await page.request.get('/');
    expect(homeRes.status()).toBe(200);
    expect(homeRes.headers()['content-security-policy']).toContain("script-src 'self'");
    expect(homeRes.headers()['content-security-policy']).not.toContain("'unsafe-eval'");
    expect(homeRes.headers()['x-frame-options']).toBe('DENY');
    expect(homeRes.headers()['x-content-type-options']).toBe('nosniff');
    expect(homeRes.headers()['referrer-policy']).toBe('no-referrer');
    expect(homeRes.headers()['strict-transport-security']).toBeUndefined(); // local http, not https
    const apiHealth = await page.request.get('/api/health');
    expect(apiHealth.headers()['x-frame-options']).toBe('DENY');
    expect(apiHealth.headers()['cache-control']).toBe('no-store');

    // Worker unreachable on initial load: keep a retry screen instead of showing the login form.
    await page.route('**/api/auth/session', (route) => route.abort());
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cannot reach the SubsTracker server');
    await page.unroute('**/api/auth/session');
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('new-subscription-btn')).toBeVisible({ timeout: 15_000 });
    await waitForData(page);
  });
});

// ---------------------------------------------------------------------------
// B–J. Authenticated app flow
// ---------------------------------------------------------------------------

test.describe('authenticated app', () => {
  test.beforeEach(async ({ page }) => {
    await gotoOverview(page);
  });

  test('B. new-subscription modal is centered, validates, and creates a subscription via UI', async ({
    page,
  }) => {
    await deleteSubscriptionsByName(page, [BASE_SUBS.cloudflare.name]);
    await page.reload();
    await waitForData(page);

    await page.getByTestId('new-subscription-btn').click();
    const dialog = page.getByTestId('subscription-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('open', '');
    await expect(dialog).toHaveRole('dialog');
    await expect(dialog.locator('.st-modal__title')).toHaveText('New subscription');

    // Centered modal (not a right-edge sheet): |centerX - viewport/2| <= 40,
    // with real margins on both sides on a 1440px desktop viewport.
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    const box = await dialog.boundingBox();
    expect(box, 'subscription dialog should have a bounding box').not.toBeNull();
    const centerX = box!.x + box!.width / 2;
    expect(Math.abs(centerX - viewport!.width / 2)).toBeLessThanOrEqual(40);
    expect(box!.x).toBeGreaterThan(40);
    expect(viewport!.width - (box!.x + box!.width)).toBeGreaterThan(40);
    expect(box!.width).toBeLessThanOrEqual(962);
    // The side-sheet layout would touch the right edge of the viewport.
    expect(box!.x + box!.width).toBeLessThan(viewport!.width - 40);

    const nameInput = dialog.locator('input[placeholder^="e.g. Cloudflare Pro"]');
    const amountInput = dialog.locator('input[placeholder="Optional"]');
    // Switches inside the advanced section carry an accessible name.
    const moreToggle = dialog.getByRole('button', { name: 'Advanced schedule, notes & history' });
    await moreToggle.click();
    await expect(dialog.getByRole('switch', { name: 'Pin to end of month' })).toBeVisible();
    await moreToggle.click();

    // Validation 1: empty name.
    await dialog.getByRole('button', { name: 'Create subscription' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Please fix the highlighted fields and try again.');
    await expect(dialog.getByText('Subscription name is required.')).toBeVisible();
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog).toBeVisible();

    // Validation 2: negative amount.
    await nameInput.fill(BASE_SUBS.cloudflare.name);
    await amountInput.fill('-5');
    await dialog.getByRole('button', { name: 'Create subscription' }).click();
    await expect(dialog.getByText('Amount must be a non-negative number or blank.')).toBeVisible();
    await expect(amountInput).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');

    // Fill the rest: amount 25, USD, category Cloud & Hosting; cycle + policy defaults.
    await amountInput.fill('25');
    const modalBody = dialog.locator('.st-modal__body');
    const maxScrollDuring = async (action: () => Promise<void>): Promise<number> => {
      await page.evaluate(() => {
        const body = document.querySelector('.st-modal__body');
        if (!(body instanceof HTMLElement)) throw new Error('missing modal body');
        const state = window as Window & { __modalScrollMax?: number };
        state.__modalScrollMax = body.scrollHeight;
        const until = performance.now() + 400;
        const tick = () => {
          state.__modalScrollMax = Math.max(state.__modalScrollMax ?? 0, body.scrollHeight);
          if (performance.now() < until) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await action();
      await page.waitForTimeout(450);
      return page.evaluate(
        () => (window as Window & { __modalScrollMax?: number }).__modalScrollMax ?? -1,
      );
    };
    const baseScroll = await modalBody.evaluate((el) => el.scrollHeight);

    const currencyTrigger = dialog.locator('.sel__trigger').first();
    await expect(currencyTrigger).toContainText('CNY');
    expect(
      await maxScrollDuring(async () => {
        await currencyTrigger.click();
      }),
    ).toBe(baseScroll);
    await expect(dialog.locator('.sel[data-cloth]')).toHaveCount(0);
    await dialog.getByRole('option', { name: 'USD', exact: true }).click();
    await expect(currencyTrigger).toContainText('USD');

    // Opening the category combobox must not grow the modal's scrollable area (the old WebGL
    // cloth stage overhung by ~20px, which showed a scrollbar and shifted the layout).
    const categoryInput = dialog.locator('input[placeholder="Select or type a category…"]');
    expect(
      await maxScrollDuring(async () => {
        await dialog.locator('.cb__toggle').click();
      }),
    ).toBe(baseScroll);
    await expect(dialog.locator('.cb[data-cloth]')).toHaveCount(0);
    await categoryInput.fill('Cloud');
    await dialog.getByRole('option', { name: 'Cloud & Hosting', exact: true }).click();
    await expect(categoryInput).toHaveValue('Cloud & Hosting');

    await expect(dialog.getByRole('radio', { name: 'Monthly' })).toBeChecked();
    await expect(dialog.getByRole('radio', { name: 'Manual' })).toBeChecked();

    // Ctrl+Enter submits from anywhere in the modal — even with focus on a footer button.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).focus();
    await page.keyboard.press('Control+Enter');
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('.toast__title').filter({ hasText: 'Subscription created' })).toBeVisible();

    const row = sectionOf(page).locator('tbody tr[data-id]').filter({ hasText: 'Cloudflare Pro' });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Cloud & Hosting · Manual');
    await expect(row).toContainText('Monthly');
    await expect(row).toContainText('$25.00');
    await expect(row).toContainText('USD');

    // Server state matches what the modal submitted.
    const created = (await apiListSubscriptions(page)).find((s) => s.name === 'Cloudflare Pro');
    expect(created, 'Cloudflare Pro should be persisted').toBeTruthy();
    expect(created!.amount).toBe(25);
    expect(created!.currency).toBe('USD');
    expect(created!.category).toBe('Cloud & Hosting');
    expect(created!.intervalValue).toBe(1);
    expect(created!.intervalUnit).toBe('month');
    expect(created!.renewalPolicy).toBe('manual_renew');
    expect(created!.status).toBe('active');

    // Defense in depth: even a legacy/imported id containing HTML metacharacters is escaped by the
    // DataTable (no injected image / script handler), and the row still renders safely.
    await page.route('**/api/subscriptions', async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as { items: Array<Record<string, unknown>> };
      if (json.items[0]) {
        json.items[0].id = 'x"><img src=x onerror="window.__xssId=1">';
        json.items[0].name = '<b>Escaped</b>';
      }
      await route.fulfill({ response, json });
    });
    await page.reload();
    await waitForData(page);
    await expect(page.locator('.dt__table tbody tr').first()).toContainText('<b>Escaped</b>');
    expect(await page.locator('.dt__table tbody img').count()).toBe(0);
    expect(await page.evaluate(() => (window as { __xssId?: number }).__xssId)).toBeUndefined();
    await page.unroute('**/api/subscriptions');
    await page.reload();
    await waitForData(page);
  });

  test('expiry badges follow the seven-day window and system theme', async ({ page }, testInfo) => {
    const today = await apiDashboardToday(page);
    const cases = [
      ['Streaming Plus', -1, 'overdue', 'rgb(179, 38, 30)'],
      ['Cloudflare Pro', 0, 'today', 'rgb(138, 97, 0)'],
      ['Linear Team', 7, 'upcoming', 'rgb(16, 118, 85)'],
      ['iCloud', 8, 'later', 'rgb(85, 93, 103)'],
      ['Paused Tool', -1, 'inactive', 'rgb(85, 93, 103)'],
    ] as const;
    const names = cases.map(([name]) => name);
    await deleteSubscriptionsByName(page, names);
    try {
      for (const [name, offset, state] of cases) {
        const base = state === 'inactive' ? BASE_SUBS.paused :
          state === 'overdue' ? BASE_SUBS.streaming : BASE_SUBS.cloudflare;
        await createSubscriptionApi(page, { ...base, name, category: name === 'iCloud' ? 'all' : base.category, nextBillingDate: addDaysYmd(today, offset) });
      }
      await page.reload();
      await waitForData(page);
      const rows = sectionOf(page).locator('tbody tr[data-id]');
      const dark = {
        overdue: 'rgb(255, 151, 145)', today: 'rgb(255, 208, 120)', upcoming: 'rgb(131, 223, 188)',
        later: 'rgb(193, 197, 204)', inactive: 'rgb(193, 197, 204)',
      };
      for (const [name, , state] of cases) {
        const row = rows.filter({ hasText: name });
        await expect(row.locator('[data-expiry]')).toHaveCSS('color', dark[state]);
        await row.getByRole('button', { name: 'Edit', exact: true }).click();
        const bar = page.locator('.st-sub-quickbar');
        await expect(bar).toBeVisible();
        if (state === 'inactive') await expect(bar.locator('[data-expiry]')).toHaveCount(0);
        else await expect(bar.locator('[data-expiry]')).toHaveCSS('color', dark[state]);
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('subscription-dialog')).toBeHidden();
      }
      await expect(rows.locator('[data-expiry="overdue"]')).toHaveCSS('color', 'rgb(255, 151, 145)');
      await page.emulateMedia({ colorScheme: 'light' });
      for (const [name, , state, color] of cases) {
        const badge = rows.filter({ hasText: name }).locator(`[data-expiry="${state}"]`);
        await expect(badge).toBeVisible();
        await expect(badge).toHaveCSS('color', color);
      }
      await page.screenshot({ path: testInfo.outputPath('expiry.png'), fullPage: true });

      const select = sectionOf(page).locator('.st-toolbar__select');
      await select.locator('.sel__trigger').click();
      await select.getByRole('option', { name: 'all', exact: true }).click();
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText('iCloud');
      await select.locator('.sel__trigger').click();
      await select.getByRole('option', { name: 'All categories', exact: true }).click();

      // A second in-flight renewal must not release the first row's edit/renew lock.
      let resume!: () => void;
      const paused = new Promise<void>(resolve => { resume = resolve; });
      const renewPath = '**/api/subscriptions/*/renew';
      await page.route(renewPath, async route => { await paused; await route.continue(); });
      const first = rows.filter({ hasText: 'Streaming Plus' });
      const second = rows.filter({ hasText: 'Cloudflare Pro' });
      try {
        for (const row of [first, second]) {
          await row.locator('[data-action="renew"]').click();
          await expect(row.locator('[data-action="renew"]')).toBeDisabled();
        }
        await expect(first.locator('[data-action="renew"]')).toBeDisabled();
        await expect(first.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
        await first.locator('td').nth(1).click();
        await expect(page.getByTestId('subscription-dialog')).toBeHidden();
      } finally {
        resume();
      }
      for (const row of [first, second]) await expect(row.locator('[data-action="renew"]')).toBeEnabled();
    } finally {
      await deleteSubscriptionsByName(page, names);
    }
  });

  test('failed and interrupted detail requests cannot leak a stale draft into the next dialog', async ({ page }) => {
    await ensureBaseSubscriptions(page);
    await page.reload();
    await waitForData(page);
    const dialog = page.getByTestId('subscription-dialog');
    const edit = (name: string) => sectionOf(page).locator('tbody tr').filter({ hasText: name })
      .getByRole('button', { name: 'Edit', exact: true }).click();
    const name = dialog.locator('input[placeholder^="e.g. Cloudflare Pro"]');
    await edit('Cloudflare Pro');
    await expect(name).toHaveValue('Cloudflare Pro');
    await page.keyboard.press('Escape');
    const detail = '**/api/subscriptions/*';
    await page.route(detail, route => route.fulfill({ status: 503, json: { error: 'Details unavailable' } }), { times: 1 });
    await edit('Streaming Plus');
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(name).toHaveCount(0);
    await expect(dialog.locator('button[type="submit"]')).toBeDisabled();
    await dialog.getByRole('button', { name: 'Retry' }).click();
    await expect(name).toHaveValue('Streaming Plus');
    await name.fill('Streaming draft');
    await page.route('**/api/dashboard', async route => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, today: addDaysYmd(data.today, 1) } });
    }, { times: 1 });
    await dialog.getByRole('button', { name: 'Renew 1 cycle', exact: true }).click();
    await expect(dialog.locator('.st-list__row')).toHaveCount(1);
    await expect(name).toHaveValue('Streaming draft');
    await expect(dialog.locator('button[type="submit"]')).toBeEnabled();
    await page.keyboard.press('Escape');

    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(detail, async route => { await pending; await route.abort(); }, { times: 1 });
    const requested = page.waitForRequest(detail);
    await edit('Cloudflare Pro');
    await requested;
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('new-subscription-btn').click();
    release();
    await expect(name).toHaveValue('');
    await expect(dialog.locator('button[type="submit"]')).toBeEnabled();
    const pressedChip = dialog.locator('.st-chip[aria-pressed="true"]').first();
    const idleChip = dialog.locator('.st-chip[aria-pressed="false"]').first();
    await expect(pressedChip).toHaveCSS('background-color', 'rgb(242, 242, 242)');
    await expect(pressedChip).toHaveCSS('color', 'rgb(23, 23, 23)');
    await expect(idleChip).toHaveCSS('background-color', 'rgb(40, 40, 40)');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(pressedChip).toHaveCSS('background-color', 'rgb(32, 32, 32)');
    await expect(pressedChip).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(idleChip).toHaveCSS('background-color', 'rgb(240, 240, 239)');
    await page.keyboard.press('Escape');
  });

  test('cashflow uses the workspace month, omits unconvertible amounts and distinguishes lines', async ({ page }) => {
    await page.route('**/api/dashboard', async route => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ response, json: {
        ...data, today: '2026-03-31', actualSpentThisYear: 1200, defaultCurrency: 'CNY',
      } });
    });
    await page.route('**/api/subscriptions', async route => {
      const response = await route.fetch();
      const data = await response.json();
      const row = { ...data.items[0], status: 'active', daysRemaining: 0, nextBillingDate: '2026-03-31' };
      await route.fulfill({ response, json: { total: 2, items: [
        { ...row, id: 'local', currency: 'CNY', amount: 20 },
        { ...row, id: 'legacy', currency: 'ZZZ', amount: 1000 },
      ] } });
    });
    await page.reload();
    await waitForData(page);
    await page.locator('.st-nav [data-view="analytics"]').click();
    await expect(page.locator('.ch-figure--hero')).toContainText('¥20.00');
    await expect(page.locator('.st-charts-grid')).toContainText('without a usable exchange rate');
    await expect(page.locator('.ch-table').last()).toContainText('¥400.00');
    await expect(page.locator('.ch-line').last()).toHaveAttribute('stroke-dasharray', '5 4');
  });

  test('C. table search/filters/sort, edit, quick renew, payment history, close & delete', async ({
    page,
  }) => {
    // Deterministic fixture: rebuild the three subscriptions through the API.
    await deleteSubscriptionsByName(page, [
      BASE_SUBS.cloudflare.name,
      BASE_SUBS.streaming.name,
      BASE_SUBS.paused.name,
    ]);
    const today = await apiDashboardToday(page);
    await createSubscriptionApi(page, { ...BASE_SUBS.cloudflare, nextBillingDate: today });
    await createSubscriptionApi(page, {
      ...BASE_SUBS.streaming,
      nextBillingDate: addDaysYmd(today, -5),
    });
    await createSubscriptionApi(page, {
      ...BASE_SUBS.paused,
      nextBillingDate: addDaysYmd(today, 10),
    });
    await page.reload();
    await waitForData(page);

    const section = sectionOf(page);
    const rows = section.locator('tbody tr[data-id]');
    await expect(rows).toHaveCount(3);

    // --- Search ---
    const search = page.getByRole('searchbox');
    await search.fill('Streaming');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Streaming Plus');
    await expect(section).not.toContainText('Cloudflare Pro');

    await search.fill('no-such-subscription');
    await expect(rows).toHaveCount(0);
    await expect(section).toContainText('No subscriptions match "no-such-subscription"');
    await search.fill('');
    await expect(rows).toHaveCount(3);

    // --- Status filter (segmented radios) ---
    const statusFilter = section.getByRole('radiogroup');
    await statusFilter.locator('label').filter({ hasText: /^Active/ }).click();
    await expect(rows).toHaveCount(2);
    await expect(section).not.toContainText('Paused Tool');

    await statusFilter.locator('label').filter({ hasText: /^Paused/ }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Paused Tool');

    // Canceled filter -> empty state with a Clear filters action.
    await statusFilter.locator('label').filter({ hasText: /^Canceled/ }).click();
    await expect(rows).toHaveCount(0);
    await expect(section).toContainText('No subscriptions match the current filters');
    await section.getByRole('button', { name: 'Clear filters' }).click();
    await expect(rows).toHaveCount(3);
    await expect(statusFilter.locator('input:checked')).toHaveValue('all');

    // --- Category filter (custom Select) ---
    const categorySelect = section.locator('.st-toolbar__select');
    await categorySelect.locator('.sel__trigger').click();
    await categorySelect.getByRole('option', { name: 'Media & Streaming', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Streaming Plus');
    await categorySelect.locator('.sel__trigger').click();
    await categorySelect.getByRole('option', { name: 'All categories', exact: true }).click();
    await expect(rows).toHaveCount(3);

    // --- Sort by amount: ascending -> descending -> cleared ---
    const amountHeader = section.locator('thead th[data-key="amount"]');
    await amountHeader.locator('.dt__sort').click();
    await expect(rows.first()).toContainText('Cloudflare Pro'); // $25 < ¥30 < ¥68
    await expect(amountHeader).toHaveAttribute('aria-sort', 'ascending');
    await amountHeader.locator('.dt__sort').click();
    await expect(rows.first()).toContainText('Streaming Plus'); // 68 highest
    await expect(amountHeader).toHaveAttribute('aria-sort', 'descending');
    await amountHeader.locator('.dt__sort').click();
    await expect.poll(() => amountHeader.getAttribute('aria-sort')).toBeNull();
    await expect(rows.first()).toContainText('Streaming Plus'); // back to urgency order (overdue first)

    // --- Row click opens the edit modal ---
    const cloudRow = rows.filter({ hasText: 'Cloudflare Pro' });
    const dialog = page.getByTestId('subscription-dialog');
    await cloudRow.locator('td').nth(1).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.st-modal__title')).toHaveText('Cloudflare Pro');
    const editName = dialog.locator('input[placeholder^="e.g. Cloudflare Pro"]');
    await expect(editName).toHaveValue('Cloudflare Pro');
    await expect(dialog).toContainText('Payment history');
    await expect(dialog).toContainText('No payments recorded yet.');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // --- Quick Renew from the table row ---
    const beforeRenew = (await apiListSubscriptions(page)).find((s) => s.name === 'Cloudflare Pro')!;
    const renewBtn = cloudRow.getByRole('button', { name: 'Renew', exact: true });
    await expect(renewBtn).toBeEnabled();
    await renewBtn.click();
    await expect(page.locator('.toast__title').filter({ hasText: 'Subscription renewed' })).toBeVisible();
    const afterRenew = (await apiListSubscriptions(page)).find((s) => s.name === 'Cloudflare Pro')!;
    expect(afterRenew.nextBillingDate).not.toBe(beforeRenew.nextBillingDate);
    await expect(cloudRow).toContainText(afterRenew.nextBillingDate);

    // --- Edit via the row's Edit button: history, edit amount, save, Escape focus restore ---
    const editBtn = cloudRow.getByRole('button', { name: 'Edit', exact: true });
    await editBtn.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.st-modal__title')).toHaveText('Cloudflare Pro');
    await expect(editName).toHaveValue('Cloudflare Pro');
    await expect(dialog).toContainText('Payment history');
    await expect(dialog.locator('.st-list__row')).toHaveCount(1);
    await expect(dialog.locator('.st-list__row').first()).toContainText('manual');
    await expect(dialog.locator('.st-list__row').first()).toContainText('$25.00');

    // Close with Escape; focus returns to the Edit trigger.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(editBtn).toBeFocused();

    // Re-open, edit the amount, save.
    await editBtn.click();
    await expect(dialog).toBeVisible();
    await expect(editName).toHaveValue('Cloudflare Pro');
    await dialog.locator('input[placeholder="Optional"]').fill('30');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('.toast__title').filter({ hasText: 'Subscription updated' })).toBeVisible();
    await expect(cloudRow).toContainText('$30.00');
    const afterEdit = (await apiListSubscriptions(page)).find((s) => s.name === 'Cloudflare Pro')!;
    expect(afterEdit.amount).toBe(30);

    // --- Payment history remove ---
    await editBtn.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.st-list__row')).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await dialog.getByRole('button', { name: 'Confirm remove', exact: true }).click();
    await expect(page.locator('.toast__title').filter({ hasText: 'Payment record removed' })).toBeVisible();
    await expect(dialog).toContainText('No payments recorded yet.');
    await expect(dialog.locator('.st-list__row')).toHaveCount(0);

    // Close via backdrop click (click outside the centered panel).
    await page.mouse.click(8, 8);
    await expect(dialog).toBeHidden();

    // --- Delete a subscription through hold-to-delete in the edit modal ---
    const pausedRow = rows.filter({ hasText: 'Paused Tool' });
    await pausedRow.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.st-modal__title')).toHaveText('Paused Tool');
    const holdBtn = dialog.locator('.hb').first();
    await holdBtn.scrollIntoViewIfNeeded();
    await holdBtn.focus();
    await page.keyboard.down('Space');
    await page.waitForTimeout(1800); // HoldButton.HOLD is 1.2s
    await page.keyboard.up('Space');
    await expect(dialog).toBeHidden({ timeout: 10_000 });
    await expect(page.locator('.toast__title').filter({ hasText: 'Subscription deleted' })).toBeVisible();
    await expect(rows.filter({ hasText: 'Paused Tool' })).toHaveCount(0);
    await expect(rows).toHaveCount(2);
    expect((await apiListSubscriptions(page)).some((s) => s.name === 'Paused Tool')).toBe(false);
  });

  test('D. command menu (Ctrl/Cmd+K, run New subscription, Escape), G/N shortcuts, system theme', async ({
    page,
  }) => {
    const cmd = page.locator('.cmd');
    const cmdInput = page.locator('.cmd__input');
    const modK = process.platform === 'darwin' ? 'Meta+K' : 'Control+K';
    const dialog = page.getByTestId('subscription-dialog');

    // 1) Ctrl/Cmd+K opens the command menu as a dialog; input is focused; Escape closes it.
    await page.keyboard.press(modK);
    await expect(cmd).toHaveAttribute('data-open', '');
    await expect(cmd).toHaveAttribute('role', 'dialog');
    await expect(cmd).toHaveAttribute('aria-label', 'Command menu');
    await expect(cmdInput).toBeFocused();
    await expect(cmd.locator('.cmd__option').filter({ hasText: 'Overview & Subscriptions' })).toBeVisible();
    await expect(cmd).not.toHaveAttribute('data-cloth');
    await page.keyboard.press('Escape');
    await expect(cmd).not.toHaveAttribute('data-open', '');
    await expect(cmdInput).not.toBeFocused();

    // The CSS/no-WebGL path still has to cancel an unclosed 140ms exit when reopened at once.
    await page.evaluate(() => {
      const send = (key: string) =>
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: true, metaKey: true }),
        );
      send('k'); // open
      send('Escape'); // close
      send('k'); // reopen in the same tick, inside unpop's exit window
    });
    await expect(cmd).toHaveAttribute('data-open', '');
    await expect(cmd).toHaveAttribute('data-visible', '');
    await expect(cmdInput).toBeFocused();
    await page.waitForTimeout(250);
    await expect(cmd).toHaveAttribute('data-visible', '');
    await expect(cmdInput).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(cmd).not.toHaveAttribute('data-open', '');
    await expect(cmdInput).not.toBeFocused();

    // 2) Open, search and run "New subscription" -> modal opens, menu closes.
    await page.keyboard.press(modK);
    await expect(cmd).toHaveAttribute('data-open', '');
    await expect(cmdInput).toBeFocused();
    await cmdInput.fill('new subscription');
    await expect(cmd.locator('.cmd__option:not([hidden])')).toHaveCount(1);
    await expect(cmd.locator('.cmd__option:not([hidden])')).toContainText('New subscription');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.st-modal__title')).toHaveText('New subscription');
    await expect(cmd).not.toHaveAttribute('data-open', '');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // 3) Re-open after a run: focus returns to the search field and Escape closes.
    await page.keyboard.press(modK);
    await expect(cmd).toHaveAttribute('data-open', '');
    await expect(cmdInput).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(cmd).not.toHaveAttribute('data-open', '');

    // 4) Trigger button opens; backdrop click closes.
    await page.getByTestId('command-trigger').click();
    await expect(cmd).toHaveAttribute('data-open', '');
    await expect(cmdInput).toBeFocused();
    await page.mouse.click(20, 500);
    await expect(cmd).not.toHaveAttribute('data-open', '');

    // 5) G then O/A/L/S navigation.
    const h1 = page.getByRole('heading', { level: 1 });
    const nav = page.locator('.st-nav');
    await page.keyboard.press('g');
    await page.keyboard.press('a');
    await expect(nav.locator('[data-view="analytics"]')).toHaveAttribute('aria-current', 'page');
    await expect(h1).toHaveText('Analytics');

    await page.keyboard.press('g');
    await page.keyboard.press('s');
    await expect(nav.locator('[data-view="settings"]')).toHaveAttribute('aria-current', 'page');
    await expect(h1).toHaveText('Settings');

    await page.keyboard.press('g');
    await page.keyboard.press('l');
    await expect(nav.locator('[data-view="logs"]')).toHaveAttribute('aria-current', 'page');
    await expect(h1).toHaveText('Activity Logs');

    await page.keyboard.press('g');
    await page.keyboard.press('o');
    await expect(nav.locator('[data-view="overview"]')).toHaveAttribute('aria-current', 'page');
    await expect(h1).toHaveText(OVERVIEW_HEADING_EN);

    // 6) N opens the new-subscription modal; Escape closes it.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('n');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.st-modal__title')).toHaveText('New subscription');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // 7) Theme follows the browser colour scheme live; there is no manual override to drift from it.
    const html = page.locator('html');
    const currentView = nav.locator('[aria-current="page"]');
    const create = page.getByTestId('new-subscription-btn');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await expect(currentView).toHaveCSS('color', 'rgb(23, 23, 23)');
    await expect(currentView.locator('.st-kicon.kubai-line')).toHaveCSS('color', 'rgb(23, 23, 23)');
    await expect(create).toHaveCSS('color', 'rgb(23, 23, 23)');
    await expect(page.getByTestId('theme-toggle')).toHaveCount(0);
    await page.evaluate(() => localStorage.setItem('substracker_theme', 'light'));
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(html).toHaveAttribute('data-theme', 'light');
    await expect(currentView).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(currentView.locator('.st-kicon.kubai-line')).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(create).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(sectionOf(page).locator('.segmented__option:has(:checked)')).toHaveCSS('mix-blend-mode', 'normal');
    // Kubai linear icons animate on button hover without CSP issues.
    const analyticsIcon = nav.locator('[data-view="analytics"] .st-kicon.kubai-line');
    const restSvg = await analyticsIcon.innerHTML();
    await nav.locator('[data-view="analytics"]').hover();
    await expect.poll(async () => (await analyticsIcon.innerHTML()) !== restSvg).toBe(true);
    await page.mouse.move(0, 0);
    await page.reload();
    await expect(page.getByTestId('new-subscription-btn')).toBeVisible();
    await expect(html).toHaveAttribute('data-theme', 'light');
    expect(await page.evaluate(() => localStorage.getItem('substracker_theme'))).toBeNull();
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(html).toHaveAttribute('data-theme', 'dark');

    // A tooltip shown before resizing must be removed from layout once dismissed, so its stale
    // absolute position cannot widen a narrow viewport.
    const tooltipTrigger = page.getByTestId('command-trigger');
    const tooltip = page.locator('.fui-tooltip').first();
    await page.mouse.move(8, 8);
    await page.waitForTimeout(150);
    await tooltipTrigger.hover();
    await expect(tooltip).toHaveAttribute('data-state', 'open');
    await expect(tooltip).toBeVisible();
    await page.mouse.move(8, 8);
    await expect(tooltip).toHaveAttribute('data-state', 'closed');
    await page.waitForTimeout(350);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('E. Analytics/Logs/Settings pages, centered channel dialog, backup export, invalid restore', async ({
    page,
  }) => {
    await ensureBaseSubscriptions(page);
    await page.reload();
    await waitForData(page);
    const nav = page.locator('.st-nav');
    const h1 = page.getByRole('heading', { level: 1 });

    // --- Analytics ---
    await nav.locator('[data-view="analytics"]').click();
    await expect(h1).toHaveText('Analytics');
    await expect(page.locator('.st-charts-grid')).toBeVisible();
    await expect(page.locator('.st-charts-grid')).toContainText('Upcoming 30-day cashflow schedule');
    await expect(page.locator('.st-charts-grid')).toContainText('Monthly recurring spend by category');
    await expect(page.locator('.st-charts-grid')).toContainText('Run-rate vs. actual spend');
    await expect(page.locator('main')).toContainText('Category Breakdown');
    await expect(page.locator('main')).toContainText('Cloud & Hosting');
    expect(await page.locator('.st-charts-grid svg, .st-charts-grid canvas').count()).toBeGreaterThan(0);
    // 7D / 30D horizon switch re-renders the chart card title.
    const horizonRange = page.getByRole('group', { name: 'Cashflow horizon' });
    await horizonRange.getByRole('button', { name: '7D' }).click();
    await expect(horizonRange.getByRole('button', { name: '7D' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.st-charts-grid')).toContainText('Upcoming 7-day cashflow schedule');
    await horizonRange.getByRole('button', { name: '30D' }).click();
    await expect(horizonRange.getByRole('button', { name: '30D' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.st-charts-grid')).toContainText('Upcoming 30-day cashflow schedule');

    // --- Logs ---
    await nav.locator('[data-view="logs"]').click();
    await expect(h1).toHaveText('Activity Logs');
    const deliveryTab = page.getByRole('tab', { name: /Delivery Logs \(\d+\)/ });
    const schedulerTab = page.getByRole('tab', { name: /Scheduler Runs \(\d+\)/ });
    await expect(deliveryTab).toHaveAttribute('aria-selected', 'true');
    const deliveryPanel = await panelForTab(page, /Delivery Logs \(\d+\)/);
    await expect(deliveryPanel.locator('.tabpanel__body')).toBeVisible();
    await expect(deliveryPanel).toContainText('No notification delivery logs recorded yet.');
    await expect(deliveryPanel.locator('.st-log-empty .st-kicon.kubai-line')).toBeVisible();
    await schedulerTab.click();
    await expect(schedulerTab).toHaveAttribute('aria-selected', 'true');
    const schedulerPanel = await panelForTab(page, /Scheduler Runs \(\d+\)/);
    await expect(schedulerPanel.locator('.tabpanel__body')).toBeVisible();
    await expect(schedulerPanel).toContainText('No hourly scheduler runs recorded yet.');
    await expect(schedulerPanel.locator('.st-log-empty .st-kicon.kubai-line')).toBeVisible();

    // --- Settings + centered channel dialog ---
    await nav.locator('[data-view="settings"]').click();
    await expect(h1).toHaveText('Settings');
    await expect(page.getByTestId('export-backup').locator('.st-kicon.kubai-line')).toBeVisible();
    await expect(page.locator('.st-channel-card')).toHaveCount(11);
    for (const title of [
      'General & Preferences',
      'Notification Channels',
      'Security & API Token',
      'Backup & Restore',
    ]) {
      await expect(page.locator('.st-panel__title').filter({ hasText: title })).toBeVisible();
    }

    const webhookCard = page.locator('.st-channel-card').filter({ hasText: 'Webhook' });
    await expect(webhookCard).toHaveCount(1);
    await webhookCard.getByRole('button', { name: 'Configure' }).click();
    const channelDialog = page.getByTestId('channel-dialog');
    await expect(channelDialog).toBeVisible();
    await expect(channelDialog).toHaveAttribute('open', '');
    await expect(channelDialog).toHaveRole('dialog');
    await expect(channelDialog.locator('.st-modal__title')).toContainText('Configure Webhook');
    await expect(channelDialog.getByRole('switch', { name: 'Enable Webhook' })).toBeVisible();

    // Centered like the subscription modal (not a side sheet).
    const viewport = page.viewportSize()!;
    const chBox = await channelDialog.boundingBox();
    expect(chBox).not.toBeNull();
    expect(Math.abs(chBox!.x + chBox!.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(40);
    expect(chBox!.x).toBeGreaterThan(40);
    expect(viewport.width - (chBox!.x + chBox!.width)).toBeGreaterThan(40);

    // Fields: URL (password input #1), headers JSON (password input #2), template textarea, method select.
    await expect(channelDialog).toContainText('Webhook URL');
    await expect(channelDialog).toContainText('HTTP Method');
    await expect(channelDialog).toContainText('Custom Headers JSON (optional)');
    await expect(channelDialog).toContainText('Body Template (optional)');
    await expect(channelDialog).toContainText('Enable Webhook');
    const urlInput = channelDialog.locator('input[name="channel-webhook-url"]');
    const headersInput = channelDialog.locator('input[name="channel-webhook-headersJson"]');
    await expect(urlInput).toBeVisible();
    await expect(headersInput).toBeVisible();
    await expect(channelDialog.locator('textarea')).toBeVisible();

    // Send test with intentionally invalid headers -> deterministic, graceful error (no network call):
    // either "Webhook requires url" (fresh) or "headersJson" validation (if a URL was already stored).
    await headersInput.fill('{invalid-json');
    await channelDialog.getByRole('button', { name: 'Send test' }).click();
    const chAlert = channelDialog.getByRole('alert');
    await expect(chAlert).toBeVisible({ timeout: 15_000 });
    await expect(chAlert).toContainText(/Webhook requires url|headersJson must be valid JSON object/);
    await expect(page.locator('.toast__title').filter({ hasText: 'Webhook test failed' })).toBeVisible();
    await expect(channelDialog).toBeVisible(); // stays open; error is shown inline
    await headersInput.fill('');

    // Enable + save with a public URL (the worker resolves it via DoH, so allow a generous wait).
    const enableSwitch = channelDialog.getByRole('switch').first();
    if ((await enableSwitch.getAttribute('aria-checked')) !== 'true') {
      await enableSwitch.click();
    }
    await expect(enableSwitch).toHaveAttribute('aria-checked', 'true');
    await urlInput.fill('https://example.com/hook');
    await channelDialog.getByRole('button', { name: 'Save channel' }).click();
    await expect(channelDialog).toBeHidden({ timeout: 25_000 });
    await expect(page.locator('.toast__title').filter({ hasText: 'Webhook saved' })).toBeVisible();
    await expect(webhookCard).toContainText('Enabled');
    await expect(webhookCard).toContainText('1/2 secret(s) set');

    // Wrong current password: inline error, session must NOT be dropped to the login screen.
    const securityPanel = page.locator('section').filter({ hasText: 'Security & API Token' }).first();
    const securityPasswords = securityPanel.locator('input[type="password"]');
    await securityPasswords.nth(0).fill('WrongCurrent123!');
    await securityPasswords.nth(1).fill('BrandNewPass123!');
    await securityPanel.getByRole('button', { name: 'Update credentials' }).click();
    await expect(securityPanel.getByRole('alert')).toContainText('Current password is incorrect');
    await expect(page.locator('.st-topbar')).toBeVisible();
    await expect(page.locator('.st-auth-card')).toHaveCount(0);
    await expect(h1).toHaveText('Settings');

    // --- Backup export downloads a JSON file (secrets excluded) ---
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON backup' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^substracker-backup-\d{4}-\d{2}-\d{2}\.json$/);
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const backup = JSON.parse(fs.readFileSync(downloadPath!, 'utf8')) as {
      version: number;
      settings: Record<string, unknown>;
      subscriptions: Array<{ name: string }>;
      payments: unknown[];
      channels: Array<{ id: string; enabled: boolean; config: Record<string, unknown> }>;
    };
    expect(backup.version).toBe(4);
    expect(backup.subscriptions.some((s) => s.name === 'Cloudflare Pro')).toBe(true);
    expect(backup.channels).toHaveLength(11);
    const webhookBackup = backup.channels.find((c) => c.id === 'webhook');
    expect(webhookBackup?.enabled).toBe(true);
    // Channel secrets (webhook URL) and auth secrets are never exported.
    expect(JSON.stringify(webhookBackup)).not.toContain('example.com');
    expect(Object.keys(backup.settings).sort()).toEqual(['defaultCurrency', 'digestHour', 'timezone']);
    await expect(page.locator('.toast__title').filter({ hasText: 'Backup exported' })).toBeVisible();

    // Empty replacements require a fresh, file-specific acknowledgement.
    const pick = page.locator('input[type="file"]');
    const empty = { name: 'empty.json', mimeType: 'application/json', buffer: Buffer.from(
      JSON.stringify({ ...backup, subscriptions: [], payments: [] }),
    ) };
    await page.locator('.segmented__option').filter({ hasText: 'Replace all' }).click();
    await pick.setInputFiles(empty);
    const replaces = page.getByRole('button', { name: 'Replace & restore' });
    const acknowledge = page.getByRole('checkbox', { name: /delete all subscriptions/ });
    await expect(acknowledge).not.toBeChecked();
    await expect(replaces).toBeDisabled();
    await page.getByText(/This backup has no subscriptions/).click();
    await expect(replaces).toBeEnabled();
    await replaces.click();
    const confirmation = page.locator('.dlg[data-open]');
    await expect(confirmation).toContainText('Subscriptions to import: 0');
    await page.keyboard.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await page.locator('.segmented__option').filter({ hasText: /^Merge$/ }).click();
    await page.locator('.segmented__option').filter({ hasText: 'Replace all' }).click();
    await expect(acknowledge).not.toBeChecked();
    await page.getByText(/This backup has no subscriptions/).click();
    await expect(replaces).toBeEnabled();
    await pick.setInputFiles({ ...empty, name: 'another.json' });
    await expect(acknowledge).not.toBeChecked();
    await expect(replaces).toBeDisabled();
    await page.locator('.segmented__option').filter({ hasText: /^Merge$/ }).click();

    // --- Invalid restore JSON -> error toast, no crash ---
    await page.locator('input[type="file"]').setInputFiles({
      name: 'broken-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{ this is not valid json'),
    });
    await expect(page.locator('.toast__title').filter({ hasText: 'Invalid JSON backup file' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
  });

  test('F. full Chinese UI: nav, overview, modal, date picker, pages, persistence, back to EN', async ({
    page,
  }) => {
    await ensureBaseSubscriptions(page);
    await page.reload();
    await waitForData(page);

    // Switch to 中文.
    await page.locator('button[data-locale="zh"]').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(page.locator('html')).toHaveAttribute('data-locale', 'zh');
    expect(await page.evaluate(() => localStorage.getItem('substracker_locale'))).toBe('zh');

    const h1 = page.getByRole('heading', { level: 1 });
    const nav = page.locator('.st-nav');
    const section = sectionOf(page);

    // Desktop nav labels.
    await expect(nav.locator('[data-view="overview"]')).toHaveText('总览');
    await expect(nav.locator('[data-view="analytics"]')).toHaveText('分析');
    await expect(nav.locator('[data-view="logs"]')).toHaveText('活动日志');
    await expect(nav.locator('[data-view="settings"]')).toHaveText('设置');

    // Overview title, subtitle, table headers and localized rows.
    await expect(h1).toHaveText(OVERVIEW_HEADING_ZH);
    await expect(page.locator('.st-page-head__sub')).toContainText('启用');
    await expect(page.locator('.st-page-head__sub')).toContainText('基准货币 CNY');
    await expect(section.locator('thead th').filter({ hasText: /^订阅$/ })).toBeVisible();
    await expect(section.locator('thead th').filter({ hasText: /^周期$/ })).toBeVisible();
    await expect(section.locator('thead th').filter({ hasText: /^到期状态$/ })).toBeVisible();
    await expect(section.locator('thead th').filter({ hasText: /^金额$/ })).toBeVisible();
    await expect(section).toContainText('云服务与托管');
    await expect(section).toContainText('影音与流媒体');
    await expect(section).toContainText('手动续订');

    // No long English UI strings on the Chinese overview.
    const overviewText = await page.locator('body').innerText();
    for (const english of [
      'Overview & Subscriptions',
      'New subscription',
      'Canceled',
      'Reminder offsets',
      'Billing cycle',
      'Payment history',
      'Save changes',
      'All categories',
      'Upcoming (7d)',
      'MRR (normalized)',
      'Actual spent (month)',
      'Sign out',
      'Clear filters',
    ]) {
      expect(overviewText, `zh overview should not contain "${english}"`).not.toContain(english);
    }

    // New-subscription modal in Chinese: title, field labels, sections, buttons.
    await page.getByTestId('new-subscription-btn').click();
    const dialog = page.getByTestId('subscription-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.st-modal__title')).toHaveText('新建订阅');
    // Frozen zh copy uses 货币 for the currency field.
    for (const label of ['名称', '金额', '货币', '账单周期', '下次账单日', '续订策略']) {
      await expect(
        dialog.locator('.field__label').filter({ hasText: new RegExp(`^${label}$`) }),
      ).toBeVisible();
    }
    for (const sectionTitle of ['基础信息', '账单与续订', '到期提醒']) {
      await expect(dialog.locator('.st-form-section__title').filter({ hasText: sectionTitle })).toBeVisible();
    }
    await expect(dialog.getByRole('button', { name: '创建订阅' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '取消' })).toBeVisible();

    const dialogText = await dialog.innerText();
    for (const english of [
      'New subscription',
      'Name',
      'Amount',
      'Currency',
      'Category',
      'Billing cycle',
      'Next billing date',
      'Renewal policy',
      'Reminder offsets',
      'Create subscription',
      'Cancel',
    ]) {
      expect(dialogText, `zh modal should not contain "${english}"`).not.toContain(english);
    }

    // Date picker in Chinese: 年/月 month heading, Chinese weekday row, Chinese presets + day aria labels.
    await dialog.locator('.cal__trigger').first().click();
    const cal = dialog.locator('.cal').first();
    await expect(cal).toHaveAttribute('data-open', '');
    await expect(cal.locator('.cal__month')).toContainText('年');
    await expect(cal.locator('.cal__month')).toContainText('月');
    const weekdays = await cal.locator('.cal__weekdays').innerText();
    for (const ch of ['日', '一', '二', '三', '四', '五', '六']) expect(weekdays).toContain(ch);
    expect(await cal.locator('.cal__preset').allInnerTexts()).toEqual(['今天', '明天', '一周后']);
    const dayAria = await cal.locator('.cal__grid .day').first().getAttribute('aria-label');
    expect(dayAria).toMatch(/星期|周/);
    await expect(cal.getByRole('button', { name: '下个月' })).toBeVisible();
    await expect(cal.getByRole('button', { name: '上个月' })).toBeVisible();
    // Presets keep working after the live EN -> 中文 switch (listener not lost on re-render).
    const dateTrigger = dialog.locator('.cal__trigger').first();
    const dateBefore = await dateTrigger.innerText();
    await cal.locator('.cal__preset').filter({ hasText: '明天' }).click();
    await expect(cal).not.toHaveAttribute('data-open', '');
    await expect(dateTrigger).not.toHaveText(dateBefore);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Analytics page in Chinese.
    await nav.locator('[data-view="analytics"]').click();
    await expect(h1).toHaveText('分析');
    await expect(page.locator('.st-charts-grid')).toContainText('未来 30 天现金流计划');
    await expect(page.locator('.st-charts-grid')).toContainText('各分类月度经常性支出');
    await expect(page.locator('main')).toContainText('分类明细');
    const analyticsText = await page.locator('main').innerText();
    for (const english of ['Upcoming 30-day cashflow schedule', 'Category Breakdown', 'Run-rate vs. actual spend']) {
      expect(analyticsText, `zh analytics should not contain "${english}"`).not.toContain(english);
    }

    // Logs page in Chinese.
    await nav.locator('[data-view="logs"]').click();
    await expect(h1).toHaveText('活动日志');
    await expect(page.getByRole('tab', { name: /发送记录/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /定时任务/ })).toBeVisible();
    const zhDeliveryPanel = await panelForTab(page, /发送记录/);
    await expect(zhDeliveryPanel.locator('.tabpanel__body')).toBeVisible();
    await expect(zhDeliveryPanel).toContainText('暂无通知发送记录。');
    const logsText = await page.locator('main').innerText();
    for (const english of ['Delivery Logs', 'Scheduler Runs', 'Activity Logs']) {
      expect(logsText, `zh logs should not contain "${english}"`).not.toContain(english);
    }
    await page.getByRole('tab', { name: /定时任务/ }).click();
    const zhSchedulerPanel = await panelForTab(page, /定时任务/);
    await expect(zhSchedulerPanel.locator('.tabpanel__body')).toBeVisible();
    await expect(zhSchedulerPanel).toContainText('暂无每小时定时任务运行记录。');

    // Settings page in Chinese.
    await nav.locator('[data-view="settings"]').click();
    await expect(h1).toHaveText('设置');
    await expect(page.locator('.st-channel-card').first()).toBeVisible();
    for (const title of ['通用与偏好', '通知渠道', '安全与 API 令牌', '备份与恢复']) {
      await expect(page.locator('.st-panel__title').filter({ hasText: title })).toBeVisible();
    }
    await expect(page.locator('.st-channel-card').filter({ hasText: 'Telegram 机器人' })).toBeVisible();

    // zh channel surfaces: accessible switch name and localized failure text (no raw English detail).
    await expect(page.locator('.st-nav [data-view="overview"]')).toHaveAttribute('title', /G → O/);
    const zhWebhookCard = page.locator('.st-channel-card').filter({ hasText: 'Webhook' });
    await zhWebhookCard.getByRole('button', { name: '配置' }).click();
    const zhChannelDialog = page.getByTestId('channel-dialog');
    await expect(zhChannelDialog).toBeVisible();
    await expect(zhChannelDialog.getByRole('switch', { name: '启用 Webhook' })).toBeVisible();
    await zhChannelDialog.locator('input[name="channel-webhook-headersJson"]').fill('{invalid-json');
    await zhChannelDialog.getByRole('button', { name: '发送测试' }).click();
    const zhChannelAlert = zhChannelDialog.getByRole('alert');
    await expect(zhChannelAlert).toBeVisible({ timeout: 15_000 });
    await expect(zhChannelAlert).toContainText('渠道配置不完整或格式无效');
    await expect(zhChannelAlert).not.toContainText(/Webhook requires url|headersJson must be valid JSON object/);
    await expect(page.locator('.toast__title').filter({ hasText: 'Webhook 测试失败' })).toBeVisible();
    await zhChannelDialog.getByRole('button', { name: '取消' }).click();
    await expect(zhChannelDialog).toBeHidden();
    const settingsText = await page.locator('main').innerText();
    for (const english of [
      'General & Preferences',
      'Notification Channels',
      'Security & API Token',
      'Backup & Restore',
      'Save preferences',
    ]) {
      expect(settingsText, `zh settings should not contain "${english}"`).not.toContain(english);
    }

    // Language + page persist across reload (reload returns to Overview, still Chinese).
    await page.reload();
    await waitForData(page);
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(page.locator('html')).toHaveAttribute('data-locale', 'zh');
    await expect(h1).toHaveText(OVERVIEW_HEADING_ZH);
    await expect(nav.locator('[data-view="overview"]')).toHaveText('总览');
    expect(await page.evaluate(() => localStorage.getItem('substracker_locale'))).toBe('zh');

    // Switch back to English.
    await page.locator('button[data-locale="en"]').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).toHaveAttribute('data-locale', 'en');
    await expect(h1).toHaveText(OVERVIEW_HEADING_EN);
    await expect(nav.locator('[data-view="overview"]')).toHaveText('Overview');
    expect(await page.evaluate(() => localStorage.getItem('substracker_locale'))).toBe('en');
  });

  test('G. mobile 390x844: bottom nav, stacked cards, no overflow, fullscreen modal, create', async ({
    page,
  }) => {
    await ensureBaseSubscriptions(page);
    await deleteSubscriptionsByName(page, ['Mobile Plan']);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await waitForData(page);

    const mobileNav = page.locator('.st-mobile-nav');
    const desktopNav = page.locator('.st-nav');
    const section = sectionOf(page);
    const h1 = page.getByRole('heading', { level: 1 });
    const horizontalOverflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

    // Bottom nav visible, desktop nav hidden, no horizontal page overflow.
    await expect(mobileNav).toBeVisible();
    await expect(desktopNav).toBeHidden();
    await expect(page.getByTestId('theme-toggle')).toHaveCount(0);
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);
    const navBox = await mobileNav.boundingBox();
    expect(navBox).not.toBeNull();
    expect(navBox!.y + navBox!.height).toBeGreaterThan(830); // pinned to the bottom of the 844px viewport
    await expect(mobileNav.locator('[data-view="overview"]')).toHaveAttribute('aria-current', 'page');

    // Touch targets in the mobile chrome are at least 40px (language toggle 32px high).
    for (const selector of ['.st-cmd-btn', '.st-signout-btn']) {
      const box = await page.locator(selector).boundingBox();
      expect(box, selector).not.toBeNull();
      expect(box!.width, selector).toBeGreaterThanOrEqual(40);
      expect(box!.height, selector).toBeGreaterThanOrEqual(40);
    }
    const langBox = await page.locator('.st-lang__btn').first().boundingBox();
    expect(langBox, 'language toggle').not.toBeNull();
    expect(langBox!.height, 'language toggle').toBeGreaterThanOrEqual(32);
    expect(langBox!.width, 'language toggle').toBeGreaterThanOrEqual(34);

    // Navigate with the bottom nav.
    await mobileNav.locator('[data-view="analytics"]').click();
    await expect(h1).toHaveText('Analytics');
    await expect(mobileNav.locator('[data-view="analytics"]')).toHaveAttribute('aria-current', 'page');
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);
    await mobileNav.locator('[data-view="settings"]').click();
    await expect(h1).toHaveText('Settings');
    await expect(page.locator('.st-channel-card').first()).toBeVisible();
    const channelCardLayout = await page.locator('.st-channel-card').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { direction: cs.flexDirection, overflow: el.scrollWidth - el.clientWidth };
    });
    expect(channelCardLayout.direction).toBe('column');
    expect(channelCardLayout.overflow).toBeLessThanOrEqual(1);
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);

    // The channel dialog (extra fields, hints and three footer actions) is also fullscreen and
    // fits a 390px phone without horizontal overflow.
    await page.locator('.st-channel-card').filter({ hasText: 'Resend Email' }).getByRole('button', { name: 'Configure' }).click();
    const channelDialog = page.getByTestId('channel-dialog');
    await expect(channelDialog).toBeVisible();
    const channelBox = await channelDialog.boundingBox();
    expect(channelBox).not.toBeNull();
    expect(Math.abs(channelBox!.width - 390)).toBeLessThanOrEqual(2);
    expect(Math.abs(channelBox!.height - 844)).toBeLessThanOrEqual(4);
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);
    for (const name of ['Send test', 'Cancel', 'Save channel']) {
      const button = channelDialog.getByRole('button', { name, exact: true });
      await expect(button).toBeVisible();
      const b = await button.boundingBox();
      expect(b, name).not.toBeNull();
      expect(b!.x + b!.width, `${name} right edge`).toBeLessThanOrEqual(390);
      expect(b!.y + b!.height, `${name} bottom edge`).toBeLessThanOrEqual(844);
    }
    await channelDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(channelDialog).toBeHidden();

    await mobileNav.locator('[data-view="overview"]').click();
    await expect(h1).toHaveText(OVERVIEW_HEADING_EN);
    await expect(section.locator('tbody tr[data-id]').first()).toBeVisible();

    // Table becomes stacked cards: header hidden, rows are grid cards stacked vertically.
    await expect(section.locator('thead')).toBeHidden();
    const rowStyle = await section.locator('tbody tr[data-id]').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return { display: cs.display, width: rect.width, height: rect.height };
    });
    expect(rowStyle.display).toBe('grid');
    expect(rowStyle.width).toBeGreaterThan(300);
    expect(rowStyle.height).toBeGreaterThan(80);
    const rowBoxes = await section.locator('tbody tr[data-id]').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      }),
    );
    expect(rowBoxes.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < rowBoxes.length; i += 1) {
      expect(rowBoxes[i].top).toBeGreaterThanOrEqual(rowBoxes[i - 1].bottom - 1);
    }
    for (const b of rowBoxes) {
      expect(b.left).toBeGreaterThanOrEqual(0);
      expect(b.right).toBeLessThanOrEqual(390);
    }
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);

    // New-subscription modal is fullscreen on mobile.
    await page.getByTestId('new-subscription-btn').click();
    const dialog = page.getByTestId('subscription-dialog');
    await expect(dialog).toBeVisible();
    const dlgBox = await dialog.boundingBox();
    expect(dlgBox).not.toBeNull();
    expect(Math.abs(dlgBox!.width - 390)).toBeLessThanOrEqual(2);
    expect(Math.abs(dlgBox!.height - 844)).toBeLessThanOrEqual(4);
    expect(dlgBox!.x).toBeLessThanOrEqual(2);
    expect(dlgBox!.y).toBeLessThanOrEqual(2);

    // Footer buttons are reachable inside the viewport.
    const cancelBtn = dialog.getByRole('button', { name: 'Cancel' });
    const createBtn = dialog.getByRole('button', { name: 'Create subscription' });
    await expect(cancelBtn).toBeVisible();
    await expect(createBtn).toBeVisible();
    for (const btn of [cancelBtn, createBtn]) {
      const b = await btn.boundingBox();
      expect(b).not.toBeNull();
      expect(b!.x).toBeGreaterThanOrEqual(0);
      expect(b!.x + b!.width).toBeLessThanOrEqual(390);
      expect(b!.y + b!.height).toBeLessThanOrEqual(844);
      expect(b!.y + b!.height).toBeGreaterThan(780);
    }

    // A phone-width accordion is still in-flow: no page overflow and no WebGL cloth.
    const advanced = dialog.getByRole('button', { name: 'Advanced schedule, notes & history' });
    await advanced.click();
    await expect(dialog.getByRole('switch', { name: 'Pin to end of month' })).toBeVisible();
    await expect(dialog.locator('.acc__item[data-cloth]')).toHaveCount(0);
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);
    expect(
      await dialog.locator('.st-modal__body').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await advanced.click();
    await expect(dialog.getByRole('switch', { name: 'Pin to end of month' })).toBeHidden();

    // Close works, then reopen and create a subscription from the fullscreen modal.
    await cancelBtn.click();
    await expect(dialog).toBeHidden();
    await page.getByTestId('new-subscription-btn').click();
    await expect(dialog).toBeVisible();
    await dialog.locator('input[placeholder^="e.g. Cloudflare Pro"]').fill('Mobile Plan');
    await dialog.locator('input[placeholder="Optional"]').fill('12');
    await createBtn.click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('.toast__title').filter({ hasText: 'Subscription created' })).toBeVisible();

    const mobileRow = section.locator('tbody tr[data-id]').filter({ hasText: 'Mobile Plan' });
    await expect(mobileRow).toBeVisible();
    await expect(mobileRow).toContainText('¥12.00');
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);
    expect((await apiListSubscriptions(page)).some((s) => s.name === 'Mobile Plan')).toBe(true);

    // Narrow phone (320px): still no horizontal overflow and the brand title collapses.
    await page.setViewportSize({ width: 320, height: 844 });
    await page.waitForTimeout(250);
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);
    await expect(page.locator('.st-brand__title')).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
  });

  test('H. auth: sign out, wrong password EN + ZH, revoked old cookie, login, reload persistence', async ({
    page,
    context,
    request,
  }) => {
    const oldCookie = (await context.cookies()).find((c) => c.name === SESSION_COOKIE);
    expect(oldCookie?.value).toBeTruthy();

    // Sign out via the topbar button.
    await page.getByTestId('signout-btn').click();
    const usernameInput = page.locator('input[autocomplete="username"]');
    await expect(usernameInput).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to SubsTracker');
    await expect(page.getByTestId('new-subscription-btn')).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    // Empty password is handled by localized inline validation (form is noValidate).
    await page.locator('button[type="submit"]').click();
    await expect(page.getByRole('alert')).toContainText('Password is required.');
    await expect(usernameInput).toBeVisible();

    // Logout revokes existing sessions: the old cookie is rejected at the API.
    const oldCookieHeader = { Cookie: `${SESSION_COOKIE}=${oldCookie!.value}` };
    const oldRes = await request.get(`${BASE_URL}/api/dashboard`, { headers: oldCookieHeader });
    expect(oldRes.status()).toBe(401);

    // Wrong password (EN) shows an inline error and stays on the login page.
    await usernameInput.fill(ADMIN.username);
    await page.locator('input[type="password"]').fill('WrongPassw0rd!');
    await page.locator('button[type="submit"]').click();
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/invalid username or password/i);
    await expect(usernameInput).toBeVisible();
    await expect(page.getByTestId('new-subscription-btn')).toHaveCount(0);

    // Wrong password in Chinese shows the localized error.
    await page.locator('button[data-locale="zh"]').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('登录 SubsTracker');
    await page.locator('input[type="password"]').fill('WrongPassw0rd!');
    await page.locator('button[type="submit"]').click();
    await expect(page.getByRole('alert')).toContainText('用户名或密码错误。');
    await page.locator('button[data-locale="en"]').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to SubsTracker');

    // Correct login returns to Overview.
    await usernameInput.fill(ADMIN.username);
    await page.locator('input[type="password"]').fill(ADMIN.password);
    await page.locator('button[type="submit"]').click();
    await expect(page.getByTestId('new-subscription-btn')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(OVERVIEW_HEADING_EN);
    await waitForData(page);

    // Session persists across a reload.
    await page.reload();
    await waitForData(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(OVERVIEW_HEADING_EN);

    // The new session cookie differs from the revoked one and is accepted by the API.
    const newCookies = await context.cookies();
    const newCookie = newCookies.find((c) => c.name === SESSION_COOKIE);
    expect(newCookie?.value).toBeTruthy();
    expect(newCookie!.value).not.toBe(oldCookie!.value);
    const oldResAgain = await request.get(`${BASE_URL}/api/dashboard`, { headers: oldCookieHeader });
    expect(oldResAgain.status()).toBe(401);
    const newRes = await request.get(`${BASE_URL}/api/dashboard`, {
      headers: { Cookie: `${SESSION_COOKIE}=${newCookie!.value}` },
    });
    expect(newRes.status()).toBe(200);

    // Keep the shared cookie fresh for any later run/retry.
    sessionCookies = newCookies;
  });

  test('I. channel secrets opt out of autofill, reveal only typed values and Send test carries clearSecrets', async ({
    page,
  }) => {
    // Seed a stored Resend secret through the API so the dialog shows the stored-key controls.
    const put = await page.request.put(`${BASE_URL}/api/channels/resend`, {
      data: {
        enabled: true,
        config: {
          apiKey: 're_autofill_test_key',
          fromEmail: 'alerts@example.com',
          fromName: 'SubsTracker',
          toEmail: 'me@example.com',
        },
      },
    });
    expect(put.status()).toBe(200);

    await page.locator('.st-nav [data-view="settings"]').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
    const resendCard = page.locator('.st-channel-card').filter({ hasText: 'Resend Email' });
    await resendCard.getByRole('button', { name: 'Configure' }).click();

    const dialog = page.getByTestId('channel-dialog');
    await expect(dialog).toBeVisible();
    const secret = dialog.locator('input[name="channel-resend-apiKey"]');
    // Not a type=password field: password managers treat those as site credentials.
    await expect(secret).toHaveAttribute('type', 'text');
    await expect(secret).toHaveAttribute('autocomplete', 'off');
    await expect(secret).toHaveAttribute('data-lpignore', 'true');
    await expect(secret).toHaveAttribute('data-1p-ignore', 'true');
    await expect(secret).toHaveAttribute('data-form-type', 'other');
    await expect(dialog.locator('form')).toHaveAttribute('autocomplete', 'off');

    // A stored secret is write-only: the input starts empty with a clear placeholder, and there
    // is no useless reveal button until the user actually types a replacement value.
    await expect(secret).toHaveValue('');
    await expect(secret).toHaveAttribute('placeholder', 'Stored — enter a new value to replace');
    await expect(dialog.locator('.st-secret-toggle')).toHaveCount(0);

    // After typing a replacement, the mask can really be lifted (computed CSS), stays text, and
    // remains a non-password field for password managers.
    await secret.fill('re_new_secret_value');
    await expect(secret).toHaveClass(/st-secret-input--masked/);
    expect(await secret.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-text-security'))).toBe('disc');
    const reveal = dialog.locator('.st-secret-toggle');
    await expect(reveal).toHaveAttribute('aria-label', 'Show secret');
    await reveal.click();
    await expect(secret).not.toHaveClass(/st-secret-input--masked/);
    expect(await secret.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-text-security'))).toBe('none');
    await expect(secret).toHaveAttribute('type', 'text');
    await expect(secret).toHaveValue('re_new_secret_value');
    await expect(reveal).toHaveAttribute('aria-label', 'Hide secret');
    await expect(reveal.locator('.st-kicon.kubai-line')).toBeVisible();
    await reveal.click();
    await expect(reveal.locator('.st-kicon.kubai-line')).toBeVisible();
    await expect(secret).toHaveClass(/st-secret-input--masked/);
    expect(await secret.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-text-security'))).toBe('disc');

    // Email fields opt out too and explain the Resend verified-domain requirement.
    const fromEmail = dialog.locator('input[name="channel-resend-fromEmail"]');
    await expect(fromEmail).toHaveAttribute('type', 'email');
    await expect(fromEmail).toHaveAttribute('autocomplete', 'off');
    await expect(fromEmail).toHaveAttribute('data-form-type', 'other');
    await expect(dialog).toContainText('Use an address on a domain verified in Resend');

    // Checking "clear stored secret" must also apply to the test request (not just save).
    await dialog.getByText('Clear stored secret (applies to test and save)').click();
    await expect(dialog).toContainText('Will clear');
    await expect(secret).toBeDisabled();
    await expect(secret).toHaveValue('');
    // Hold the test request briefly so the in-flight state can be exercised: Ctrl/Cmd+Enter must
    // not bypass the busy guard and save while the test is still pending.
    const gateControl: { release?: () => void } = {};
    const gate = new Promise<void>((resolve) => {
      gateControl.release = resolve;
    });
    await page.route('**/api/channels/resend/test', async (route) => {
      await gate;
      await route.continue();
    });
    let putDuringTest = 0;
    const onRequest = (request: Request) => {
      if (request.method() === 'PUT' && request.url().endsWith('/api/channels/resend')) {
        putDuringTest += 1;
      }
    };
    page.on('request', onRequest);
    const testRequest = page.waitForRequest(
      (request) =>
        request.url().endsWith('/api/channels/resend/test') && request.method() === 'POST',
    );
    await dialog.getByRole('button', { name: 'Send test' }).click();
    await expect(dialog.getByRole('button', { name: 'Testing…' })).toBeDisabled();
    const sent = await testRequest;
    const payload = sent.postDataJSON() as {
      clearSecrets?: string[];
      config?: Record<string, unknown>;
    };
    expect(payload.clearSecrets).toEqual(['apiKey']);
    expect(payload.config?.apiKey).toBe('');
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(100);
    expect(putDuringTest).toBe(0);
    gateControl.release?.();
    page.off('request', onRequest);
    await expect(dialog.getByRole('alert')).toContainText(
      'Resend requires apiKey, fromEmail, and toEmail',
    );
    await page.unroute('**/api/channels/resend/test');

    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();

    // Leave the shared E2E database tidy: disable the channel and remove the test secret.
    const cleanup = await page.request.put(`${BASE_URL}/api/channels/resend`, {
      data: {
        enabled: false,
        config: { fromEmail: 'alerts@example.com', fromName: 'SubsTracker', toEmail: 'me@example.com' },
        clearSecrets: ['apiKey'],
      },
    });
    expect(cleanup.status()).toBe(200);
  });

  test('J. accordion is in-flow, confirm Dialog is keyboard-safe, and mobile Logs tabs stay in their card', async ({
    page,
  }) => {
    await ensureBaseSubscriptions(page);
    await page.reload();
    await waitForData(page);

    const h1 = page.getByRole('heading', { level: 1 });
    const dialog = page.getByTestId('subscription-dialog');
    const modalBody = dialog.locator('.st-modal__body');

    // --- New subscription: expand the accordion and watch every animation frame.
    await page.getByTestId('new-subscription-btn').click();
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(250); // let the modal's 200ms entrance settle
    const before = await modalBody.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(before.scrollWidth).toBeLessThanOrEqual(before.clientWidth);
    const beforeBox = await dialog.boundingBox();
    expect(beforeBox).not.toBeNull();
    expect(beforeBox!.y).toBeGreaterThanOrEqual(0);
    const closedAccordion = await dialog.locator('.acc__item').evaluate((item) => {
      const trigger = item.querySelector('.acc__trigger');
      const body = item.querySelector('.acc__body');
      if (!(trigger instanceof HTMLElement) || !(body instanceof HTMLElement)) {
        throw new Error('missing accordion trigger/body');
      }
      return {
        itemHeight: item.getBoundingClientRect().height,
        triggerHeight: trigger.getBoundingClientRect().height,
        rows: getComputedStyle(body).gridTemplateRows,
      };
    });
    expect(closedAccordion.rows).toBe('0px');
    expect(closedAccordion.itemHeight).toBeLessThanOrEqual(closedAccordion.triggerHeight + 1);

    const advanced = dialog.getByRole('button', { name: 'Advanced schedule, notes & history' });
    await expect(advanced).toHaveAttribute('aria-expanded', 'false');
    await page.evaluate(() => {
      const body = document.querySelector('.st-modal__body');
      if (!(body instanceof HTMLElement)) throw new Error('missing subscription modal body');
      const state = { maxScrollWidth: body.scrollWidth, clothFrames: 0, frames: 0, done: false };
      (window as Window & { __accordionProbe?: typeof state }).__accordionProbe = state;
      const start = performance.now();
      const tick = () => {
        state.frames += 1;
        state.maxScrollWidth = Math.max(state.maxScrollWidth, body.scrollWidth);
        if (body.querySelector('[data-cloth]')) state.clothFrames += 1;
        if (performance.now() - start < 700) requestAnimationFrame(tick);
        else state.done = true;
      };
      requestAnimationFrame(tick);
    });

    await advanced.click();
    await expect(advanced).toHaveAttribute('aria-expanded', 'true');
    await expect(dialog.getByRole('switch', { name: 'Pin to end of month' })).toBeVisible();
    await page.waitForFunction(() => {
      const state = (window as Window & { __accordionProbe?: { done?: boolean } }).__accordionProbe;
      return state?.done === true;
    });

    const animation = await page.evaluate(() => {
      const body = document.querySelector('.st-modal__body');
      const content = document.querySelector('.st-sub-dialog');
      if (!(body instanceof HTMLElement) || !(content instanceof HTMLElement)) throw new Error('missing modal content');
      const style = getComputedStyle(body);
      const state = (window as Window & {
        __accordionProbe?: { maxScrollWidth: number; clothFrames: number; frames: number; done: boolean };
      }).__accordionProbe!;
      return {
        ...state,
        scrollWidth: body.scrollWidth,
        clientWidth: body.clientWidth,
        scrollHeight: body.scrollHeight,
        contentWithPadding:
          content.getBoundingClientRect().height +
          Number.parseFloat(style.paddingTop) +
          Number.parseFloat(style.paddingBottom),
      };
    });
    expect(animation.done).toBe(true);
    expect(animation.frames).toBeGreaterThan(10);
    expect(animation.clothFrames, 'the accordion must not create a WebGL cloth').toBe(0);
    expect(animation.maxScrollWidth).toBeLessThanOrEqual(animation.clientWidth);
    expect(animation.scrollWidth).toBeLessThanOrEqual(animation.clientWidth);
    // Before the fix, a hidden DatePicker plate pushed scrollHeight from 842 to 1059.
    expect(animation.scrollHeight).toBeLessThanOrEqual(animation.contentWithPadding + 1);
    // Anchoring at the tallest-dialog centre keeps the trigger under the pointer.
    const afterBox = await dialog.boundingBox();
    expect(afterBox).not.toBeNull();
    expect(Math.abs(afterBox!.y - beforeBox!.y)).toBeLessThanOrEqual(1);

    // The DatePicker still opens inside the accordion (overflow must become visible on demand).
    const startCalendar = dialog.locator('.acc__item .cal');
    await expect(startCalendar.locator('.cal__body')).toHaveCSS('display', 'none');
    await startCalendar.locator('.cal__trigger').click();
    await expect(startCalendar).toHaveAttribute('data-visible', '');
    await expect(startCalendar.locator('.cal__body')).toBeVisible();
    await expect(dialog.locator('.acc__item .acc__body')).toHaveCSS('overflow-y', 'visible');
    await expect(dialog.locator('.acc__item .acc__inner')).toHaveCSS('overflow-y', 'visible');
    await page.keyboard.press('Escape');
    await expect(startCalendar).not.toHaveAttribute('data-visible', '');
    await expect(dialog).toBeVisible();

    // Closing the accordion returns to the original compact height without leaving a scroll gap.
    await advanced.click();
    await expect(advanced).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(() => modalBody.evaluate((el) => el.scrollHeight)).toBe(before.scrollHeight);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();

    // --- The edit modal shares the same Accordion component/state path.
    await page.locator('.dt__table tbody tr[data-id]').filter({ hasText: 'Cloudflare Pro' }).locator('td').nth(1).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.st-modal__title')).toHaveText('Cloudflare Pro');
    const editAdvanced = dialog.getByRole('button', { name: 'Advanced schedule, notes & history' });
    await editAdvanced.click();
    await expect(dialog.getByRole('switch', { name: 'Pin to end of month' })).toBeVisible();
    await expect(dialog.locator('.acc__item[data-cloth]')).toHaveCount(0);
    expect(await modalBody.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // --- Settings: choose Replace-all BEFORE picking the file (the state that used to lose focus).
    await page.locator('.st-nav [data-view="settings"]').click();
    await expect(h1).toHaveText('Settings');
    const backupResponse = await page.request.get(`${BASE_URL}/api/backup?includeChannelSecrets=0`);
    expect(backupResponse.ok()).toBeTruthy();
    const backup = await backupResponse.json();
    await page.locator('.segmented__option').filter({ hasText: 'Replace all' }).click();
    await expect(page.getByRole('button', { name: 'Replace & restore' })).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'ui-regression-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    const replace = page.getByRole('button', { name: 'Replace & restore' });
    await expect(replace).toBeEnabled();
    await replace.click();
    const confirm = page.locator('.dlg[data-open]');
    await expect(confirm).toHaveCount(1);
    await expect(confirm).toHaveRole('dialog');
    await expect(confirm.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    const confirmBox = await confirm.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, height: r.height, viewportHeight: window.innerHeight };
    });
    expect(Math.abs(confirmBox.top + confirmBox.height / 2 - confirmBox.viewportHeight / 2)).toBeLessThanOrEqual(1);
    await expect(confirm).not.toHaveAttribute('data-cloth');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(40);
    await page.keyboard.press('Enter'); // focus is back on Replace & restore; reopen inside unpop's 140ms exit
    await expect(confirm).toHaveCount(1);
    await page.waitForTimeout(250);
    await expect(confirm).toHaveAttribute('data-visible', '');
    await expect(confirm.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(replace).toBeFocused();

    // Toast also uses the lightweight path and leaves the DOM after its own hide delay.
    await page.getByRole('button', { name: 'Save preferences' }).click();
    const preferencesToast = page.locator('.toast').filter({ hasText: 'Preferences updated' });
    await expect(preferencesToast).toBeVisible();
    await expect(page.locator('.toast[data-cloth]')).toHaveCount(0);
    await preferencesToast.locator('.toast__close').click();
    await expect(preferencesToast).toHaveCount(0);

    // --- Mobile Logs: a non-empty table must scroll INSIDE its card, not widen the tab strip.
    await page.setViewportSize({ width: 390, height: 844 });
    const mockDeliveries = Array.from({ length: 12 }, (_, i) => ({
      id: `e2e-log-${i}`,
      runId: `e2e-run-${i}`,
      subscriptionId: null,
      ruleKey: 'offset:3',
      channelId: i % 2 === 0 ? 'resend' : 'ntfy',
      status: i === 2 ? 'failed' : 'sent',
      errorMessage: i === 2 ? 'HTTP 429 rate limited' : null,
      responseExcerpt: i === 2 ? null : '200 OK',
      createdAt: `2026-12-${String(15 - i).padStart(2, '0')}T08:00:00.000Z`,
    }));
    const mockRuns = Array.from({ length: 8 }, (_, i) => ({
      id: `e2e-run-${i}`,
      startedAt: `2026-12-${String(15 - i).padStart(2, '0')}T00:00:00.000Z`,
      finishedAt: `2026-12-${String(15 - i).padStart(2, '0')}T00:00:02.000Z`,
      timezone: 'Asia/Shanghai',
      localHour: 8,
      inWindow: i % 2 === 0,
      checkedCount: 2,
      matchedCount: 1,
      dedupedCount: 0,
      sentCount: 1,
      autoRenewedCount: 0,
      status: i === 3 ? 'error' : 'ok',
      reason: i === 3 ? 'Simulated failure' : '',
    }));
    await page.route('**/api/logs/deliveries*', (route) =>
      route.fulfill({ json: { items: mockDeliveries, nextBefore: null, hasMore: false } }),
    );
    await page.route('**/api/logs/scheduler*', (route) =>
      route.fulfill({ json: { items: mockRuns, nextBefore: null, hasMore: false } }),
    );
    await page.locator('.st-mobile-nav [data-view="logs"]').click();
    await expect(h1).toHaveText('Activity Logs');
    await expect(page.locator('.tabpanel[data-visible] .st-log-table tbody tr')).toHaveCount(12);

    const logLayout = async () =>
      page.evaluate(() => {
        const tabs = document.querySelector('.tabs') as HTMLElement;
        const panel = document.querySelector('.tabpanel[data-visible]') as HTMLElement;
        const wrap = panel.querySelector('.st-log-table-wrap') as HTMLElement;
        const p = panel.getBoundingClientRect();
        return {
          tabsScrollWidth: tabs.scrollWidth,
          tabsClientWidth: tabs.clientWidth,
          panelRight: p.right,
          wrapScrollWidth: wrap.scrollWidth,
          wrapClientWidth: wrap.clientWidth,
          pageScrollWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
        };
      });
    const deliveryLayout = await logLayout();
    expect(deliveryLayout.tabsScrollWidth).toBeLessThanOrEqual(deliveryLayout.tabsClientWidth);
    expect(deliveryLayout.panelRight).toBeLessThanOrEqual(390);
    expect(deliveryLayout.wrapScrollWidth).toBeGreaterThan(deliveryLayout.wrapClientWidth);
    expect(deliveryLayout.pageScrollWidth).toBeLessThanOrEqual(deliveryLayout.viewportWidth);

    await page.evaluate(() => {
      const state = { seen: false };
      (window as Window & { __tabClothSeen?: boolean }).__tabClothSeen = false;
      const tabs = document.querySelector('.tabs');
      if (!tabs) throw new Error('missing tabs');
      new MutationObserver((records) => {
        for (const record of records) {
          const target = record.target as Element;
          if (target.hasAttribute?.('data-cloth')) state.seen = true;
        }
        (window as Window & { __tabClothSeen?: boolean }).__tabClothSeen = state.seen;
      }).observe(tabs, { subtree: true, attributes: true, attributeFilter: ['data-cloth'] });
    });
    const schedulerTab = page.getByRole('tab', { name: /Scheduler Runs \(8\)/ });
    await schedulerTab.click();
    await expect(schedulerTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.tabpanel[data-visible] .st-log-table tbody tr')).toHaveCount(8);
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => (window as Window & { __tabClothSeen?: boolean }).__tabClothSeen)).toBe(false);
    const schedulerLayout = await logLayout();
    expect(schedulerLayout.tabsScrollWidth).toBeLessThanOrEqual(schedulerLayout.tabsClientWidth);
    expect(schedulerLayout.panelRight).toBeLessThanOrEqual(390);
    expect(schedulerLayout.wrapScrollWidth).toBeGreaterThan(schedulerLayout.wrapClientWidth);
    expect(schedulerLayout.pageScrollWidth).toBeLessThanOrEqual(schedulerLayout.viewportWidth);
  });

  test('K. Logs fold idle scheduler streaks, humanize deliveries, and Settings recovers from load failure', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await ensureBaseSubscriptions(page);
    await page.reload();
    await waitForData(page);

    const idleRuns = Array.from({ length: 25 }, (_, i) => {
      const dt = new Date(Date.UTC(2026, 11, 16, 13 - i, 0, 0));
      return {
        id: `k-idle-${i}`,
        startedAt: dt.toISOString(),
        finishedAt: new Date(dt.getTime() + 500).toISOString(),
        timezone: 'Asia/Shanghai',
        localHour: ((21 - i) % 24 + 24) % 24,
        inWindow: i < 13,
        checkedCount: 2,
        matchedCount: 0,
        dedupedCount: 0,
        sentCount: 0,
        autoRenewedCount: 0,
        status: 'ok',
        reason: '',
      };
    });
    const deliveries = [
      {
        id: 'k-del-1',
        runId: null,
        subscriptionId: null,
        ruleKey: 'offset_7',
        channelId: 'resend',
        status: 'sent',
        errorMessage: null,
        responseExcerpt: '200 OK',
        createdAt: '2026-12-16T08:00:00.000Z',
      },
      {
        id: 'k-del-2',
        runId: null,
        subscriptionId: null,
        ruleKey: 'overdue',
        channelId: 'telegram',
        status: 'failed',
        errorMessage: 'HTTP 401 Unauthorized',
        responseExcerpt: null,
        createdAt: '2026-12-16T07:00:00.000Z',
      },
    ];

    await page.route('**/api/logs/deliveries*', (route) =>
      route.fulfill({ json: { items: [], nextBefore: null, hasMore: false } }),
    );
    await page.route('**/api/logs/scheduler*', (route) =>
      route.fulfill({ json: { items: idleRuns, nextBefore: null, hasMore: false } }),
    );

    const nav = page.locator('.st-nav');
    await nav.locator('[data-view="logs"]').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Activity Logs');
    const emptyBody = page.locator('.tabpanel[data-visible] .tabpanel__body');
    await expect(emptyBody).toContainText('No notification delivery logs recorded yet.');
    // Hidden scheduler tab (25 runs) must not inflate the compact empty delivery panel.
    const emptyHeight = await emptyBody.evaluate((el) => el.getBoundingClientRect().height);
    expect(emptyHeight).toBeLessThan(260);

    const schedulerTab = page.getByRole('tab', { name: /Scheduler Runs \(25\)/ });
    await schedulerTab.click();
    await expect(schedulerTab).toHaveAttribute('aria-selected', 'true');
    const runRows = page.locator('.tabpanel[data-visible] .st-log-table tbody tr');
    // Latest run + 1 collapsed group of 24 routine checks.
    await expect(runRows).toHaveCount(2);
    await expect(page.locator('.tabpanel[data-visible]')).toContainText('24 routine checks with no triggers');
    await page.locator('.st-log-expand-btn').click();
    await expect(runRows).toHaveCount(26);
    await page.locator('.st-log-expand-btn').click();
    await expect(runRows).toHaveCount(2);

    // Populated Delivery Logs: readable channels, humanized rules, and failure filter.
    await page.unroute('**/api/logs/deliveries*');
    await page.route('**/api/logs/deliveries*', (route) =>
      route.fulfill({ json: { items: deliveries, nextBefore: null, hasMore: false } }),
    );
    await page.getByRole('tab', { name: /Delivery Logs/ }).click();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const deliveryRows = page.locator('.tabpanel[data-visible] .st-log-table tbody tr');
    await expect(deliveryRows).toHaveCount(2);
    await expect(deliveryRows.nth(0)).toContainText('7d before due');
    await expect(deliveryRows.nth(0)).toContainText('Resend Email');
    await expect(deliveryRows.nth(1)).toContainText('Overdue repeat');
    await expect(deliveryRows.nth(1)).toContainText('Telegram Bot');

    await page.getByRole('button', { name: 'Failed (1)' }).click();
    await expect(deliveryRows).toHaveCount(1);
    await expect(deliveryRows.first()).toContainText('HTTP 401 Unauthorized');
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await expect(deliveryRows).toHaveCount(2);

    // Settings load failure renders an error alert with Retry instead of a blank broken form.
    await page.route(
      '**/api/settings',
      (route) => route.fulfill({ status: 503, json: { error: 'Settings temporarily unavailable' } }),
      { times: 1 },
    );
    await nav.locator('[data-view="settings"]').click();
    await expect(page.locator('main [role="alert"]')).toContainText('Settings temporarily unavailable');
    await page.locator('main').getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('export-backup')).toBeVisible();
  });
});
