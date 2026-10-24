/**
 * TASK-117u4 (the darker orange + glass on every page) evidence, from the v3 script: consumer web screenshots, phone 390x844 @2x
 * and desktop 1440x900, the stored dark and light theme. Adapted from
 * `task-117u-web/capture.mjs`, `task-117s-groups-auth/capture.mjs` and
 * `task-117s-events/capture.mjs`, so each shot matches a `before/` one taken
 * from origin/main (1301b1ae) by those scripts.
 *
 *   DATABASE_URL=… node --experimental-strip-types \
 *     docs/evidence/task-117u-glass-final/capture-web.mjs <origin> [screen…]
 *
 * writes `docs/evidence/task-117u-glass-final/after/web-<screen>-<viewport>-<theme>.png`.
 *
 * Signed-in screens use one throwaway account registered through the real form
 * with the e2e suite's `registerThroughForm` (display-name prefix `p117g3`);
 * the event screens use a Meetup Event that account makes through the real
 * forms — a sent one with two participants on an equal split and a draft on
 * Custom % — with `cf-ipcountry: CA` / `cf-ipcity: Toronto` on every request to
 * the web origin, as the events evidence did (this local database's P57 pilot
 * rows offer Meetup creation and the schemes in that region only). Everything is
 * removed afterwards with `cleanUpEvents` and `cleanUpAccounts`. No flag,
 * config row or plan cell is touched. Not a test, never run in CI.
 */

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '../../../apps/web');
const requireFromWeb = createRequire(join(webRoot, 'package.json'));
const { chromium } = requireFromWeb('@playwright/test');

const [origin, ...wanted] = process.argv.slice(2);
if (!origin) {
  console.error('usage: capture-web.mjs <origin> [screen…]');
  process.exit(2);
}

const PREFIX = 'p117g4';
const EDGE = { 'cf-ipcountry': 'CA', 'cf-ipcity': 'Toronto' };

const VIEWPORTS = {
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
};
const THEMES = ['dark', 'light'];

const scrollBy = (y) => async (page) => {
  await page.mouse.wheel(0, y);
  await page.evaluate((dy) => window.scrollTo(0, dy), y);
};

const SCREENS = {
  home: { path: () => '/' },
  'home-scrolled': { path: () => '/', act: scrollBy(700) },
  search: { path: () => '/search' },
  business: { path: () => '/biz/staging-lakeside-loft' },
  'sign-in': { path: () => '/login' },
  settings: { path: () => '/settings', account: true },
  event: { path: (run) => `/events/${run.sent}`, account: true, edge: true, fullPage: true },
  /* TASK-117u4 extras: the pages the all-pages sweep changed most. */
  'events-list': { path: () => '/events', account: true, edge: true },
  'biz-reviews': { path: () => '/biz/staging-lakeside-loft/reviews' },
  'settings-privacy': { path: () => '/settings/privacy', account: true },
  tickets: { path: () => '/tickets', account: true },
  'cost-share': {
    path: (run) => `/events/${run.draft}/edit`,
    account: true,
    edge: true,
    async act(page) {
      await page.evaluate(() => document.getElementById('cost-share')?.scrollIntoView());
    },
  },
};

const screens = wanted.length > 0 ? wanted : Object.keys(SCREENS);
for (const name of screens) if (!SCREENS[name]) throw new Error(`unknown screen ${name}`);
// TASK-117v: `CAPTURE_OUT` points a re-capture elsewhere (docs/evidence/task-117v/after).
const outDir = process.env.CAPTURE_OUT ?? join(here, 'after');
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const run = { storageState: undefined, sent: undefined, draft: undefined };
const failures = [];
let fixtures;

async function withEdge(context) {
  // `allHeaders()`, not `headers()`: the latter leaves out the cookie, and a
  // form post without its CSRF cookie is refused.
  await context.route(`${origin}/**`, async (route) =>
    route.continue({ headers: { ...(await route.request().allHeaders()), ...EDGE } }),
  );
}

function nextWeek() {
  return new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
}

/** A Meetup Event through the real forms; answers its id on the edit page. */
async function newMeetup(page, title) {
  await page.goto('/events/new');
  const meetup = page.getByRole('radio', { name: /Meetup/u });
  if ((await meetup.count()) > 0) await meetup.check();
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u, { timeout: 60_000 });
  const id = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1];
  const details = page.getByRole('form', { name: 'Event details' });
  await details.getByLabel('Date').fill(nextWeek());
  await details.getByLabel('Start time').fill('19:00');
  await details.getByLabel('Duration (minutes)').fill('120');
  await details.getByLabel('Time zone').selectOption('America/Toronto');
  await details.getByRole('button', { name: 'Save details' }).click();
  await details.getByText('Details saved.').waitFor();
  for (const name of ['Sam', 'Alex']) {
    const add = page.getByRole('form', { name: 'Add a participant' });
    await add.getByLabel('Name').fill(name);
    await add
      .getByLabel('Email')
      .fill(`${PREFIX}-${name.toLowerCase()}-${Date.now()}@example.test`);
    await add.getByRole('button', { name: 'Add participant' }).click();
    await page
      .getByRole('list', { name: 'Participants' })
      .getByText(name, { exact: true })
      .waitFor();
  }
  return id;
}

async function costShare(page, option, shares) {
  const form = page.getByRole('form', { name: 'Cost sharing' });
  const select = form.getByLabel('How is the cost shared?');
  const labels = await select.locator('option').allTextContents();
  const label = labels.find((text) => option.test(text));
  if (label === undefined) throw new Error(`no scheme like ${option} in ${labels.join(', ')}`);
  await select.selectOption({ label });
  const override = form.getByTestId('cost-override').locator('input');
  if ((await override.count()) > 0) await override.fill(shares === undefined ? '132' : '186');
  for (const [who, pct] of Object.entries(shares ?? {})) {
    await form.getByLabel(`${who}'s share in percent`).fill(pct);
  }
  await form.getByRole('button', { name: 'Save cost sharing' }).click();
  await form.getByText('Cost sharing saved.').waitFor();
}

try {
  if (screens.some((name) => SCREENS[name].account)) {
    fixtures = await import(pathToFileURL(join(webRoot, 'e2e/support/fixtures.ts')).href);
    if (!(await fixtures.databaseIsLocal())) throw new Error('DATABASE_URL must be the local one');
    const api = await import(pathToFileURL(join(webRoot, 'e2e/support/api.ts')).href);
    const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const account = {
      email: `${PREFIX}-${unique}@example.test`,
      password: `Jeiger-P117g4-${unique}-Aa1!`,
      displayName: `${PREFIX} Ava Reyes`,
    };
    const context = await browser.newContext({ baseURL: origin });
    await withEdge(context);
    const page = await context.newPage();
    await api.registerThroughForm(page, account);
    console.log('signed in as', account.displayName);

    if (screens.some((name) => SCREENS[name].edge)) {
      run.sent = await newMeetup(page, `${PREFIX} Rooftop supper club`);
      await costShare(page, /equal/iu);
      const send = page.getByRole('form', { name: 'Send invitations' });
      await send.getByRole('button', { name: 'Send invitations' }).click();
      await page.waitForURL(new RegExp(`/events/${run.sent}$`, 'u'), { timeout: 60_000 });
      run.draft = await newMeetup(page, `${PREFIX} Gallery night`);
      await costShare(page, /custom/iu, { Organizer: '40', Sam: '30', Alex: '30' });
      console.log('events', run.sent, run.draft);
    }
    run.storageState = await context.storageState();
    await context.close();
  }

  for (const name of screens) {
    const screen = SCREENS[name];
    for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
      for (const theme of THEMES) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.deviceScaleFactor,
          isMobile: viewport.isMobile,
          hasTouch: viewport.hasTouch,
          colorScheme: 'light',
          reducedMotion: 'reduce',
          ...(screen.account ? { storageState: run.storageState } : {}),
        });
        if (screen.edge) await withEdge(context);
        await context.addInitScript((value) => {
          try {
            localStorage.setItem('jg-theme', value);
          } catch {}
        }, theme);
        const page = await context.newPage();
        const file = join(outDir, `web-${name}-${viewportName}-${theme}.png`);
        try {
          await page.goto(new URL(screen.path(run), origin).href, { waitUntil: 'networkidle' });
          if (screen.act) await screen.act(page);
          await page.waitForTimeout(400);
          await page.screenshot({ path: file, fullPage: screen.fullPage === true });
          console.log('wrote', file);
        } catch (error) {
          failures.push(`${name}/${viewportName}/${theme}: ${error.message.split('\n')[0]}`);
        } finally {
          await context.close();
        }
      }
    }
  }
} finally {
  await browser.close();
  if (fixtures !== undefined) {
    await fixtures.cleanUpEvents(PREFIX);
    await fixtures.cleanUpAccounts(PREFIX);
    console.log(`removed the ${PREFIX} events and accounts`);
  }
}
if (failures.length > 0) {
  console.error('FAILED:\n' + failures.join('\n'));
  process.exit(1);
}
