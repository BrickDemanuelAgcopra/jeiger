/**
 * TASK-117s PR-3 evidence: screenshots of the groups, profile, auth and
 * settings routes at phone and desktop width, in the dark and the light theme.
 * Adapted from `docs/evidence/task-117s/capture.mjs`.
 *
 *   DATABASE_URL=… node --experimental-strip-types \
 *     docs/evidence/task-117s-groups-auth/capture.mjs <origin> <label> [screen…]
 *
 * writes `docs/evidence/task-117s-groups-auth/<label>/<screen>-<viewport>-<theme>.png`.
 *
 * The signed-in screens (`profile`, `public-profile`, `settings`) need an
 * account: one is registered through the real form with the e2e suite's own
 * `registerThroughForm`, under the display-name prefix `p117s3`, and removed
 * afterwards with the suite's `cleanUpAccounts` — so `DATABASE_URL` must name
 * the local database (the fixture refuses any other host). `--experimental-strip-types`
 * is what lets this module import those TypeScript helpers as they are.
 *
 * `GROUP_SLUG` picks the group page; without it an approved public group is
 * planted with the suite's `seedGroup` (slug prefix `p117s3`) and removed with
 * `cleanUpGroups`. The theme is chosen the way a visitor chooses it —
 * `jg-theme` in localStorage before the page loads — and the browser reports
 * an OS *light* preference throughout, so `first-visit` shows the default.
 * Not a test, never run in CI.
 */

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '../../../apps/web');
const requireFromWeb = createRequire(join(webRoot, 'package.json'));
const { chromium } = requireFromWeb('@playwright/test');

const [origin, label, ...wanted] = process.argv.slice(2);
if (!origin || !label) {
  console.error('usage: capture.mjs <origin> <label> [screen…]');
  process.exit(2);
}

const PREFIX = 'p117s3';

const VIEWPORTS = {
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
};

/** `stored` is what localStorage holds; `null` is a first visit. */
const THEMES = { 'first-visit': null, dark: 'dark', light: 'light' };

/** `account: true` screens are taken signed in; `path` may depend on the run. */
const SCREENS = {
  groups: { path: () => '/groups' },
  group: { path: (run) => `/groups/${run.groupSlug}` },
  'sign-in': { path: () => '/login' },
  register: { path: () => '/register' },
  'forgot-password': { path: () => '/password/forgot' },
  profile: { path: () => '/profile', account: true },
  'public-profile': { path: (run) => `/u/${run.userId}`, account: true },
  settings: { path: () => '/settings', account: true },
};

const screens =
  wanted.length > 0
    ? wanted
    : ['groups', 'group', 'sign-in', 'register', 'profile', 'public-profile', 'settings'];
for (const name of screens) if (!SCREENS[name]) throw new Error(`unknown screen ${name}`);

const outDir = join(here, label);
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const run = { groupSlug: process.env['GROUP_SLUG'], userId: undefined, storageState: undefined };
const failures = [];
let fixtures;

try {
  const needsDb =
    screens.some((name) => SCREENS[name].account) ||
    (screens.includes('group') && run.groupSlug === undefined);
  if (needsDb) {
    fixtures = await import(pathToFileURL(join(webRoot, 'e2e/support/fixtures.ts')).href);
    if (!(await fixtures.databaseIsLocal())) throw new Error('DATABASE_URL must be the local one');
  }

  if (screens.includes('group') && run.groupSlug === undefined) {
    // An approved public group, planted with the suite's own fixture.
    run.groupSlug = `${PREFIX}-${Date.now().toString(36)}`;
    await fixtures.seedGroup({
      name: `${PREFIX} Canal Walkers`,
      slug: run.groupSlug,
      visibility: 'public',
    });
  }
  console.log('group page:', run.groupSlug);

  if (screens.some((name) => SCREENS[name].account)) {
    const api = await import(pathToFileURL(join(webRoot, 'e2e/support/api.ts')).href);

    const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const account = {
      email: `${PREFIX}-${unique}@example.test`,
      password: `Jeiger-P117s3-${unique}-Aa1!`,
      displayName: `${PREFIX} ${unique}`,
    };
    const context = await browser.newContext({ baseURL: origin });
    const page = await context.newPage();
    await api.registerThroughForm(page, account);
    run.storageState = await context.storageState();
    await context.close();
    run.userId = await fixtures.userIdByDisplayName(account.displayName);
    // Registration writes no `profiles` row, and `/u/:id` is a 404 without one (q678).
    await fixtures.seedProfileRow(run.userId);
    console.log('signed in as', account.displayName);
  }

  for (const name of screens) {
    const screen = SCREENS[name];
    for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
      for (const [themeName, stored] of Object.entries(THEMES)) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.deviceScaleFactor,
          isMobile: viewport.isMobile,
          hasTouch: viewport.hasTouch,
          colorScheme: 'light',
          reducedMotion: 'reduce',
          ...(screen.account ? { storageState: run.storageState } : {}),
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
          await page.goto(new URL(screen.path(run), origin).href, { waitUntil: 'networkidle' });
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
  if (fixtures !== undefined) {
    await fixtures.cleanUpAccounts(PREFIX);
    await fixtures.cleanUpGroups(PREFIX);
    console.log(`removed the ${PREFIX} accounts and groups`);
  }
}
if (failures.length > 0) {
  console.error('FAILED:\n' + failures.join('\n'));
  process.exit(1);
}
