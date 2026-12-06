/**
 * Add a business, through the form, to a stored submission — TASK-195b
 * (`BIZ-2`, feature map §8; `TAX-1`).
 *
 * The owner's first try on prod (2026-10-26) ended at "That business could not
 * be submitted." with nothing reaching the API: the shared schema refused what
 * people type (a local phone, a site without `https://`, no latitude) and the
 * form did not say which field. No spec had ever pressed that button — the a11y
 * and CSP sweeps only load the page — which is how it shipped.
 *
 * Both paths are pinned here:
 *
 * 1. **Typed the way people type** — `(415) 555-0123`, `example.com`, a Google
 *    Maps link — and filed under Hotels, one of the categories the migration
 *    added: the success sentence, and the row holds `+14155550123`,
 *    `https://example.com`, the link's pin and the category.
 * 2. **No pin, and no geocoder** (`geo.geocoder_provider = none`, the shipped
 *    value): the Map location field says what to do, everything typed is still
 *    there, nothing is stored; pasting the numbers then sends it.
 *
 * TASK-266 (PRD §12 q1482): sending it lands on the new listing's own
 * dashboard, where "What happens next" says what is left; the listing exists
 * already, `pending` (hidden) and owned by the person who added it.
 */

import { expect, test } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  addSubmissionsBy,
  apiIsUp,
  categoryIdBySlug,
  cleanUp,
  cleanUpAddSubmissions,
  databaseIsLocal,
  restoreGlobalConfig,
  seedAccount,
  setGlobalConfig,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 't195badd';

/*
 * Chromium and WebKit run the same file against one database. Each project
 * files a different place (pin, phone), so the duplicate engine at intake
 * never sees the second as a copy of the first.
 */
const OFFSET: Record<string, number> = { chromium: 0, webkit: 0.01 };
const offset = (project: string): number => OFFSET[project] ?? 0.02;

let owner: Account | undefined;
let hotelsId = '';
let previousGeocoder: unknown;

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  previousGeocoder = await setGlobalConfig('geo.geocoder_provider', 'none');
  hotelsId = await categoryIdBySlug('hotels-lodging', 'hotels');
  owner = await seedAccount(PREFIX);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await restoreGlobalConfig('geo.geocoder_provider', previousGeocoder);
  if (owner !== undefined) await cleanUpAddSubmissions(owner.userId);
  await cleanUp(PREFIX);
});

test.beforeEach(() => {
  test.skip(owner === undefined, STACK_REQUIRED);
});

test.describe.configure({ mode: 'serial' });

test('a new account lands on a getting-started home, not a list of absences (TASK-269)', async ({
  page,
}) => {
  await signIn(page, owner!);
  await page.goto('/');
  const main = page.getByRole('main').filter({ visible: true });
  await expect(
    main.getByRole('heading', { level: 1, name: 'Get your business found on JEIGER' }),
  ).toBeVisible();
  await expect(main.getByRole('heading', { name: 'How it works' })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Create a group' })).toBeVisible();
  await expect(main.getByText(/You do not/u)).toHaveCount(0);
  await main.getByRole('link', { name: 'Add your business' }).click();
  await page.waitForURL('**/start/add');
});

test('the new categories are drawn, grouped under their roots', async ({ page }) => {
  await signIn(page, owner!);
  await page.goto('/start/add');

  const form = page.getByTestId('add-business-form');
  await Promise.all(
    [
      'Hotels & Lodging',
      'Hotels',
      'Beach Resorts',
      'Events & Venues',
      'Conference Facilities',
      'Event Venues',
      'Banquet Halls',
      'Party Planners',
      'Sports & Recreation',
      'Sports Clubs',
      'Tennis Courts',
      'Recreation Centers',
      'Pickleball Courts',
      'Basketball Courts',
    ].map(async (name) => expect(form.getByRole('checkbox', { name, exact: true })).toBeVisible()),
  );
});

test('categories stop at the listing cap, and the primary is one of them (TASK-271)', async ({
  page,
}) => {
  await signIn(page, owner!);
  await page.goto('/start/add');

  const form = page.getByTestId('add-business-form');
  await expect(form.getByText('Pick up to 3', { exact: false })).toBeVisible();
  // In order: the first ticked is the default primary.
  await form.getByRole('checkbox', { name: 'Hotels', exact: true }).click();
  await form.getByRole('checkbox', { name: 'Beach Resorts', exact: true }).click();
  await form.getByRole('checkbox', { name: 'Event Venues', exact: true }).click();
  await expect(form.getByTestId('category-count')).toContainText('3 of 3 chosen');
  await expect(form.getByRole('checkbox', { name: 'Banquet Halls', exact: true })).toBeDisabled();

  const primary = form.getByLabel('Primary category', { exact: true });
  await expect(primary.locator('option')).toHaveText(['Hotels', 'Beach Resorts', 'Event Venues']);
  await primary.selectOption({ label: 'Event Venues' });

  await form.getByRole('checkbox', { name: 'Hotels', exact: true }).click();
  await expect(form.getByRole('checkbox', { name: 'Banquet Halls', exact: true })).toBeEnabled();
  await expect(primary).toHaveValue(/[0-9a-f-]{36}/u);
  await expect(primary.locator('option:checked')).toHaveText('Event Venues');
});

test('typed the way people type, it is sent and stored in the strict shape', async ({
  page,
}, testInfo) => {
  const name = `${PREFIX} Harbour Hotel ${testInfo.project.name}`;
  await signIn(page, owner!);
  await page.goto('/start/add');

  const form = page.getByTestId('add-business-form');
  await form.getByLabel('Business name').fill(name);
  await form.getByLabel('Public email').fill(owner!.email);
  const last = testInfo.project.name === 'webkit' ? '0124' : '0123';
  await form.getByLabel('Phone').fill(`(415) 555-${last}`);
  await form.getByLabel('Website').fill('example.com');
  await form.getByRole('checkbox', { name: 'Hotels', exact: true }).click();
  await form.getByLabel('Street address').fill('1 Market Street');
  await form.getByLabel('Town or city').fill('San Francisco');
  await form.getByLabel('Country').selectOption('US');
  await form
    .getByLabel('Map location')
    .fill(
      `https://www.google.com/maps/place/1+Market+St/@${(37.7941 + offset(testInfo.project.name)).toFixed(4)},-122.3951,17z`,
    );
  await form.getByRole('button', { name: 'Add a business' }).click();

  await page.waitForURL(/\/b\/[0-9a-f-]{36}\?added=1$/u, { timeout: 30_000 });
  const steps = page.getByTestId('next-steps').filter({ visible: true });
  await expect(steps.getByText(/Your business is added/u)).toBeVisible();
  await expect(steps.getByText('Confirm the public email', { exact: false })).toBeVisible();
  await expect(steps.getByRole('link', { name: 'Opening hours' })).toBeVisible();

  const stored = (await addSubmissionsBy(owner!.userId)).find((row) => row.payload.name === name);
  expect(stored?.status).toBe('pending');
  expect(stored?.businessStatus).toBe('pending');
  expect(stored?.ownerUserId).toBe(owner!.userId);
  expect(page.url()).toContain(`/b/${stored?.businessId}`);
  expect(stored?.payload.phone).toBe(`+1415555${last}`);
  expect(stored?.payload.website).toBe('https://example.com');
  expect(stored?.payload.categoryIds).toEqual([hotelsId]);
  expect(stored?.payload.coordinates).toEqual({
    latitude: Number((37.7941 + offset(testInfo.project.name)).toFixed(4)),
    longitude: -122.3951,
  });
  expect(stored?.payload.address.country).toBe('US');
});

test('with no pin and no geocoder, the field says what to do and nothing typed is lost', async ({
  page,
}, testInfo) => {
  const name = `${PREFIX} Court Club ${testInfo.project.name}`;
  await signIn(page, owner!);
  await page.goto('/start/add');

  const form = page.getByTestId('add-business-form');
  await form.getByLabel('Business name').fill(name);
  await form.getByLabel('Public email').fill(owner!.email);
  await form.getByRole('checkbox', { name: 'Tennis Courts', exact: true }).click();
  await form.getByLabel('Street address').fill('200 Court Lane');
  await form.getByLabel('Country').selectOption('US');
  await form.getByRole('button', { name: 'Add a business' }).click();

  await expect(form.getByText(/We need the map location/u)).toBeVisible({ timeout: 30_000 });
  await expect(form.getByLabel('Business name')).toHaveValue(name);
  await expect(form.getByLabel('Street address')).toHaveValue('200 Court Lane');
  await expect(form.getByRole('checkbox', { name: 'Tennis Courts', exact: true })).toBeChecked();
  expect((await addSubmissionsBy(owner!.userId)).some((row) => row.payload.name === name)).toBe(
    false,
  );

  const latitude = Number((40.7128 + offset(testInfo.project.name)).toFixed(4));
  await form.getByLabel('Map location').fill(`${latitude}, -74.0060`);
  await form.getByRole('button', { name: 'Add a business' }).click();
  await page.waitForURL(/\/b\/[0-9a-f-]{36}\?added=1$/u, { timeout: 30_000 });
  const stored = (await addSubmissionsBy(owner!.userId)).find((row) => row.payload.name === name);
  expect(stored?.payload.coordinates).toEqual({ latitude, longitude: -74.006 });
});
