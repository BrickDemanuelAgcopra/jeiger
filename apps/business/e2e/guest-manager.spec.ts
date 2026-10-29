/**
 * P97c's acceptance, end to end:
 *
 * > Playwright on the console with the add-on granted and revoked (setup
 * > refused, working the floor not); the kiosk's languages and requests.
 *
 * ## Serial, because a floor is set up once and then worked
 *
 * The first test draws a room, a section and two tables through the Floor
 * plans forms with the Guest Manager add-on on the default plan, then works a
 * walk-in through seat → course → clear → mark clean on the Floor tab. The
 * second revokes the add-on and asserts both halves of ADR-130 §2: a new table
 * is **refused** with the API's own sentence, while seating, clearing and
 * blocking the tables the restaurant already has keep working. The third sets
 * up a kiosk with a second language and joins the line from it in Spanish,
 * tapping a request, and reads what the API **stored** (the row's `locale` and
 * `requests`) as well as what the host's screen says.
 *
 * ## What is planted, and put back
 *
 * The same three things a fresh database gives nobody, as P81b's spec plants
 * them (`openRestaurant`: the plan cells, the `restaurant` flag and the plan
 * holder — the owner stays a `consumer` account, ADR-176), plus the `guest_manager` cell — read first and restored
 * after, because the default plan is every account's (the P89b rule).
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  openRestaurant,
  restoreRestaurant,
  type RestaurantFlags,
  apiAs,
  apiIsUp,
  claimAndApprove,
  cleanUp,
  databaseIsLocal,
  defaultPlanCell,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  STACK_REQUIRED,
  waitlistPartyRow,
  type Account,
} from './support/fixtures';

const PREFIX = 'p97cgm';
const BASE_URL =
  process.env['BUSINESS_E2E_BASE_URL'] ??
  `http://localhost:${process.env['BUSINESS_E2E_PORT'] ?? 3002}`;

interface Fixtures {
  readonly owner: Account;
  readonly businessId: string;
  readonly previousFlag: RestaurantFlags;
  readonly previousCell: unknown;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  await cleanUp(PREFIX);

  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const owner = await seedAccount(`${PREFIX}own`);
  const operator = await seedStaff(`${PREFIX}ops`, 'super_admin');
  const category = await seedCategory(`${PREFIX}-restaurants-${unique}`);
  const listing = await seedUnclaimedBusiness({
    name: `${PREFIX} The Long Room ${unique}`,
    slug: `${PREFIX}-long-room-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId: listing.id });

  const previousFlag = await openRestaurant(owner.userId);
  const previousCell = await defaultPlanCell('guest_manager');
  await setDefaultPlanCell('guest_manager', true, [owner.userId]);

  fixtures = { owner, businessId: listing.id, previousFlag, previousCell };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await setDefaultPlanCell('guest_manager', fixtures.previousCell, [fixtures.owner.userId]);
  await restoreRestaurant(fixtures.previousFlag);
  await cleanUp(PREFIX);
});

/** WCAG 2.1 AA on the page as it stands; `color-contrast` is P28's palette question (`a11y.spec.ts`). */
async function expectAccessible(page: Page): Promise<void> {
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(axe.violations).toEqual([]);
}

/** The floor as the API holds it — the assertion behind every screen check. */
async function floorTables(owner: Account, businessId: string): Promise<Map<string, string>> {
  const response = await apiAs(owner, `/businesses/${businessId}/floor`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    tables: { label: string; status: string; archived: boolean }[];
  };
  return new Map(body.tables.filter((t) => !t.archived).map((t) => [t.label, t.status]));
}

/** A table on the Floor tab's map, by its label; visible only (P52: hidden twins). */
function mapTable(page: Page, label: string) {
  return page
    .getByTestId('floor-table')
    .filter({ visible: true })
    .and(page.locator(`[data-table-label="${label}"]`));
}

async function chooseTable(page: Page, businessId: string, label: string): Promise<void> {
  await page.goto(`/b/${businessId}/reservations/floor`);
  await mapTable(page, label).click();
  await page.waitForURL(/[?&]table=/u, { timeout: 30_000 });
  await expect(page.getByTestId('floor-selected').filter({ visible: true })).toBeVisible({
    timeout: 30_000,
  });
}

async function addTable(
  page: Page,
  businessId: string,
  table: { label: string; x: string; section?: string },
): Promise<void> {
  await page.goto(`/b/${businessId}/reservations/floor-plans`);
  const form = page.locator('form').filter({ has: page.getByTestId('table-new-save') });
  // One at a time and read back: `fill()` focuses first, and WebKit may empty a
  // controlled field after it (the P81b and P88d rules).
  for (const [id, value] of [
    ['table-new-label', table.label],
    ['table-new-max', '4'],
    ['table-new-x', table.x],
    ['table-new-y', '50'],
    ['table-new-width', '120'],
    ['table-new-height', '120'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- fills must not race.
    await expect(async () => {
      await form.getByTestId(id).fill(value);
      await expect(form.getByTestId(id)).toHaveValue(value);
    }).toPass();
  }
  await form.getByTestId('table-new-shape').selectOption('round');
  if (table.section !== undefined) {
    await form.getByTestId('table-new-section').selectOption({ label: table.section });
  }
  await form.getByTestId('table-new-save').click();
}

test('with the add-on: draw a room, then seat, course, clear and ready a table', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(300_000);
  const { owner, businessId } = fixtures;

  await signIn(page, owner);

  /* ------------------------------------------------------------- set it up */

  await page.goto(`/b/${businessId}/reservations/floor`);
  await expect(page.getByTestId('floor-open-plans')).toBeVisible({ timeout: 30_000 });

  await page.goto(`/b/${businessId}/reservations/floor-plans`);
  await page.getByTestId('plan-new-name').fill('Main room');
  await page.getByTestId('plan-new-width').fill('1000');
  await page.getByTestId('plan-new-height').fill('600');
  await page.getByTestId('plan-new-save').click();
  await expect(page.getByTestId('plan-row').filter({ visible: true })).toHaveCount(1, {
    timeout: 30_000,
  });

  await page.getByTestId('section-new-name').fill('Window');
  await page.getByTestId('section-new-colour').fill('#336699');
  await page.getByTestId('section-new-save').click();
  await expect(page.getByTestId('section-row').filter({ visible: true })).toHaveCount(1, {
    timeout: 30_000,
  });

  await addTable(page, businessId, { label: 'T1', x: '50', section: 'Window' });
  await expect(page.getByTestId('floor-table').filter({ visible: true })).toHaveCount(1, {
    timeout: 30_000,
  });
  await addTable(page, businessId, { label: 'T2', x: '400' });
  await expect(page.getByTestId('floor-table').filter({ visible: true })).toHaveCount(2, {
    timeout: 30_000,
  });
  expect(await floorTables(owner, businessId)).toEqual(
    new Map([
      ['T1', 'available'],
      ['T2', 'available'],
    ]),
  );
  await expectAccessible(page);

  /* ------------------------------------------------------------- work it */

  await chooseTable(page, businessId, 'T1');
  await expectAccessible(page);
  // Only what `tableAction` accepts from `available`: block, never mark clean.
  await expect(page.getByTestId('floor-action-block').filter({ visible: true })).toBeVisible();
  await expect(page.getByTestId('floor-action-mark_clean')).toHaveCount(0);

  // The chosen table is ticked already; a walk-in needs only its size.
  await page.getByTestId('floor-seat-size').fill('2');
  await page.getByTestId('floor-seat').click();
  await expect(mapTable(page, 'T1')).toHaveAttribute('data-status', 'seated', { timeout: 30_000 });
  expect((await floorTables(owner, businessId)).get('T1')).toBe('seated');

  await chooseTable(page, businessId, 'T1');
  await expect(page.getByTestId('floor-seating').filter({ visible: true })).toContainText('2');
  // A seated table draws the course and clear controls — the busiest the panel gets.
  await expectAccessible(page);
  await page.getByTestId('floor-course').filter({ visible: true }).selectOption('mains');
  await page.getByTestId('floor-course-save').filter({ visible: true }).click();
  await expect(page.getByText('Saved.').first()).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByTestId('floor-course').filter({ visible: true })).toHaveValue('mains');

  await page.getByTestId('floor-clear-cleaning').filter({ visible: true }).click();
  await expect(mapTable(page, 'T1')).toHaveAttribute('data-status', 'cleaning', {
    timeout: 30_000,
  });

  await chooseTable(page, businessId, 'T1');
  await page.getByTestId('floor-action-mark_clean').filter({ visible: true }).click();
  await expect(mapTable(page, 'T1')).toHaveAttribute('data-status', 'available', {
    timeout: 30_000,
  });
  expect((await floorTables(owner, businessId)).get('T1')).toBe('available');
});

test('without the add-on: setting up is refused, working the floor is not', async ({ page }) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(300_000);
  const { owner, businessId } = fixtures;

  await setDefaultPlanCell('guest_manager', null, [owner.userId]);
  await signIn(page, owner);

  /* ------------------------------------------------- setup: the API refuses */

  await addTable(page, businessId, { label: 'T3', x: '700' });
  const newTable = page.locator('form').filter({ has: page.getByTestId('table-new-save') });
  await expect(newTable.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  expect([...(await floorTables(owner, businessId)).keys()].toSorted()).toEqual(['T1', 'T2']);

  // And straight at the API, so the refusal is the server's and not this form's.
  const direct = await apiAs(owner, `/businesses/${businessId}/floor/plans`, {
    method: 'POST',
    body: { name: 'Patio', width: 400, height: 400 },
  });
  expect(direct.status).toBe(403);

  /* --------------------------------------------- working the floor still works */

  await chooseTable(page, businessId, 'T2');
  await page.getByTestId('floor-seat-size').fill('3');
  await page.getByTestId('floor-seat').click();
  await expect(mapTable(page, 'T2')).toHaveAttribute('data-status', 'seated', { timeout: 30_000 });

  await chooseTable(page, businessId, 'T2');
  await page.getByTestId('floor-clear-available').filter({ visible: true }).click();
  await expect(mapTable(page, 'T2')).toHaveAttribute('data-status', 'available', {
    timeout: 30_000,
  });

  await chooseTable(page, businessId, 'T1');
  await page.getByTestId('floor-action-block').filter({ visible: true }).click();
  await expect(mapTable(page, 'T1')).toHaveAttribute('data-status', 'blocked', { timeout: 30_000 });
  await chooseTable(page, businessId, 'T1');
  await page.getByTestId('floor-action-unblock').filter({ visible: true }).click();
  await expect(mapTable(page, 'T1')).toHaveAttribute('data-status', 'available', {
    timeout: 30_000,
  });

  expect(await floorTables(owner, businessId)).toEqual(
    new Map([
      ['T1', 'available'],
      ['T2', 'available'],
    ]),
  );
  await setDefaultPlanCell('guest_manager', true, [owner.userId]);
});

/**
 * The line open to guests: a seating area, a shift and the terms, through the
 * console's own forms — P81b's `openTheRestaurant`, which a waitlist needs
 * because a restaurant that has never saved settings takes nobody.
 */
async function openTheLine(page: Page, businessId: string): Promise<void> {
  await page.goto(`/b/${businessId}/reservations/areas`);
  await page.getByTestId('area-0-name').fill('Dining room');
  await page.getByTestId('area-0-covers').fill('40');
  await page.getByTestId('areas-save').click();
  await expect(page.getByText('Saved.').first()).toBeVisible({ timeout: 30_000 });

  await page.goto(`/b/${businessId}/reservations/shifts`);
  await page.getByTestId('shift-0-name').fill('All day');
  for (const day of ['0', '1', '2', '3', '4', '5', '6']) {
    // oxlint-disable-next-line no-await-in-loop -- fills must not race (P81b).
    await page.locator(`input[name="shift-0-day-${day}-opens-0"]`).fill('00:00');
    // oxlint-disable-next-line no-await-in-loop -- as above.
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

async function tabletPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: BASE_URL });
  return context.newPage();
}

test('the kiosk: a guest switches to Spanish, taps a request and joins; the host reads it', async ({
  page,
  browser,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(300_000);
  const { owner, businessId } = fixtures;
  const guestName = `${PREFIX} Rosa`;

  await signIn(page, owner);
  await openTheLine(page, businessId);

  /* ----------------------------------------------- a kiosk with two languages */

  await page.goto(`/b/${businessId}/reservations/kiosks`);
  await page.getByTestId('kiosk-name').fill('Front door');
  await page.getByTestId('kiosk-other-languages').fill('es');
  await page.getByTestId('kiosk-create').click();
  const token = (
    await page.getByTestId('kiosk-token-value').inputValue({ timeout: 30_000 })
  ).trim();
  expect(token.length).toBeGreaterThan(10);
  await expect(
    page.getByTestId('kiosk-row-languages').filter({ visible: true }).first(),
  ).toContainText('en, es');

  /* ------------------------------------------------------------- the tablet */

  const tablet = await tabletPage(browser);
  await tablet.goto('/kiosk');
  await tablet.getByTestId('kiosk-signin-token').fill(token);
  await tablet.getByTestId('kiosk-signin').click();
  await expect(tablet.getByTestId('kiosk-business')).toBeVisible({ timeout: 30_000 });

  // Drawn in the kiosk's own first language, with the other named in itself.
  await expect(tablet.getByRole('heading', { name: 'Join the waitlist' })).toBeVisible();
  await tablet.getByTestId('kiosk-language-es').click();
  await tablet.waitForURL(/[?&]lang=es/u, { timeout: 30_000 });
  await expect(tablet.getByRole('heading', { name: 'Apúntate a la lista' })).toBeVisible({
    timeout: 30_000,
  });
  // The request's words are the app's, in the screen's language; its value is the key.
  // (Both forms offer it — a request can be made on joining or at check-in — so ask the join form.)
  await expect(
    tablet.getByRole('form', { name: 'Apuntarme' }).getByText('Trona', { exact: true }),
  ).toBeVisible();
  // The floor, as counts only (P97b host sync) — this restaurant has tables.
  await expect(tablet.getByTestId('kiosk-floor')).toContainText('mesa');
  await expectAccessible(tablet);

  await tablet.getByTestId('kiosk-name').fill(guestName);
  await tablet.getByTestId('kiosk-party').fill('2');
  await tablet.getByTestId('kiosk-join-request-high_chair').click();
  await tablet.getByTestId('kiosk-join').click();

  /* ------------------------------------------------------- the party screen */

  await tablet.waitForURL(/\/kiosk\/party\/[0-9a-f-]{36}\?lang=es&sms=off/u, { timeout: 60_000 });
  await expect(tablet.getByTestId('kiosk-party-waiting')).toHaveText('Ya estás en la cola.');
  await expect(tablet.getByTestId('kiosk-party-position')).toContainText('1');
  await expect(tablet.getByTestId('kiosk-party-sms')).toHaveText('Te llamaremos por tu nombre.');
  await expectAccessible(tablet);

  // What the API kept: the language their texts go in and the key, not the words.
  const stored = await waitlistPartyRow(businessId, guestName);
  expect(stored).toMatchObject({ locale: 'es', requests: ['high_chair'] });

  /* ------------------------------------ the host reads it in their own words */

  await page.goto(`/b/${businessId}/reservations/waitlist`);
  const party = page.getByTestId('waitlist-party').filter({ hasText: guestName }).first();
  await expect(party.getByTestId('waitlist-requests')).toHaveText('Asked for: High chair', {
    timeout: 30_000,
  });

  // And the tablet hears when the host says the table is ready.
  await page.getByTestId('notify-next').click();
  await expect(
    page.getByTestId('waitlist-party').filter({ hasText: guestName }).first(),
  ).toHaveAttribute('data-status', 'notified', { timeout: 30_000 });
  await tablet.reload();
  await expect(tablet.getByTestId('kiosk-party-ready')).toHaveText('Tu mesa está lista.', {
    timeout: 30_000,
  });

  // "Listo" gives the screen back to the next guest, in the kiosk's own language.
  await tablet.getByTestId('kiosk-party-done').click();
  await expect(tablet.getByRole('heading', { name: 'Join the waitlist' })).toBeVisible({
    timeout: 30_000,
  });

  await tablet.context().close();
});
