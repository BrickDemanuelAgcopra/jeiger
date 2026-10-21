/**
 * TASK-117s evidence: screenshots of consumer routes at phone and desktop
 * width, in the dark and the light theme.
 *
 *   node docs/evidence/task-117s/capture.mjs <origin> <label> [screen…]
 *
 * e.g. `node docs/evidence/task-117s/capture.mjs http://localhost:3100 after home home-menu`
 * writes `docs/evidence/task-117s/<label>/<screen>-<viewport>-<theme>.png`.
 *
 * The theme is chosen the way a visitor chooses it — `jg-theme` in
 * localStorage before the page loads — and the browser reports an OS *light*
 * preference throughout, so a `dark` shot taken with nothing stored would be
 * the first-visit default. Not a test, never run in CI.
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

const SCREENS = {
  home: { path: '/', async act() {} },
  'home-menu': {
    path: '/',
    async act(page) {
      const more = page.getByRole('button', { name: /^More actions for / }).first();
      await more.scrollIntoViewIfNeeded();
      await more.hover({ force: true });
      await more.click({ force: true });
      await page.getByRole('menu').first().waitFor({ state: 'visible', timeout: 5000 });
    },
  },
  'sign-in': { path: '/login', async act() {} },
  register: { path: '/register', async act() {} },
  search: { path: '/search', async act() {} },
  groups: { path: '/groups', async act() {} },
};

const screens = wanted.length > 0 ? wanted : ['home', 'home-menu'];
const outDir = join(here, label);
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const failures = [];
try {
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
