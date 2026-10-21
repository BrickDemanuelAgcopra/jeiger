/**
 * TASK-117u evidence: screenshots of consumer routes at phone and desktop
 * width, first visit / dark / light — adapted from `task-117s/capture.mjs`.
 *
 *   node docs/evidence/task-117u-web/capture.mjs <origin> <label> [screen…]
 *
 * e.g. `node docs/evidence/task-117u-web/capture.mjs http://localhost:3130 after`
 * writes `docs/evidence/task-117u-web/<label>/<screen>-<viewport>-<theme>.png`.
 *
 * The theme is chosen the way a visitor chooses it — `jg-theme` in
 * localStorage before the page loads — and the browser reports an OS *light*
 * preference throughout, so `first-visit` is the dark default.
 *
 * Signed-in screens (`notifications`, `messages`) register one throwaway
 * account through the real form (display name `P117u <unique>`, an
 * `@example.test` address) and reuse its cookies; remove it afterwards with
 * the e2e fixture `cleanUpAccounts('P117u')`. `scrolled-*` screens scroll
 * the page so the floating header sits over content. Not a test, never run
 * in CI.
 */

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const requireFromWeb = createRequire(resolve(here, '../../../apps/web/package.json'));
const { chromium } = requireFromWeb('@playwright/test');

const [origin, label, ...wanted] = process.argv.slice(2);
if (!origin || !label) {
  console.error('usage: capture.mjs <origin> <label> [screen…]');
  process.exit(2);
}

const VIEWPORTS = {
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
};

/** `stored` is what localStorage holds; `null` is a first visit. */
const THEMES = { 'first-visit': null, dark: 'dark', light: 'light' };

const scrollBy = (y) => async (page) => {
  await page.mouse.wheel(0, y);
  await page.evaluate((dy) => window.scrollTo(0, dy), y);
};

const SCREENS = {
  home: { path: '/', async act() {} },
  'home-scrolled': { path: '/', act: scrollBy(700) },
  search: { path: '/search', async act() {} },
  business: { path: '/biz/staging-lakeside-loft', async act() {} },
  'business-scrolled': { path: '/biz/staging-lakeside-loft', act: scrollBy(500) },
  product: { path: '/products/5eed0002-0000-4000-8000-000000000000', async act() {} },
  plans: { path: '/plans', async act() {} },
  legal: { path: '/legal/terms', async act() {} },
  notifications: { path: '/notifications', signedIn: true, async act() {} },
  messages: { path: '/messages', signedIn: true, async act() {} },
};

const screens =
  wanted.length > 0
    ? wanted
    : [
        'home',
        'home-scrolled',
        'search',
        'business',
        'business-scrolled',
        'product',
        'plans',
        'legal',
        'notifications',
        'messages',
      ];
const outDir = join(here, label);
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const failures = [];

/** One account for the run, registered through the form. */
async function signedInState() {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const context = await browser.newContext({ baseURL: origin });
  const page = await context.newPage();
  await page.goto('/register');
  await page.getByLabel(/display name/iu).fill(`P117u ${unique}`);
  await page.getByLabel(/email/iu).fill(`p117u-${unique}@example.test`);
  await page.getByLabel(/^password/iu).fill(`Jeiger-P117u-${unique}-Aa1!`);
  await page.getByRole('button', { name: /create account/iu }).click();
  await page.waitForURL(/\/verify-email/u, { timeout: 60_000 });
  const state = await context.storageState();
  await context.close();
  console.log('registered', `P117u ${unique}`);
  return state;
}

let storageState;
try {
  if (screens.some((name) => SCREENS[name]?.signedIn)) storageState = await signedInState();
  for (const name of screens) {
    const screen = SCREENS[name];
    if (!screen) throw new Error(`unknown screen ${name}`);
    for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
      for (const [themeName, stored] of Object.entries(THEMES)) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.deviceScaleFactor,
          isMobile: viewport.isMobile,
          hasTouch: viewport.hasTouch,
          colorScheme: 'light',
          reducedMotion: 'reduce',
          ...(screen.signedIn ? { storageState } : {}),
        });
        await context.addInitScript((value) => {
          try {
            if (value === null) localStorage.removeItem('jg-theme');
            else localStorage.setItem('jg-theme', value);
          } catch {}
        }, stored);
        const page = await context.newPage();
        const file = join(outDir, `${name}-${viewportName}-${themeName}.png`);
        try {
          await page.goto(new URL(screen.path, origin).href, { waitUntil: 'networkidle' });
          await screen.act(page);
          await page.waitForTimeout(400);
          await page.screenshot({ path: file, fullPage: false });
          console.log('wrote', file);
        } catch (error) {
          failures.push(`${name}/${viewportName}/${themeName}: ${error.message.split('\n')[0]}`);
        } finally {
          await context.close();
        }
      }
    }
  }
} finally {
  await browser.close();
}
if (failures.length > 0) {
  console.error('FAILED:\n' + failures.join('\n'));
  process.exit(1);
}
