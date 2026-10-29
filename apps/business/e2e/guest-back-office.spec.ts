/**
 * P97d's acceptance, end to end:
 *
 * > Playwright over each with the add-on granted and revoked (adding refused;
 * > reading, forgetting an address and moving a to-go order along not); axe on
 * > each new page.
 *
 * ## Serial: the first test adds everything, the second takes the add-on away
 *
 * With the Guest Manager on the default plan, the first test puts a party with
 * a number in the line, then works every back-office surface through the
 * console's own forms — a to-go order taken and marked ready, a text on the
 * party's number, the guest's tags, note and address, a visit note on a
 * seating, auto-remove turned on, a shift copied, the calendar and the day's
 * report — and after each asserts what the **API stored**, not the text on
 * screen (P83d). The second revokes the add-on: every adding form answers with
 * the API's refusal (and the composer keeps what was typed, P88e), while the
 * guestbook still reads, the address is forgotten and the ready order is
 * picked up.
 *
 * ## What is planted, and put back
 *
 * P81b's plantings (`openRestaurant`; the owner stays `consumer`, ADR-176) and the `guest_manager` cell — read first
 * and restored after, because the default plan is every account's (P89b).
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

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

const PREFIX = 'p97dgm';
/** An Ofcom drama number: well-formed, never anybody's. */
const PHONE = '+442079460123';
/**
 * The listing's local day the to-go order's pickup falls on. The form offers a
 * pickup twenty minutes from now and the page lists one local day, so from
 * 23:40 London time the order is tomorrow's — the run at 22:52 UTC (23:52 BST)
 * looked for it on today's list and failed both browsers (PR #29). Both tests
 * read the day the first one placed the order on.
 */
let toGoDay: string | undefined;
const toGoQuery = (): string => (toGoDay === undefined ? '' : `?date=${toGoDay}`);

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
    name: `${PREFIX} The Back Office ${unique}`,
    slug: `${PREFIX}-back-office-${unique}`,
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

/** WCAG 2.1 AA on the page as it stands; `color-contrast` is P28's palette question. */
async function expectAccessible(page: Page): Promise<void> {
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(axe.violations).toEqual([]);
}

/** Fill and read back: WebKit may empty a field after `fill()` (P88d). */
async function fillIn(page: Page, testId: string, value: string): Promise<void> {
  const field = page.getByTestId(testId).filter({ visible: true });
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

async function readJson<T>(owner: Account, path: string): Promise<T> {
  const response = await apiAs(owner, path);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

/** The line, the shifts and the terms, through the console's own forms (P81b, P97c). */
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

interface GuestbookPage {
  readonly items: { guestId: string; name: string | null; tags: string[] }[];
}
interface Profile {
  readonly tags: string[];
  readonly note: string | null;
  readonly email: string | null;
}
interface Order {
  readonly id: string;
  readonly guestName: string | null;
  readonly status: string;
}

test('with the add-on: every back-office surface adds, and the API keeps it', async ({ page }) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(420_000);
  const { owner, businessId } = fixtures;
  const guestName = `${PREFIX} Ada`;
  const orderName = `${PREFIX} Grace`;

  await signIn(page, owner);
  await openTheLine(page, businessId);

  /* ------------------------------------------- a party with a number joins */

  await page.goto(`/b/${businessId}/reservations/waitlist`);
  await page.getByTestId('walkin-name').fill(guestName);
  await page.getByTestId('walkin-party').fill('2');
  await page.locator('input[name="phone"]').fill(PHONE);
  await page.getByTestId('walkin-add').click();
  await expect(
    page.getByTestId('waitlist-party').filter({ hasText: guestName }).first(),
  ).toBeVisible({ timeout: 30_000 });
  const party = await waitlistPartyRow(businessId, guestName);
  expect(party).toBeDefined();
  if (party === undefined) return;

  /* ------------------------------------------------------------------ to-go */

  await page.goto(`/b/${businessId}/reservations/to-go`);
  await expect(page.getByRole('heading', { level: 1, name: 'To-go' })).toBeVisible({
    timeout: 30_000,
  });
  await expectAccessible(page);
  await fillIn(page, 'to-go-name', orderName);
  await fillIn(page, 'to-go-phone', PHONE);
  await fillIn(page, 'to-go-items', 'Fish & chips x2');
  // `YYYY-MM-DDTHH:mm` in the listing's zone, as the form offers it.
  toGoDay = (await page.getByTestId('to-go-pickup').inputValue()).slice(0, 10);
  await page.getByTestId('to-go-take').click();
  await expect
    .poll(
      async () =>
        (await readJson<Order[]>(owner, `/businesses/${businessId}/to-go${toGoQuery()}`)).some(
          (row) => row.guestName === orderName,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  await page.goto(`/b/${businessId}/reservations/to-go${toGoQuery()}`);
  const order = page.getByTestId('to-go-orders').filter({ visible: true }).locator('li', {
    hasText: orderName,
  });
  await expect(order.getByTestId('to-go-status')).toHaveText('Placed', { timeout: 30_000 });
  // A placed order offers ready, picked up and cancel — the transition table.
  await expect(order.getByTestId('to-go-ready')).toBeVisible();
  await order.getByTestId('to-go-ready').click();
  await expect(order.getByTestId('to-go-status')).toHaveText('Ready', { timeout: 30_000 });
  await expect(order.getByTestId('to-go-ready')).toHaveCount(0);
  const orders = await readJson<Order[]>(owner, `/businesses/${businessId}/to-go${toGoQuery()}`);
  expect(orders.find((row) => row.guestName === orderName)?.status).toBe('ready');
  await expectAccessible(page);

  /* ------------------------------------------------------------------ texts */

  await page.goto(`/b/${businessId}/reservations/texts`);
  await expect(page.getByTestId('texts-rules')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`texts-open-${party.id}`).click();
  await page.waitForURL(/[?&]subject=waitlist/u, { timeout: 30_000 });
  await fillIn(page, 'text-body', 'Your table is nearly ready.');
  await page.getByTestId('text-send').filter({ visible: true }).click();
  await expect(page.getByText('Text sent.').filter({ visible: true })).toBeVisible({
    timeout: 30_000,
  });
  await page.reload();
  await expect(
    page.getByTestId('text-out').filter({ hasText: 'Your table is nearly ready.' }),
  ).toBeVisible({ timeout: 30_000 });
  const thread = await readJson<{ direction: string; body: string }[]>(
    owner,
    `/businesses/${businessId}/guest-texts?subjectType=waitlist&subjectId=${party.id}`,
  );
  expect(thread.map((text) => [text.direction, text.body])).toEqual([
    ['out', 'Your table is nearly ready.'],
  ]);
  await expectAccessible(page);

  /* -------------------------------------------------------------- guestbook */

  await page.goto(`/b/${businessId}/reservations/guests`);
  await fillIn(page, 'guests-search', 'Ada');
  await page.getByTestId('guests-search-submit').click();
  await page.waitForURL(/[?&]q=Ada/u, { timeout: 30_000 });
  const book = await readJson<GuestbookPage>(owner, `/businesses/${businessId}/guests`);
  const guest = book.items.find((item) => item.name === guestName);
  expect(guest).toBeDefined();
  if (guest === undefined) return;
  await expectAccessible(page);
  await page.getByTestId(`guest-${guest.guestId}`).click();
  await page.waitForURL(new RegExp(`/guests/${guest.guestId}$`, 'u'), { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: guestName })).toBeVisible();

  await fillIn(page, 'guest-tags', 'VIP, nut allergy');
  await fillIn(page, 'guest-note', 'Likes the window.');
  await page.getByTestId('guest-save').click();
  await expect(page.getByText('Profile saved.').filter({ visible: true })).toBeVisible({
    timeout: 30_000,
  });

  // No consent, no address: refused here, nothing stored.
  await fillIn(page, 'guest-email-input', 'ada@example.com');
  await page.getByTestId('guest-capture-email').click();
  await expect(
    page.getByRole('form', { name: "Keep the guest's email address" }).getByRole('alert'),
  ).toBeVisible({ timeout: 30_000 });
  expect(
    (await readJson<Profile>(owner, `/businesses/${businessId}/guests/${guest.guestId}`)).email,
  ).toBeNull();
  await fillIn(page, 'guest-email-input', 'ada@example.com');
  await page.getByTestId('guest-email-consent').click();
  await page.getByTestId('guest-capture-email').click();
  await expect(page.getByTestId('guest-email').filter({ visible: true })).toHaveText(
    'ada@example.com',
    { timeout: 30_000 },
  );
  expect(
    await readJson<Profile>(owner, `/businesses/${businessId}/guests/${guest.guestId}`),
  ).toMatchObject({
    tags: ['VIP', 'nut allergy'],
    note: 'Likes the window.',
    email: 'ada@example.com',
  });
  await expectAccessible(page);

  /* ------------------------------------------------------------ visit notes */

  // The floor itself is P97c's surface; here it is only the place a seating happens.
  const created = await apiAs(owner, `/businesses/${businessId}/floor/plans`, {
    method: 'POST',
    body: { name: 'Main room', width: 1000, height: 600 },
  });
  expect(created.status).toBe(201);
  const plan = (await created.json()) as { id: string };
  const table = await apiAs(owner, `/businesses/${businessId}/floor/tables`, {
    method: 'POST',
    body: {
      floorPlanId: plan.id,
      label: 'T1',
      maxCovers: 4,
      shape: 'round',
      x: 50,
      y: 50,
      width: 120,
      height: 120,
    },
  });
  expect(table.status).toBe(201);
  const tableId = ((await table.json()) as { id: string }).id;
  const seated = await apiAs(owner, `/businesses/${businessId}/floor/seatings`, {
    method: 'POST',
    body: { tableIds: [tableId], party: { kind: 'walk_in', partySize: 2 } },
  });
  expect(seated.status).toBe(201);
  const seatingId = ((await seated.json()) as { id: string }).id;

  await page.goto(`/b/${businessId}/reservations/floor?table=${tableId}`);
  await fillIn(page, 'floor-visit-note', 'Birthday — candle on dessert.');
  await page.getByTestId('floor-visit-note-save').filter({ visible: true }).click();
  await expect(page.getByText('Note saved.').filter({ visible: true })).toBeVisible({
    timeout: 30_000,
  });
  const floor = await readJson<{ seatings: { id: string; visitNote: string | null }[] }>(
    owner,
    `/businesses/${businessId}/floor`,
  );
  expect(floor.seatings.find((row) => row.id === seatingId)?.visitNote).toBe(
    'Birthday — candle on dessert.',
  );
  await expectAccessible(page);

  /* --------------------------------------------------------------- settings */

  await page.goto(`/b/${businessId}/reservations/settings`);
  await page.getByTestId('gm-auto-no-show').click();
  await fillIn(page, 'gm-auto-no-show-minutes', '30');
  await page.getByTestId('gm-save').click();
  await expect(
    page.getByText('Guest Manager settings saved.').filter({ visible: true }),
  ).toBeVisible({ timeout: 30_000 });
  expect(await readJson(owner, `/businesses/${businessId}/floor/settings`)).toEqual({
    autoNoShowMinutes: 30,
    posProvider: 'none',
  });
  await expectAccessible(page);

  /* ------------------------------------------------------------ shift copy */

  await page.goto(`/b/${businessId}/reservations/shifts`);
  await fillIn(page, 'shift-copy-name', 'Late dinner');
  await page.getByTestId('shift-copy').click();
  await expect(page.getByTestId('shift-1-name')).toHaveValue('Late dinner', { timeout: 30_000 });
  // The copy lands in an empty row, whose box defaults to ticked: it must show the copy's own
  // (off), or the next "Save shifts" would switch it on.
  await expect(page.getByTestId('shift-row-1').getByRole('checkbox')).not.toBeChecked();
  const shifts = await readJson<{ name: string; active: boolean }[]>(
    owner,
    `/businesses/${businessId}/reservations/shifts`,
  );
  expect(shifts.map((shift) => [shift.name, shift.active])).toEqual([
    ['All day', true],
    ['Late dinner', false],
  ]);
  await expectAccessible(page);

  /* ------------------------------------------------- calendar and the report */

  await page.goto(`/b/${businessId}/reservations/calendar`);
  await expect(page.getByTestId('book-calendar')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('report-seatings')).toContainText('1');
  await expect(page.getByTestId('report-texts')).toContainText('1 sent');
  // The day's turn is unmeasured until a table clears: a dash, never "0 minutes".
  await expect(page.getByTestId('report-turn')).toHaveText('—');
  await expectAccessible(page);

  // The to-go order counts on its pickup's day, which from 23:40 London time is
  // tomorrow's report, not today's (the to-go list's PR #29 failure, met again
  // here at 22:56 UTC on #73's run). `toGoDay` is the order's pickup day.
  await page.goto(`/b/${businessId}/reservations/calendar${toGoQuery()}`);
  await expect(page.getByTestId('book-calendar')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('report-toGo')).toHaveText('1');
});

test('without the add-on: adding is refused; reading, forgetting and moving an order along are not', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(300_000);
  const { owner, businessId } = fixtures;
  const guestName = `${PREFIX} Ada`;
  const orderName = `${PREFIX} Grace`;

  await setDefaultPlanCell('guest_manager', null, [owner.userId]);
  await signIn(page, owner);

  /* ------------------------------------------------ reading is never gated */

  await page.goto(`/b/${businessId}/reservations/guests`);
  const link = page.getByTestId('guests-list').getByRole('link', { name: guestName });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.click();
  await expect(page.getByRole('heading', { level: 1, name: guestName })).toBeVisible({
    timeout: 30_000,
  });
  const guestId = page.url().split('/').at(-1) ?? '';

  /* ---------------------------------------------------- adding is refused */

  await fillIn(page, 'guest-tags', 'VIP');
  await page.getByTestId('guest-save').click();
  await expect(page.getByRole('form', { name: 'Guest profile' }).getByRole('alert')).toBeVisible({
    timeout: 30_000,
  });
  const direct = await apiAs(owner, `/businesses/${businessId}/guests/${guestId}`, {
    method: 'PUT',
    body: { tags: ['VIP'], note: null },
  });
  expect(direct.status).toBe(403);
  expect(
    (await readJson<Profile>(owner, `/businesses/${businessId}/guests/${guestId}`)).tags,
  ).toEqual(['VIP', 'nut allergy']);

  /* ---------------------------- forgetting an address is never gated */

  await page.getByTestId('guest-forget-email').click();
  await expect(page.getByTestId('guest-email-input').filter({ visible: true })).toBeVisible({
    timeout: 30_000,
  });
  expect(
    (await readJson<Profile>(owner, `/businesses/${businessId}/guests/${guestId}`)).email,
  ).toBeNull();

  /* --------------------------------------- a text is refused, and kept */

  const party = await waitlistPartyRow(businessId, guestName);
  if (party === undefined) throw new Error('the party from the first test is gone');
  await page.goto(`/b/${businessId}/reservations/texts?subject=waitlist&id=${party.id}`);
  await fillIn(page, 'text-body', 'Are you still coming?');
  await page.getByTestId('text-send').filter({ visible: true }).click();
  await expect(page.getByRole('form', { name: 'Send a text' }).getByRole('alert')).toBeVisible({
    timeout: 30_000,
  });
  // The refusal did not empty the composer (P88e).
  await expect(page.getByTestId('text-body').filter({ visible: true })).toHaveValue(
    'Are you still coming?',
  );
  // Reading the thread still works, and nothing new is on it.
  await expect(page.getByTestId('text-out')).toHaveCount(1);

  /* ------------------ a new order is refused; the ready one is handed over */

  await page.goto(`/b/${businessId}/reservations/to-go${toGoQuery()}`);
  await fillIn(page, 'to-go-name', `${PREFIX} Late`);
  await fillIn(page, 'to-go-items', 'Soup');
  await page.getByTestId('to-go-take').click();
  await expect(page.getByRole('form', { name: 'Take an order' }).getByRole('alert')).toBeVisible({
    timeout: 30_000,
  });
  const order = page.getByTestId('to-go-orders').filter({ visible: true }).locator('li', {
    hasText: orderName,
  });
  await order.getByTestId('to-go-pick_up').click();
  await expect(order.getByTestId('to-go-status')).toHaveText('Picked up', { timeout: 30_000 });
  const orders = await readJson<Order[]>(owner, `/businesses/${businessId}/to-go${toGoQuery()}`);
  expect(orders.map((row) => [row.guestName, row.status])).toEqual([[orderName, 'picked_up']]);

  /* --------------------------------------------- the settings are refused */

  await page.goto(`/b/${businessId}/reservations/settings`);
  await page.getByTestId('gm-auto-no-show').click();
  await page.getByTestId('gm-save').click();
  await expect(page.getByRole('form', { name: 'Guest Manager' }).getByRole('alert')).toBeVisible({
    timeout: 30_000,
  });
  expect(await readJson(owner, `/businesses/${businessId}/floor/settings`)).toEqual({
    autoNoShowMinutes: 30,
    posProvider: 'none',
  });

  await setDefaultPlanCell('guest_manager', true, [owner.userId]);
});
