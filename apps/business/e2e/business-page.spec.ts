/**
 * P82b's acceptance criteria, end to end, across both apps:
 *
 * > schedule a post → it appears on the page at its instant; grant `branding`
 * > → the logo and the custom CTA appear.
 *
 * ## Two apps, and the claim is about the consumer one
 *
 * Both criteria are written about **what a visitor sees**, so the writing half
 * runs in this app (the dashboard, `baseURL`) and the reading half in
 * `apps/web` at `WEB_E2E_BASE_URL`, in its own browser context with no session
 * — a business owner at a desk and a stranger with a link, which is what §25's
 * two columns describe. The spec skips with the commands when the consumer app
 * is not serving, the posture every cross-app spec here takes.
 *
 * ## "At its instant" without a worker, and why that is still the claim
 *
 * Publishing a scheduled post is a **delayed BullMQ job**, drained by
 * `api-worker` and by `business.post_sweep_cron` — neither of which the local
 * e2e stack runs, and waiting ten minutes for a cron is not a test. So this
 * spec asserts the half a browser can prove and the half the API decides:
 *
 * 1. a post scheduled for the future is **not** on the public page; then
 * 2. moving its instant into the past publishes it **inline** — the same
 *    `publishDueAt` the scheduler asks — and it is on the page.
 *
 * That is the instant deciding, through the real routes, and it exercises the
 * reschedule path where P82a's BullMQ trap lives (a key that did not carry the
 * instant made moving `publishAt` a silent no-op). The *timer* itself is
 * proven by P82a's executed integration suite against a live PostgreSQL —
 * 16/16, including "a scheduled post publishes at its instant exactly once".
 *
 * ## The flags are written the way an administrator would
 *
 * `page_upgrades`, `business_posts` and `portfolio` all ship **off**, as
 * CLAUDE.md requires, and `allowPageUpgrades` turns them on and records what
 * they were. `business_posts` matters more than the other two here: nothing
 * read it until P82b wired `BusinessPostService.flagOn`, so a spec that forgot
 * it would have passed while proving nothing about the gate.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  allowPageUpgrades,
  apiIsUp,
  claimAndApprove,
  cleanUp,
  databaseIsLocal,
  ONE_PIXEL_PNG,
  photoIdsOf,
  restorePageUpgrades,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p82page';
const WEB_BASE_URL = process.env['WEB_E2E_BASE_URL'] ?? 'http://localhost:3000';

interface Fixtures {
  readonly owner: Account;
  readonly businessId: string;
  readonly slug: string;
  readonly previousFlags: Readonly<Record<string, string>>;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

async function webIsUp(): Promise<boolean> {
  try {
    const response = await fetch(`${WEB_BASE_URL}/api/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** A stranger's browser: no session, no cookies from the dashboard. */
async function visitor(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  if (!(await webIsUp())) {
    skipReason =
      `This spec also drives apps/web. Serve it at ${WEB_BASE_URL} first:\n` +
      '  pnpm --filter @jeiger/web build && node apps/web/scripts/serve-standalone.mjs 3000\n' +
      'or set WEB_E2E_BASE_URL.';
    return;
  }

  await cleanUp(PREFIX);

  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const slug = `${PREFIX}-atelier-${unique}`;
  const owner = await seedAccount(`${PREFIX}own`);
  const operator = await seedStaff(`${PREFIX}ops`, 'super_admin');
  const category = await seedCategory(`${PREFIX}-studios-${unique}`);
  const listing = await seedUnclaimedBusiness({
    name: `${PREFIX} The Atelier ${unique}`,
    slug,
    categoryId: category.id,
  });

  await claimAndApprove({ claimant: owner, operator, businessId: listing.id });

  fixtures = {
    owner,
    businessId: listing.id,
    slug,
    previousFlags: await allowPageUpgrades(owner.userId),
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await restorePageUpgrades(fixtures.previousFlags);
  await cleanUp(PREFIX);
});

test.beforeEach(() => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
});

test('a post scheduled for later is not on the page until its instant', async ({
  page,
  browser,
}) => {
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(180_000);

  await signIn(page, seeded.owner);
  await page.goto(`/b/${seeded.businessId}/posts`);

  const title = `Winter hours ${Date.now().toString(36)}`;

  /*
   * An hour ahead, in the **listing's** zone — the form's boxes are wall clocks
   * and the Server Action resolves them with the hours engine's own
   * `instantOfZoned`. Europe/London is what `seedUnclaimedBusiness` gives the
   * listing, and the assertion below does not depend on which zone it is: what
   * matters is that the instant has not arrived.
   */
  await page.getByLabel(/^title$/iu).fill(title);
  await page.getByLabel(/goes live/iu).fill(localWallClock(60 * 60 * 1000));
  await page.getByRole('button', { name: /save post/iu }).click();
  await expect(page.getByText(/^saved\.$/iu)).toBeVisible({ timeout: 30_000 });

  // The console shows it as scheduled — the lifecycle column, not the review one.
  await page.reload();
  await expect(page.getByText(/^scheduled$/iu).first()).toBeVisible();

  // And a stranger does not see it: the public read is `published` only.
  const reader = await visitor(browser);
  await reader.goto(`${WEB_BASE_URL}/biz/${seeded.slug}/posts`);
  await expect(reader.getByText(title)).toHaveCount(0);
  await reader.close();

  /*
   * Move the instant into the past. `publishDueAt` answers `null` for an
   * instant already gone, so the same route that schedules publishes inline —
   * which is what makes this the instant deciding rather than a button.
   */
  await page
    .getByRole('link', { name: /editing a post/iu })
    .first()
    .click();
  await expect(page.getByLabel(/^title$/iu)).toHaveValue(title);
  await page.getByLabel(/goes live/iu).fill(localWallClock(-60 * 1000));
  await page.getByRole('button', { name: /save changes/iu }).click();
  await expect(page.getByText(/^saved\.$/iu)).toBeVisible({ timeout: 30_000 });

  // Now it is on the page, and on its own deep link — the path the seeded
  // notification copy sends every follower to.
  const afterwards = await visitor(browser);
  await afterwards.goto(`${WEB_BASE_URL}/biz/${seeded.slug}/posts`);
  await expect(afterwards.getByText(title)).toBeVisible({ timeout: 30_000 });

  /*
   * And on its own deep link — the path the seeded notification copy sends
   * every follower to. `level: 1` is what distinguishes that page from the
   * list: the card's title is an `<h2>` inside a link there and an `<h1>`
   * here, so a heading assertion alone would pass without navigating.
   */
  await afterwards.getByRole('link', { name: title }).click();
  await afterwards.waitForURL(new RegExp(`/biz/${seeded.slug}/posts/[0-9a-f-]{36}$`, 'u'), {
    timeout: 30_000,
  });
  await expect(afterwards.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await afterwards.close();
});

test('granting branding puts the logo and the custom button on the page', async ({
  page,
  browser,
}) => {
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(180_000);

  await signIn(page, seeded.owner);

  // A photo to be the logo. Through the Photos page, so the `MED-1` pipeline
  // runs — the API refuses a logo that is not one of the listing's own images.
  await page.goto(`/b/${seeded.businessId}/media`);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: ONE_PIXEL_PNG,
  });
  await expect
    .poll(async () => (await photoIdsOf(seeded.businessId)).length, { timeout: 60_000 })
    .toBeGreaterThan(0);

  await page.goto(`/b/${seeded.businessId}/listing`);

  /*
   * A custom CTA is a **label over an action**, never a URL (PRD §12 q503) —
   * and a CTA naming an action *this* listing cannot offer does not render,
   * because `resolveCustomCta` asks the same `resolveBusinessActions` the rest
   * of the action row does. Both halves are asserted, starting with the half
   * that renders nothing: `seedUnclaimedBusiness` gives a listing an address
   * and a pin and **no phone number**, so `call` is hidden.
   */
  const unavailable = `Ring the studio ${Date.now().toString(36).slice(-4)}`;
  await page.getByLabel(/^logo$/iu).selectOption({ index: 1 });
  await page.getByLabel(/^custom button$/iu).selectOption('call');
  await page.getByLabel(/button wording/iu).fill(unavailable);
  await page.getByRole('button', { name: /save page/iu }).click();
  await expect(page.getByText(/^saved\.$/iu)).toBeVisible({ timeout: 30_000 });

  const early = await visitor(browser);
  await early.goto(`${WEB_BASE_URL}/biz/${seeded.slug}`);
  await expect(early.getByText(unavailable)).toHaveCount(0);
  await early.close();

  // `directions` this listing *can* offer: the pin is a real London coordinate.
  const label = `Find the studio ${Date.now().toString(36).slice(-4)}`;
  await page.goto(`/b/${seeded.businessId}/listing`);
  await page.getByLabel(/^custom button$/iu).selectOption('directions');
  await page.getByLabel(/button wording/iu).fill(label);
  await page.getByRole('button', { name: /save page/iu }).click();
  await expect(page.getByText(/^saved\.$/iu)).toBeVisible({ timeout: 30_000 });

  const reader = await visitor(browser);
  await reader.goto(`${WEB_BASE_URL}/biz/${seeded.slug}`);

  /*
   * The logo replaces the initial: an `<img>` whose `alt` is the business's
   * name, because the logo *is* the name for somebody who recognises it. The
   * initial fallback is `aria-hidden`, so its absence is what this asserts.
   */
  await expect(
    reader.getByRole('img', { name: new RegExp(`${PREFIX} The Atelier`, 'iu') }),
  ).toBeVisible({ timeout: 30_000 });

  // And the custom wording is on the action row, on the button it renamed.
  // A `geo:` destination is a bare `<a>` rather than a `next/link`, so the
  // assertion is on the text rather than on a typed route.
  await expect(reader.getByText(label)).toBeVisible();
  await reader.close();

  /*
   * Clearing is never plan-gated, and it is not destructive: the photo stays
   * in the gallery and the page goes back to the initial.
   */
  await page.goto(`/b/${seeded.businessId}/listing`);
  await page.getByRole('button', { name: /remove branding/iu }).click();
  await expect(page.getByText(/^removed\.$/iu)).toBeVisible({ timeout: 30_000 });

  const afterwards = await visitor(browser);
  await afterwards.goto(`${WEB_BASE_URL}/biz/${seeded.slug}`);
  await expect(afterwards.getByText(label)).toHaveCount(0);
  expect((await photoIdsOf(seeded.businessId)).length).toBeGreaterThan(0);
  await afterwards.close();
});

/**
 * A `datetime-local` value, offset from now, in the listing's zone.
 *
 * Built from the browser-independent parts of an ISO string in Europe/London —
 * the zone `seedUnclaimedBusiness` gives every listing it makes — because the
 * form's boxes are wall clocks in the *place's* zone and the test runner's own
 * zone is nobody's business.
 */
function localWallClock(offsetMs: number): string {
  const instant = new Date(Date.now() + offsetMs);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(instant);
  const of = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  const hour = of('hour') === '24' ? '00' : of('hour');
  return `${of('year')}-${of('month')}-${of('day')}T${hour}:${of('minute')}`;
}
