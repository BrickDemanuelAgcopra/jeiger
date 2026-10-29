/**
 * P81b's acceptance criteria, end to end, across both apps:
 *
 * > choose a slot → hold → confirm → the book shows it; join the waitlist →
 * > notify → the status page says the table is ready.
 *
 * ## Two apps, two people
 *
 * The restaurant half runs in this app (the dashboard, `baseURL`); the guest
 * half runs in `apps/web` at `WEB_E2E_BASE_URL`, in its own browser context
 * with its own cookies — a host at a stand and somebody on a phone, which is
 * what the criteria describe. The spec skips with the commands when the
 * consumer app is not serving, the posture every spec here takes.
 *
 * ## Everything goes through the forms this task built
 *
 * The restaurant's terms, its shift and its seating area are saved through the
 * console; the table is chosen, held and confirmed through the Reserve page;
 * the line is joined through the Join Waitlist page and worked from the
 * queue. Nothing is planted by SQL except the two things a fresh database
 * cannot give anybody — the plan's capabilities and the `restaurant` flag,
 * both written the way an administrator would and both recorded in
 * `openRestaurant`. The owner's account is never promoted: it stays
 * `consumer`, and the business's plans apply through the plan holder
 * (ADR-176, TASK-198b).
 *
 * ## The fee assertion that is not there
 *
 * Confirming does not charge anything and neither does cancelling: the
 * policy's fees are **recorded** on the row (PRD §12 q537). So the spec
 * asserts the booking exists and the book shows it, and makes no claim about
 * money, because there is none to make.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  openRestaurant,
  restoreRestaurant,
  type RestaurantFlags,
  apiIsUp,
  claimAndApprove,
  cleanUp,
  databaseIsLocal,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p81res';
const WEB_BASE_URL = process.env['WEB_E2E_BASE_URL'] ?? 'http://localhost:3000';

interface Fixtures {
  readonly owner: Account;
  readonly guest: Account;
  readonly businessId: string;
  readonly slug: string;
  readonly previousFlag: RestaurantFlags;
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
  const slug = `${PREFIX}-old-hall-${unique}`;
  const owner = await seedAccount(`${PREFIX}own`);
  const operator = await seedStaff(`${PREFIX}ops`, 'super_admin');
  const category = await seedCategory(`${PREFIX}-restaurants-${unique}`);
  const listing = await seedUnclaimedBusiness({
    name: `${PREFIX} The Old Hall ${unique}`,
    slug,
    categoryId: category.id,
  });

  await claimAndApprove({ claimant: owner, operator, businessId: listing.id });
  const previousFlag = await openRestaurant(owner.userId);

  fixtures = {
    owner,
    guest: await seedAccount(`${PREFIX}gst`),
    businessId: listing.id,
    slug,
    previousFlag,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  // A flag left on would silently change what the next suite sees.
  await restoreRestaurant(fixtures.previousFlag);
  await cleanUp(PREFIX);
});

/** Sign in to the consumer app in a context of its own. */
async function guestPage(browser: Browser, guest: Account): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_BASE_URL });
  const page = await context.newPage();
  await page.goto('/login');

  const form = page.locator('form').filter({
    has: page.getByRole('button', { name: /^sign in$/iu }),
  });
  await form.getByLabel(/email/iu).fill(guest.email);
  await form.getByLabel(/password/iu).fill(guest.password);
  await form.getByRole('button', { name: /^sign in$/iu }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 60_000 });
  return page;
}

/**
 * Open the restaurant: a seating area, a shift that covers every day, and the
 * terms turned on — through the console's own forms.
 *
 * The area comes **first** and deliberately: since P81a's self-review, a
 * restaurant with no active seating area cannot be "accepting" at all, because
 * one that was answered `full` to every slot and told guests it was booked out
 * when it had simply never been set up.
 */
async function openTheRestaurant(page: Page, businessId: string): Promise<void> {
  await page.goto(`/b/${businessId}/reservations/areas`);
  await page.getByTestId('area-0-name').fill('Dining room');
  await page.getByTestId('area-0-covers').fill('40');
  await page.getByTestId('areas-save').click();
  await expect(page.getByText('Saved.').first()).toBeVisible({ timeout: 30_000 });

  await page.goto(`/b/${businessId}/reservations/shifts`);
  await page.getByTestId('shift-0-name').fill('All day');
  /*
   * 00:00–24:00 every day, for the reason `seedListing` gives about hours: a
   * shift that happened to miss the hour the suite runs in would assert
   * nothing about availability. `24:00` is the end-of-day marker the engine
   * reads — `00:00` would mean "closes twenty-four hours later".
   *
   * One at a time, deliberately. `fill()` focuses the field before setting it,
   * so fourteen of them in a `Promise.all` race for the focus and some land
   * empty — which this spec found as "every open and close time has to be a
   * time" on a grid that looked filled in.
   */
  for (const day of ['0', '1', '2', '3', '4', '5', '6']) {
    // oxlint-disable-next-line no-await-in-loop -- see above: fills must not race.
    await page.locator(`input[name="shift-0-day-${day}-opens-0"]`).fill('00:00');
    // oxlint-disable-next-line no-await-in-loop -- see above.
    await page.locator(`input[name="shift-0-day-${day}-closes-0"]`).fill('24:00');
  }
  await page.getByTestId('shifts-save').click();
  await expect(page.getByText('Saved.').first()).toBeVisible({ timeout: 30_000 });

  await page.goto(`/b/${businessId}/reservations/settings`);
  await page.getByTestId('settings-accepting').check();
  await page.getByTestId('settings-waitlist-open').check();
  await page.getByTestId('settings-save').click();
  await expect(page.getByText('Saved.').first()).toBeVisible({ timeout: 30_000 });
}

test('choose a slot → hold → confirm → the book shows it', async ({ page, browser }) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(300_000);

  const { owner, guest, businessId, slug } = fixtures;

  await signIn(page, owner);
  await openTheRestaurant(page, businessId);

  /* ------------------------------------------------- the guest chooses a time */

  // Tomorrow in the restaurant's own zone (the fixture writes Europe/London):
  // today's slots run out late in the London evening and both screens default
  // to today, so an unpinned day failed this spec in the last hours of every
  // day (found at TASK-096). "Arrive" is offered at any time before the visit.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(
    new Date(Date.now() + 86_400_000),
  );
  const guestView = await guestPage(browser, guest);
  await guestView.goto(`/biz/${slug}/reserve?date=${day}`);

  await guestView.getByTestId('reserve-party').selectOption('2');
  await guestView.getByTestId('reserve-show-times').click();

  // Every time offered is one the hold would accept — `reservationSlots` *is*
  // `reservationFit` over a date — so taking the first is not a gamble.
  const slot = guestView.getByTestId('reserve-slot').filter({ visible: true }).first();
  await expect(slot).toBeVisible({ timeout: 30_000 });
  const slotLabel = (await slot.textContent())?.trim() ?? '';
  await slot.click();

  /* ------------------------------------------------------------ hold, then confirm */

  // The hold's id is in the URL, which is what lets a reload survive it.
  await guestView.waitForURL(/[?&]hold=/u, { timeout: 60_000 });
  await expect(guestView.getByTestId('confirm-form')).toBeVisible({ timeout: 30_000 });
  await expect(guestView.getByTestId('hold-countdown')).toBeVisible();

  await guestView.getByTestId('confirm-name').fill('Ada Lovelace');
  await guestView.getByTestId('confirm-phone').fill('+447700900123');
  await guestView.getByTestId('confirm-requests').fill('By the window if you can');
  await guestView.getByRole('button', { name: /confirm the booking/iu }).click();

  // The confirmation navigates to the booking's own page — the P52 rule.
  await guestView.waitForURL(/\/reservations\/[0-9a-f-]{36}/u, { timeout: 60_000 });
  await expect(guestView.getByTestId('just-booked')).toBeVisible({ timeout: 30_000 });

  const code = (await guestView.getByTestId('reservation-code').textContent())?.trim() ?? '';
  expect(code, 'the booking has a confirmation code').toMatch(/^[A-Z0-9]{6}$/u);

  /* ----------------------------------------------------- the book shows it */

  await page.goto(`/b/${businessId}/reservations?date=${day}`);
  const card = page.getByTestId('reservation-card').filter({ hasText: 'Ada Lovelace' }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText(code);
  await expect(card.getByTestId('reservation-status')).toContainText('Confirmed');
  // The time the guest picked, in the restaurant's own clock on both screens.
  await expect(card.getByTestId('reservation-slot')).toContainText(slotLabel);

  /*
   * And the host can work it: "Arrived" is offered on a confirmed booking,
   * because `hostReservationActionsFor` is the same transition table the
   * service asks. "No-show" is not, because the grace after the start has not
   * passed — a button that answered `too_early` would be one nobody can act on.
   */
  const actions = card.locator('xpath=following-sibling::*[1]');
  await expect(actions.getByTestId('reservation-action-arrive')).toBeVisible();
  await expect(actions.getByTestId('reservation-action-no_show')).toHaveCount(0);

  await actions.getByTestId('reservation-action-arrive').click();
  await expect(
    page.getByTestId('reservation-card').filter({ hasText: 'Ada Lovelace' }).first(),
  ).toHaveAttribute('data-status', 'arrived', { timeout: 30_000 });

  await guestView.context().close();
});

test('join the waitlist → notify → the status page says the table is ready', async ({
  page,
  browser,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(300_000);

  const { owner, guest, businessId, slug } = fixtures;

  await signIn(page, owner);
  await openTheRestaurant(page, businessId);

  /* ------------------------------------------------------- the guest joins */

  const guestView = await guestPage(browser, guest);
  await guestView.goto(`/biz/${slug}/waitlist`);
  await expect(guestView.getByTestId('waitlist-summary')).toBeVisible({ timeout: 30_000 });

  await guestView.getByTestId('join-name').fill('Grace Hopper');
  await guestView.getByTestId('join-party').fill('2');
  await guestView.getByRole('button', { name: /join the line/iu }).click();

  await expect(guestView.getByTestId('waitlist-joined')).toBeVisible({ timeout: 30_000 });
  await expect(guestView.getByTestId('waitlist-position')).toContainText('1');

  // The place in line, on the page every waitlist message links this account to.
  await guestView.getByTestId('waitlist-watch').click();
  await guestView.waitForURL(/\/waitlist\/[0-9a-f-]{36}/u, { timeout: 60_000 });
  await expect(guestView.getByTestId('waitlist-waiting')).toBeVisible({ timeout: 30_000 });

  /* --------------------------------------------- the restaurant tells them */

  await page.goto(`/b/${businessId}/reservations/waitlist`);
  const party = page.getByTestId('waitlist-party').filter({ hasText: 'Grace Hopper' }).first();
  await expect(party).toBeVisible({ timeout: 30_000 });
  await expect(party.getByTestId('waitlist-status')).toContainText('Waiting');

  // A table is free: the server walks the line under its own lock and answers
  // who is next. The console does not choose.
  await page.getByTestId('notify-next').click();
  await expect(
    page.getByTestId('waitlist-party').filter({ hasText: 'Grace Hopper' }).first(),
  ).toHaveAttribute('data-status', 'notified', { timeout: 30_000 });

  /* ------------------------------------------ the status page says so */

  // The page polls, but the spec reloads rather than waiting twenty seconds
  // for a tick: what is being asserted is the *page*, not its interval.
  await guestView.reload();
  await expect(guestView.getByTestId('waitlist-ready')).toBeVisible({ timeout: 30_000 });
  await expect(guestView.getByTestId('waitlist-status')).toHaveAttribute('data-status', 'notified');

  /*
   * And the party cannot be told twice: `waitlistHostActionsFor` withholds
   * "Tell them" once a party is notified, because a second "your table is
   * ready" is the failure the told-once rule exists to prevent.
   */
  const notified = page.getByTestId('waitlist-party').filter({ hasText: 'Grace Hopper' }).first();
  await expect(notified.getByTestId('waitlist-action-notify')).toHaveCount(0);
  await expect(notified.getByTestId('waitlist-action-seat')).toBeVisible();

  await guestView.context().close();
});
