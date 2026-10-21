/**
 * TASK-117s PR-2 evidence: screenshots of the events surfaces at phone and
 * desktop width, first visit / dark / light. Adapted from
 * `docs/evidence/task-117s/capture.mjs`.
 *
 *   node docs/evidence/task-117s-events/capture.mjs <origin> <label> <state.json> <data.json> [screen…]
 *
 * `state.json` is a Playwright storage state for the organizer (a session
 * cookie — keep it out of the repository); `data.json` is
 * `{ sent, draft, invitation }`: a sent Meetup Event, a draft one with a
 * Custom % split, and the planted link path for one participant. Both were made
 * by a throwaway setup through the real forms (prefix `p117se`) and removed
 * afterwards. The invitation screens use no session: the link is the identity.
 *
 * Every request to the web origin carries `cf-ipcountry: CA` / `cf-ipcity:
 * Toronto`, as the edge would, because this local database's pilot rows offer
 * Meetup creation and the cost-share schemes in that region only.
 * Not a test, never run in CI.
 */

import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const requireFromWeb = createRequire(resolve(here, '../../../apps/web/package.json'));
const { chromium } = requireFromWeb('@playwright/test');

const [origin, label, statePath, dataPath, ...wanted] = process.argv.slice(2);
if (!origin || !label || !statePath || !dataPath) {
  console.error('usage: capture.mjs <origin> <label> <state.json> <data.json> [screen…]');
  process.exit(2);
}
const data = JSON.parse(await readFile(dataPath, 'utf8'));

const VIEWPORTS = {
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
};

/** `stored` is what localStorage holds; `null` is a first visit. */
const THEMES = { 'first-visit': null, dark: 'dark', light: 'light' };

const SCREENS = {
  'event-new': { path: '/events/new', session: true, fullPage: false, async act() {} },
  event: { path: `/events/${data.sent}`, session: true, fullPage: true, async act() {} },
  'cost-share': {
    path: `/events/${data.draft}/edit`,
    session: true,
    fullPage: false,
    async act(page) {
      await page.locator('#cost-share').scrollIntoViewIfNeeded();
      await page.evaluate(() => document.getElementById('cost-share')?.scrollIntoView());
    },
  },
  invitation: { path: data.invitation, session: false, fullPage: true, async act() {} },
  'invitation-counter': {
    path: data.invitation,
    session: false,
    fullPage: true,
    async act(page) {
      await page
        .getByRole('form', { name: 'Answer the invitation' })
        .getByRole('button', { name: 'Counter-propose' })
        .click();
      await page
        .getByRole('group', { name: /counter/iu })
        .first()
        .waitFor({ timeout: 5000 });
    },
  },
  // Reads nothing (its query is the answer), so no answer is spent to draw it.
  'invitation-answered': {
    path: `/i/${data.sent}/answered?answer=counter&state=Sent`,
    session: false,
    fullPage: false,
    async act() {},
  },
  'my-events': { path: '/events?list=hosting', session: true, fullPage: false, async act() {} },
};

const screens = wanted.length > 0 ? wanted : Object.keys(SCREENS);
const outDir = join(here, label);
await mkdir(outDir, { recursive: true });

/** The organizer's cookies, carried from one signed-in context to the next. */
let session = JSON.parse(await readFile(statePath, 'utf8'));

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
          ...(screen.session ? { storageState: session } : {}),
        });
        await context.route(`${origin}/**`, (route) =>
          route.continue({
            headers: {
              ...route.request().headers(),
              'cf-ipcountry': 'CA',
              'cf-ipcity': 'Toronto',
            },
          }),
        );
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
          // A full-page shot taken mid-scroll paints the sticky header where
          // the viewport was, so go back to the top first.
          if (screen.fullPage) await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForTimeout(400);
          await page.screenshot({ path: file, fullPage: screen.fullPage });
          console.log('wrote', file);
        } catch (error) {
          failures.push(`${name}/${viewportName}/${themeName}: ${error.message.split('\n')[0]}`);
        } finally {
          // Refresh tokens rotate and a reused one revokes the session, so each
          // signed-in context hands its cookies on to the next.
          if (screen.session) session = await context.storageState();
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
