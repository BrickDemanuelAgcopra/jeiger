/**
 * Monetization ▸ Data Licensing (TASK-106m · `MON-3`; ADR-165).
 *
 * 1. **A dataset defined, previewed and published in the console, proved
 *    where it lands.** A Super Admin defines one over `content.reviews` — a
 *    key the schema refuses is named on its box first, nothing stored —,
 *    rewrites the draft's title, reads the preview say that
 *    `data_licensing.k_min` is not written, writes it and reads the counts,
 *    and publishes: the stored row is published and the edit is gone.
 * 2. **A request offered, and an offer declined.** Terms on a planted
 *    request — the price typed in CAD stored in cents, the feed's cadence
 *    kept —; a decline without a note refused before any request, with one
 *    stored with its note.
 * 3. **The second precondition.** A request on a dataset that was retired
 *    draws no Offer terms and says why; Decline is still offered.
 * 4. **The delivery audit, and terminating.** An active licence's release
 *    (counts, never rows) and its download by an erased account; terminate
 *    with a note.
 * 5. **The Read-only Auditor** reads every page and is offered no control.
 * 6. **axe** on every page.
 * 7. **The bill (TASK-106t).** A past-due licence's standing and invoices on its
 *    page, and the invoice list by status and by licence — read-only.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise. The
 * `data_licensing` flag and `data_licensing.k_min` are set for the run and put
 * back exactly as found. Requests and the active licence are **planted** (a
 * business requests from TASK-106r's dashboard; a release needs the release
 * service and a member) and say so in `support/fixtures.ts`. Datasets,
 * licences, releases and downloads are append-only or referenced and stay in
 * the local database under the run's `p106mdata` prefix, like `admin_audit`.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  API_BASE_URL,
  accessTokenFor,
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  dataLicenceRow,
  datasetRowByKey,
  enableFlag,
  flagState,
  globalConfigValue,
  plantActiveLicence,
  plantDataLicenceRequest,
  plantLicenceInvoices,
  relaxInternalMfa,
  removeConfig,
  restoreFlagState,
  restoreGlobalConfig,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  writeConfigEverywhere,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p106mdata';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const BASE = '/monetization/data-licensing';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const K_MIN = 'data_licensing.k_min';

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let flagBefore: string | undefined;
let kMinBefore: { value: unknown } | undefined;
/** A published dataset made through the API, for the tests that do not build one. */
let published: string | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  flagBefore = await flagState('data_licensing');
  await enableFlag('data_licensing');
  kMinBefore = await globalConfigValue(K_MIN);
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);
  published = await createDataset(admin, 'fixture', true);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await cleanUpAccounts(PREFIX);
  await restoreGlobalConfig(K_MIN, kMinBefore);
  if (flagBefore !== undefined) await restoreFlagState('data_licensing', flagBefore);
  await restoreInternalMfa();
});

/** A dataset over `content.reviews` through the real admin routes, published when asked. */
async function createDataset(
  account: StaffAccount,
  name: string,
  publish: boolean,
): Promise<string> {
  const headers = {
    Authorization: `Bearer ${await accessTokenFor(account)}`,
    'Content-Type': 'application/json',
  };
  const created = await fetch(`${API_BASE_URL}/admin/datasets`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      key: `${RUN}-${name}-${Math.random().toString(36).slice(2, 6)}`,
      title: `Fixture ${name} ${RUN}`,
      description: 'Review ratings by kind and month.',
      source: 'content.reviews',
      dimensions: ['reviewed', 'month'],
      measures: ['reviews'],
      k: 10,
    }),
  });
  if (!created.ok) throw new Error(`Could not create a dataset: ${created.status}`);
  const { id } = (await created.json()) as { id: string };
  if (publish) {
    const moved = await fetch(`${API_BASE_URL}/admin/datasets/${id}/transition`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'publish' }),
    });
    if (!moved.ok) throw new Error(`Could not publish the dataset: ${moved.status}`);
  }
  return id;
}

async function retireDataset(account: StaffAccount, id: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/admin/datasets/${id}/transition`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await accessTokenFor(account)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action: 'retire' }),
  });
  if (!response.ok) throw new Error(`Could not retire the dataset: ${response.status}`);
}

function outcome(page: Page, text: string | RegExp) {
  return page.locator('output').filter({ hasText: text }).filter({ visible: true });
}

/** Fill a box and read it back (WebKit can empty a controlled box after `fill()`). */
async function type(page: Page, label: string, value: string): Promise<void> {
  const box = page.getByLabel(label, { exact: true }).filter({ visible: true });
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass();
}

test('a dataset defined, previewed and published in the console', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  test.setTimeout(180_000);
  const key = `${RUN}-built-${Math.random().toString(36).slice(2, 6)}`;
  await useSession(page, adminSession);
  await removeConfig(K_MIN);

  await page.goto(BASE);
  await expect(page.getByRole('heading', { name: 'Data Licensing', level: 1 })).toBeVisible();
  await expect(
    page.getByText(/Not written: no dataset can be previewed or released/u),
  ).toBeVisible();

  const form = page.getByRole('form', { name: 'New dataset' });
  await type(page, 'Key', 'Not A Key');
  await type(page, 'Title', `Ratings ${RUN}`);
  await type(page, 'Description', 'Published review ratings by kind and month.');
  await form.getByRole('checkbox', { name: 'reviewed' }).check();
  await form.getByRole('checkbox', { name: 'month' }).check();
  await form.getByRole('checkbox', { name: 'reviews' }).check();
  await form.getByRole('button', { name: 'Create draft' }).click();
  await expect(
    form.getByText(
      'Lower-case letters, digits and dashes, 3 to 64, a letter first — e.g. review-ratings.',
    ),
  ).toBeVisible();
  expect(await datasetRowByKey('Not A Key')).toBeUndefined();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(`Ratings ${RUN}`);

  await type(page, 'Key', key);
  await form.getByRole('button', { name: 'Create draft' }).click();
  await expect(outcome(page, 'Created as a draft')).toBeVisible();
  const stored = await datasetRowByKey(key);
  expect(stored).toMatchObject({
    status: 'draft',
    dimensions: ['reviewed', 'month'],
    measures: ['reviews'],
    k: 10,
  });

  // The preview's reasonless 503 is worded from what the page read: k_min is not written.
  await expect(
    page.getByText(/is not written, so nothing can be previewed or released/u),
  ).toBeVisible();

  // The draft's rewrite stays on the page.
  const edit = page.getByRole('form', { name: `Edit Ratings ${RUN}` });
  await edit.getByLabel('Title', { exact: true }).fill(`Ratings ${RUN} v2`);
  await edit.getByRole('button', { name: 'Save draft' }).click();
  await expect(edit.getByText('Saved.')).toBeVisible();
  expect((await datasetRowByKey(key))?.title).toBe(`Ratings ${RUN} v2`);

  await writeConfigEverywhere(K_MIN, 5);
  await page.reload();
  await expect(page.getByText('k in force')).toBeVisible();
  await expect(page.getByText('Cells withheld (fewer than k people)')).toBeVisible();

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(outcome(page, 'Published. Businesses can request it')).toBeVisible();
  expect((await datasetRowByKey(key))?.status).toBe('published');
  await expect(page.getByRole('form', { name: /^Edit /u })).toHaveCount(0);
});

test('a request offered in CAD, and the offer declined with a note', async ({ page }) => {
  test.skip(published === undefined, STACK_REQUIRED);
  const licenceId = await plantDataLicenceRequest(published!);
  await useSession(page, adminSession);

  await page.goto(`${BASE}/licences/${licenceId}`);
  const offer = page.getByRole('form', { name: 'Offer terms' });
  await expect(offer.getByLabel('Cadence', { exact: true })).toHaveValue('monthly');
  await type(page, 'Currency', 'CAD');
  await type(page, 'Price', '1200.50');
  await type(page, 'Terms — the permitted use', 'Internal benchmarking only; no resale.');
  await offer.getByRole('button', { name: 'Offer terms' }).click();
  await expect(outcome(page, 'Offered.')).toBeVisible();
  expect(await dataLicenceRow(licenceId)).toMatchObject({
    status: 'offered',
    priceMinor: 120_050,
    currency: 'CAD',
    delivery: 'feed',
    cadence: 'monthly',
  });

  const end = page.getByRole('form', { name: 'End the licence' });
  await end.getByRole('button', { name: 'Decline' }).click();
  await expect(end.getByText('Required: 1 to 2 000 characters.')).toBeVisible();
  expect((await dataLicenceRow(licenceId)).status).toBe('offered');
  await type(page, 'Note', 'We cannot license this category in your region yet.');
  await end.getByRole('button', { name: 'Decline' }).click();
  await expect(outcome(page, 'Declined.')).toBeVisible();
  expect(await dataLicenceRow(licenceId)).toMatchObject({
    status: 'declined',
    decisionNote: 'We cannot license this category in your region yet.',
  });
  await expect(page.getByRole('form', { name: 'End the licence' })).toHaveCount(0);
});

test('a request on a retired dataset draws no offer and says why', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  const retired = await createDataset(admin!, 'retired', true);
  const licenceId = await plantDataLicenceRequest(retired);
  await retireDataset(admin!, retired);
  await useSession(page, adminSession);

  await page.goto(`${BASE}/licences/${licenceId}`);
  await expect(
    page.getByText(/Offer terms appears once the dataset is published again — it is retired/u),
  ).toBeVisible();
  await expect(page.getByRole('form', { name: 'Offer terms' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
});

test('an active licence: its releases and downloads, then terminated', async ({ page }) => {
  test.skip(published === undefined, STACK_REQUIRED);
  const { licenceId } = await plantActiveLicence(published!);
  await useSession(page, adminSession);

  await page.goto(`${BASE}/licences/${licenceId}`);
  const releases = page.getByRole('table', { name: 'Releases, newest first' }).getByRole('row');
  await expect(releases).toHaveCount(2);
  await expect(releases.nth(1)).toContainText('opt_in');
  const downloads = page.getByRole('table', { name: 'Downloads, newest first' }).getByRole('row');
  await expect(downloads).toHaveCount(2);
  await expect(downloads.nth(1)).toContainText('Erased');
  await expect(downloads.nth(1)).toContainText('json');
  await expect(page.getByRole('button', { name: 'Decline' })).toHaveCount(0);

  await type(page, 'Note', 'Terms breached: the data was shown to a third party.');
  await page.getByRole('button', { name: 'Terminate' }).click();
  await expect(outcome(page, 'Terminated.')).toBeVisible();
  expect(await dataLicenceRow(licenceId)).toMatchObject({
    status: 'terminated',
    decisionNote: 'Terms breached: the data was shown to a third party.',
  });
});

test('the Read-only Auditor reads every page and is offered no control', async ({ page }) => {
  test.skip(auditor === undefined || published === undefined, STACK_REQUIRED);
  const licenceId = await plantDataLicenceRequest(published!);
  await useSession(page, auditorSession);

  await page.goto(BASE);
  await expect(page.getByRole('table', { name: 'Datasets, newest first' })).toBeVisible();
  await expect(page.getByRole('form', { name: 'New dataset' })).toHaveCount(0);
  await expect(page.getByText(/Defining or changing a dataset needs/u)).toBeVisible();

  await page.goto(`${BASE}/datasets/${published!}`);
  await expect(page.getByRole('button', { name: 'Retire' })).toHaveCount(0);
  await expect(page.getByText(/Publishing or retiring a dataset needs/u)).toBeVisible();

  await page.goto(`${BASE}/licences/${licenceId}`);
  await expect(page.getByRole('form', { name: 'Offer terms' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toHaveCount(0);
  await expect(page.getByText(/Offering, declining or terminating needs/u)).toBeVisible();
});

test('a past-due licence: its standing and invoices, and the invoice list by status', async ({
  page,
}) => {
  test.skip(published === undefined || auditor === undefined, STACK_REQUIRED);
  const { licenceId } = await plantActiveLicence(published!);
  const { paidId, failedId } = await plantLicenceInvoices(licenceId);
  await useSession(page, adminSession);

  await page.goto(`${BASE}/licences/${licenceId}`);
  await expect(page.getByTestId('licence-billing-status')).toHaveText('past_due');
  await expect(
    page.getByText('No release is made until the failed invoice is paid.'),
  ).toBeVisible();
  const rows = page.getByRole('table', { name: 'Invoices, newest first' }).getByRole('row');
  await expect(rows).toHaveCount(3);
  await expect(page.getByTestId(`invoice-status-${failedId}`)).toHaveText('failed');
  await expect(page.getByTestId(`invoice-status-${paidId}`)).toHaveText('paid');
  await expect(rows.filter({ hasText: 'card_declined' })).toContainText('CA$900.00');
  // Nothing on the console charges, pays or waives an invoice.
  await expect(page.getByRole('button', { name: /Pay|Charge|Waive/u })).toHaveCount(0);

  // The list, narrowed to failed invoices, holds this one and not its paid sibling.
  await page.goto(`${BASE}/invoices?status=failed&licenceId=${licenceId}`);
  await expect(page.getByTestId(`invoice-status-${failedId}`)).toBeVisible();
  await expect(page.getByTestId(`invoice-status-${paidId}`)).toHaveCount(0);
  await page.goto(`${BASE}/invoices?licenceId=${licenceId}`);
  await expect(page.getByTestId(`invoice-status-${paidId}`)).toBeVisible();
  await expect(page.getByTestId(`invoice-status-${failedId}`)).toBeVisible();
  // A licence id that is not one is said, never silently ignored.
  await page.goto(`${BASE}/invoices?licenceId=nope`);
  await expect(page.getByText(/The licence id is not an id/u)).toBeVisible();

  // The licences list carries the standing beside the status.
  await page.goto(`${BASE}/licences?status=active`);
  await expect(page.getByTestId(`licence-billing-${licenceId}`)).toHaveText('past_due');

  // The Read-only Auditor reads all of it.
  await useSession(page, auditorSession);
  await page.goto(`${BASE}/invoices?status=failed`);
  await expect(page.getByTestId(`invoice-status-${failedId}`)).toBeVisible();
  await page.goto(`${BASE}/licences/${licenceId}`);
  await expect(page.getByTestId(`invoice-status-${failedId}`)).toBeVisible();
});

/*
 * One test per screen (TASK-163), as `a11y.spec.ts` since TASK-132: as one
 * walk it was flaky in WebKit (run 40026350407), where a stalled axe run spends
 * the whole budget and names no screen. WebKit runs axe in the page itself
 * (`setLegacyMode`), because the blank page axe opens to finish a run can stop
 * answering there; the console has no cross-origin frames, so legacy mode tests
 * what the default does. The rows the screens draw are planted once, below.
 */
test.describe('axe finds nothing on the console', () => {
  let planted: { dataset: string; requested: string; active: string } | undefined;

  test.beforeAll(async () => {
    if (published === undefined) return;
    const requested = await plantDataLicenceRequest(published);
    const { licenceId: active } = await plantActiveLicence(published);
    await plantLicenceInvoices(active);
    planted = { dataset: published, requested, active };
  });

  const screens: readonly (readonly [string, (rows: NonNullable<typeof planted>) => string])[] = [
    [BASE, () => BASE],
    [`${BASE}/datasets/:id`, (rows) => `${BASE}/datasets/${rows.dataset}`],
    [`${BASE}/licences`, () => `${BASE}/licences`],
    [`${BASE}/licences/:requested`, (rows) => `${BASE}/licences/${rows.requested}`],
    [`${BASE}/licences/:active`, (rows) => `${BASE}/licences/${rows.active}`],
    [`${BASE}/invoices`, () => `${BASE}/invoices`],
    [`${BASE}/invoices?status=failed`, () => `${BASE}/invoices?status=failed`],
  ];
  for (const [screen, pathOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(planted === undefined, STACK_REQUIRED);
      const path = pathOf(planted!);
      await useSession(page, adminSession);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(TAGS)
        // The shell's brand colours are tracked in a11y.spec.ts, as in every console spec.
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(results.violations, path).toEqual([]);
    });
  }
});
