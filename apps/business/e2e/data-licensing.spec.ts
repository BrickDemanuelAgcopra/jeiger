/**
 * TASK-106r's dashboard acceptance, end to end: a business asks for a
 * dataset, accepts the terms JEIGER offers, collects this period's release,
 * reads its table and downloads its CSV — every read recorded — and withdraws
 * a second request; its Analyst reads all of it and commits nothing, and its
 * Billing Only member has no section (PRD §12 q1121, q1145).
 *
 * ## What is real and what is planted
 *
 * **Real, through the dashboard and P106d's routes:** the request (a purpose
 * too short refused on its box first), the acceptance and the withdrawal
 * (each behind a tick), the release — refused while `data_licensing.k_min` is
 * unset, then made once per period however often it is asked for — the table
 * page and the CSV, each asserted **in the stored rows** (the licence, the
 * release, `data_release_downloads`), the switch refusing a request and never
 * a withdrawal, and the 403 an Analyst gets from the release route.
 *
 * **Planted, and why:** the published datasets and the offer (an
 * administrator's acts — TASK-106m's console), and five published reviews by
 * made-up people with their consent answers (two yes and one no on one cell,
 * one yes alone on another, one never asked). Reviews and consents name no
 * account by foreign key, so the release's counts are this run's own:
 * the "no" and the unasked are absent, the lone yes is a withheld cell. The
 * web's switch is proved by `apps/web/e2e/data-licensing-consent.spec.ts`.
 * Licences, releases and downloads are append-only or referenced by them and
 * stay under this run's business; the datasets are retired in `afterAll`.
 *
 * ## The bill (TASK-106t)
 *
 * **Real:** the invoices table and the standing beside the release button,
 * the release refused `past_due` and then made, Take over the bill
 * (`PUT …/payer`, asserted on the stored payer), the pay route answering a
 * reasonless 503 on a machine with no Stripe, and the success arriving as a
 * **signed** `payment_intent.succeeded` through the API's own webhook,
 * ledger and event bus — which is what lifts `past_due`.
 *
 * **Planted, and why:** the past-due licence (its hourly run is
 * `api-worker`'s and charging needs Stripe), a saved card (Stripe Elements),
 * and the by-hand attempt the pay route records before Stripe answers (it
 * cannot create an intent here). Pay itself is drawn **disabled** with its
 * sentence — no publishable key on this machine (the P106g rule). The webhook
 * is received by a second api-core started for the run with a secret made up
 * for it (`STRIPE_WEBHOOK_REQUIRED`); without one the paying half skips.
 */

import { randomUUID } from 'node:crypto';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpConsentedReviews,
  databaseIsLocal,
  dataLicenceBilling,
  dataLicenceRows,
  dataReleaseRows,
  deliverIntentSucceeded,
  grantBusinessRole,
  offerDataLicence,
  plantByHandAttempt,
  plantConsentedReviews,
  plantPastDueLicence,
  plantPublishedDataset,
  plantSavedCard,
  removeSavedCards,
  restoreGlobalConfig,
  retirePlantedDatasets,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setFlagState,
  setGlobalConfig,
  STACK_REQUIRED,
  STRIPE_WEBHOOK_REQUIRED,
  stripeWebhookConfigured,
  type Account,
} from './support/fixtures';

const PREFIX = 'p106r';
const K_MIN = 'data_licensing.k_min';

interface Fixtures {
  readonly owner: Account;
  readonly analyst: Account;
  readonly billing: Account;
  readonly businessId: string;
  /** Counted by kind and rating, k = 2: the release this run collects. */
  readonly datasetId: string;
  readonly datasetTitle: string;
  /** A second dataset, asked for and withdrawn. */
  readonly otherDatasetId: string;
  /** A third, held under a priced licence that falls past due (TASK-106t). */
  readonly billedDatasetId: string;
  readonly subjects: readonly string[];
  readonly flag: string;
  readonly kMin: unknown;
}

let fixtures: Fixtures | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, analyst, billing, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}ana`),
    seedAccount(`${PREFIX}bill`),
    seedCategory(`${PREFIX}-research-${unique}`),
  ]);
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Research ${unique}`,
    slug: `${PREFIX}-research-${unique}`,
    categoryId: category.id,
  });
  for (const [account, role] of [
    [owner, 'business.owner'],
    [analyst, 'business.analyst'],
    [billing, 'business.billing_only'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId: business.id, role });
  }

  const datasetTitle = `${PREFIX} Reviews by kind and rating ${unique}`;
  const datasetId = await plantPublishedDataset({
    key: `${PREFIX}-reviews-${unique}`,
    title: datasetTitle,
    dimensions: ['reviewed', 'rating'],
    k: 2,
  });
  const otherDatasetId = await plantPublishedDataset({
    key: `${PREFIX}-months-${unique}`,
    title: `${PREFIX} Reviews by month ${unique}`,
    dimensions: ['month'],
    k: 2,
  });

  const billedDatasetId = await plantPublishedDataset({
    key: `${PREFIX}-billed-${unique}`,
    title: `${PREFIX} Reviews billed monthly ${unique}`,
    dimensions: ['reviewed', 'rating'],
    k: 2,
  });
  // The owner's saved card: what Take over the bill asks (`no_payment_method` otherwise).
  await plantSavedCard(owner.userId);

  // Five made-up reviewers of one product: two yes and one no at 7, one yes alone at 3, one silent.
  const subjects = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const product = randomUUID();
  await plantConsentedReviews([
    { userId: subjects[0]!, entityType: 'product', entityId: product, rating: 7, granted: true },
    { userId: subjects[1]!, entityType: 'product', entityId: product, rating: 7, granted: true },
    { userId: subjects[2]!, entityType: 'product', entityId: product, rating: 7, granted: false },
    { userId: subjects[3]!, entityType: 'product', entityId: product, rating: 3, granted: true },
    { userId: subjects[4]!, entityType: 'product', entityId: product, rating: 7, granted: null },
  ]);

  const flag = await setFlagState('data_licensing', 'enabled');
  // The floor starts unset — what an install ships — and the first test writes it.
  const kMin = await setGlobalConfig(K_MIN, 2);
  await restoreGlobalConfig(K_MIN, undefined);

  for (const account of [owner, analyst, billing]) {
    // One sign-in per account: the auth bucket is twenty a minute (P83d).
    // oxlint-disable-next-line no-await-in-loop -- sequential, for the throttle.
    cookies.set(account.email, await sessionCookies(browser, account));
  }

  fixtures = {
    owner,
    analyst,
    billing,
    businessId: business.id,
    datasetId,
    datasetTitle,
    otherDatasetId,
    billedDatasetId,
    subjects,
    flag,
    kMin,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await setFlagState('data_licensing', fixtures.flag === 'enabled' ? 'enabled' : 'disabled');
  await restoreGlobalConfig(K_MIN, fixtures.kMin);
  await cleanUpConsentedReviews(fixtures.subjects);
  await removeSavedCards(fixtures.owner.userId);
  await retirePlantedDatasets(PREFIX);
  await cleanUp(PREFIX);
});

test.describe.configure({ mode: 'serial' });

function need(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures as Fixtures;
}

async function as(page: Page, account: Account): Promise<void> {
  await useSession(page, cookies.get(account.email) ?? []);
}

function visible(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function axe(page: Page): Promise<void> {
  // `color-contrast` is P28's palette question, tracked in `a11y.spec.ts`.
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(result.violations).toEqual([]);
}

/** This UTC month, the period a monthly feed's release is made for. */
function thisMonth(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

test('the owner asks for a dataset, accepts the terms, and collects one release a period', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { owner, businessId, datasetId, datasetTitle } = need();
  await as(page, owner);

  // The catalogue lists the dataset; its page says what a release holds, and its k.
  await page.goto(`/b/${businessId}/data-licensing`);
  await expect(page.getByRole('heading', { name: 'How data licensing works' })).toBeVisible();
  await axe(page);
  await visible(page, `dataset-link-${datasetId}`).click();
  await page.waitForURL(`**/data-licensing/datasets/${datasetId}`);
  await expect(page.getByRole('heading', { name: datasetTitle, level: 1 })).toBeVisible();
  await expect(visible(page, 'dataset-column-subjects')).toHaveAttribute('data-role', 'subjects');
  await expect(visible(page, 'dataset-column-reviews')).toHaveAttribute('data-role', 'measure');
  await expect(visible(page, 'dataset-k')).toContainText('at least 2 different people');
  await axe(page);

  // A purpose too short is refused on its box, in words, and nothing is stored.
  const form = visible(page, 'licence-request-form');
  await form.getByTestId('licence-request-purpose').fill('Research');
  await expect(form.getByTestId('licence-request-purpose')).toHaveValue('Research');
  await form.getByTestId('licence-request-submit').click();
  await expect(visible(page, 'licence-request-purpose-hint')).toHaveText(
    'Say what the data is for, in 10 to 2,000 characters.',
  );
  await expect(form.getByTestId('licence-request-purpose')).toHaveValue('Research');
  expect(await dataLicenceRows(businessId)).toEqual([]);

  const purpose = 'Sizing demand for a second location, internal planning only.';
  await form.getByTestId('licence-request-purpose').fill(purpose);
  await expect(form.getByTestId('licence-request-purpose')).toHaveValue(purpose);
  await form.getByTestId('licence-request-delivery').selectOption('feed_monthly');
  await form.getByTestId('licence-request-submit').click();
  await page.waitForURL('**/data-licensing/licences/*?done=requested', { timeout: 60_000 });
  await expect(visible(page, 'data-licensing-done')).toHaveAttribute('data-outcome', 'requested');

  const [requested] = await dataLicenceRows(businessId);
  expect(requested).toMatchObject({
    datasetId,
    status: 'requested',
    purpose,
    delivery: 'feed',
    cadence: 'monthly',
    requestedBy: owner.userId,
  });
  const licenceId = requested!.id;
  await expect(visible(page, 'licence-status')).toHaveAttribute('data-status', 'requested');
  // Before an offer only Withdraw is drawn; no release can be asked for.
  await expect(visible(page, 'licence-accept')).toHaveCount(0);
  await expect(visible(page, 'licence-withdraw')).toBeVisible();
  await expect(visible(page, 'release-wait')).toContainText('only while the licence is active');
  await axe(page);

  // The dataset now links the open licence instead of offering a second request.
  await page.goto(`/b/${businessId}/data-licensing/datasets/${datasetId}`);
  await expect(visible(page, 'dataset-open-licence')).toContainText('Waiting for terms');
  await expect(visible(page, 'licence-request-form')).toHaveCount(0);

  // JEIGER offers terms (TASK-106m's act); the owner reads them and accepts behind a tick.
  // Free terms: a priced licence needs a saved card to accept and a paid invoice
  // before each release (TASK-106j), which the API's integration suite proves.
  await offerDataLicence(licenceId, {
    priceMinor: 0,
    currency: 'GBP',
    text: 'Internal research only; no resale.',
  });
  await page.goto(`/b/${businessId}/data-licensing/licences/${licenceId}`);
  await expect(visible(page, 'licence-status')).toHaveAttribute('data-status', 'offered');
  await expect(visible(page, 'licence-price')).toHaveText('£0.00');
  await expect(visible(page, 'licence-terms-text')).toHaveText(
    'Internal research only; no resale.',
  );
  await expect(page.getByText('Accepting charges this price to your saved card')).toBeVisible();
  await axe(page);

  // Unticked, the browser refuses the submit and nothing moves.
  await visible(page, 'licence-accept').click();
  await expect(visible(page, 'licence-status')).toHaveAttribute('data-status', 'offered');
  expect((await dataLicenceRows(businessId))[0]?.status).toBe('offered');
  await visible(page, 'licence-accept-confirm').check();
  await visible(page, 'licence-accept').click();
  await page.waitForURL('**?done=accepted', { timeout: 60_000 });
  expect((await dataLicenceRows(businessId))[0]).toMatchObject({
    status: 'active',
    acceptedBy: owner.userId,
  });
  await expect(visible(page, 'licence-status')).toHaveAttribute('data-status', 'active');
  await expect(visible(page, 'licence-settled')).toContainText('This licence is active.');

  // Until the floor is written nothing is released, and the 503 is worded by its status (q680).
  await visible(page, 'release-ask').click();
  await expect(visible(page, 'release-ask-refusal')).toHaveAttribute(
    'data-code',
    'service_unavailable',
  );
  await expect(visible(page, 'release-ask-refusal')).toContainText('Nothing was released');
  expect((await dataReleaseRows(licenceId)).releases).toEqual([]);

  // With k_min written, the first ask in the month makes the release…
  await setGlobalConfig(K_MIN, 2);
  await page.reload();
  await visible(page, 'release-ask').click();
  await page.waitForURL('**?done=released', { timeout: 60_000 });
  const first = await dataReleaseRows(licenceId);
  expect(first.releases).toHaveLength(1);
  const release = first.releases[0]!;
  expect(release.period).toBe(thisMonth());
  // Two yes at 7 is a row; the lone yes at 3 is withheld; the no and the unasked are absent.
  expect(release.rows).toEqual([['product', '7', 2, 2]]);
  expect(release.rowCount).toBe(1);
  expect(release.suppressedCells).toBe(1);
  // …and listing it reads no table, so nothing is recorded yet.
  expect(first.downloads).toEqual([]);
  await expect(visible(page, `release-rows-${release.id}`)).toHaveText('1');

  // A free period is still invoiced — decided once, `nothing_due`, never charged (ADR-168).
  const freeInvoice = page.locator('[data-testid^="invoice-status-"]').filter({ visible: true });
  await expect(freeInvoice).toHaveCount(1);
  await expect(freeInvoice).toHaveAttribute('data-status', 'nothing_due');
  await expect(visible(page, 'licence-billing-status')).toHaveAttribute('data-status', 'current');
  // Free: no bill to take over.
  await expect(visible(page, 'licence-take-over')).toHaveCount(0);

  // Asking again in the same period answers the same release.
  await visible(page, 'release-ask').click();
  await page.waitForURL('**?done=released', { timeout: 60_000 });
  expect((await dataReleaseRows(licenceId)).releases.map((row) => row.id)).toEqual([release.id]);
  await axe(page);

  // Opening the table is a recorded download, and the page says so.
  await visible(page, `release-view-${release.id}`).click();
  await page.waitForURL(`**/releases/${release.id}`);
  await expect(page.getByText('Opening this page was recorded as a download')).toBeVisible();
  await expect(visible(page, 'release-checksum')).toHaveText(release.checksum);
  await expect(visible(page, 'release-withheld')).toHaveText('1');
  const table = visible(page, 'release-table');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.locator('tbody tr').first()).toHaveText(/product\s*7\s*2\s*2/u);
  await axe(page);
  expect((await dataReleaseRows(licenceId)).downloads).toEqual([
    { userId: owner.userId, format: 'json' },
  ]);

  // The CSV through the dashboard's own route: the API's file, recorded as a CSV read.
  const href = await visible(page, 'release-csv').getAttribute('href');
  const csv = await page.request.get(href ?? '');
  expect(csv.status()).toBe(200);
  expect(csv.headers()['content-type']).toContain('text/csv');
  expect(csv.headers()['content-disposition']).toContain(`release-${thisMonth()}.csv`);
  expect(await csv.text()).toBe('reviewed,rating,subjects,reviews\r\nproduct,7,2,2\r\n');
  expect((await dataReleaseRows(licenceId)).downloads).toEqual([
    { userId: owner.userId, format: 'json' },
    { userId: owner.userId, format: 'csv' },
  ]);

  // A made-up id answers the route's one 404, and records nothing.
  const missing = await page.request.get(
    `/api/data-licensing/release-csv?business=${businessId}&licence=${licenceId}&release=${randomUUID()}`,
  );
  expect(missing.status()).toBe(404);
});

test('the switch refuses a new request but never a withdrawal', async ({ page }) => {
  test.setTimeout(150_000);
  const { owner, businessId, otherDatasetId } = need();
  await as(page, owner);
  const before = (await dataLicenceRows(businessId)).length;

  await setFlagState('data_licensing', 'disabled');
  try {
    await page.goto(`/b/${businessId}/data-licensing/datasets/${otherDatasetId}`);
    const form = visible(page, 'licence-request-form');
    const purpose = 'Seasonality of reviews, for staffing.';
    await form.getByTestId('licence-request-purpose').fill(purpose);
    await expect(form.getByTestId('licence-request-purpose')).toHaveValue(purpose);
    await form.getByTestId('licence-request-submit').click();
    await expect(visible(page, 'licence-request-refusal')).toHaveAttribute('data-code', 'flag');
    await expect(visible(page, 'licence-request-refusal')).toHaveText(
      'Data licensing is switched off at the moment.',
    );
    // The words survive the refusal (P88e), and nothing is stored.
    await expect(form.getByTestId('licence-request-purpose')).toHaveValue(purpose);
    expect(await dataLicenceRows(businessId)).toHaveLength(before);

    await setFlagState('data_licensing', 'enabled');
    await form.getByTestId('licence-request-submit').click();
    await page.waitForURL('**/data-licensing/licences/*?done=requested', { timeout: 60_000 });
    const [requested] = await dataLicenceRows(businessId);
    expect(requested).toMatchObject({
      datasetId: otherDatasetId,
      status: 'requested',
      delivery: 'export',
      cadence: null,
    });

    // Switched off again: withdrawing is never gated.
    await setFlagState('data_licensing', 'disabled');
    await page.reload();
    await visible(page, 'licence-withdraw-confirm').check();
    await visible(page, 'licence-withdraw').click();
    await page.waitForURL('**?done=withdrawn', { timeout: 60_000 });
    expect((await dataLicenceRows(businessId))[0]).toMatchObject({
      id: requested!.id,
      status: 'withdrawn',
    });
    await expect(visible(page, 'licence-settled')).toHaveText('This request was withdrawn.');
    await axe(page);

    // The dataset may be asked for again.
    await page.goto(`/b/${businessId}/data-licensing/datasets/${otherDatasetId}`);
    await expect(visible(page, 'licence-request-form')).toBeVisible();
  } finally {
    await setFlagState('data_licensing', 'enabled');
  }
});

test('an Analyst reads everything and commits nothing; Billing Only has no section', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const { analyst, billing, businessId, datasetId } = need();
  const licence = (await dataLicenceRows(businessId)).find(
    (row) => row.datasetId === datasetId && row.status === 'active',
  );
  test.skip(licence === undefined, 'needs the first test’s licence');
  const { releases } = await dataReleaseRows(licence!.id);

  await as(page, analyst);
  await page.goto(`/b/${businessId}/data-licensing`);
  await expect(visible(page, 'data-licensing-needs-billing')).toContainText(
    'permission.billing.manage',
  );
  await expect(visible(page, `licence-status-${licence!.id}`)).toHaveAttribute(
    'data-status',
    'active',
  );
  await axe(page);

  await page.goto(`/b/${businessId}/data-licensing/datasets/${datasetId}`);
  await expect(visible(page, 'dataset-open-licence')).toBeVisible();

  await page.goto(`/b/${businessId}/data-licensing/licences/${licence!.id}`);
  await expect(visible(page, 'release-ask')).toHaveCount(0);
  await expect(visible(page, 'release-wait')).toContainText('permission.billing.manage');
  // Invoices are money: read on billing, which the Analyst lacks — said, never a refused read.
  await expect(visible(page, 'invoices-need-billing')).toContainText('permission.billing.manage');
  await expect(visible(page, `release-view-${releases[0]!.id}`)).toBeVisible();
  await axe(page);

  // The API is the judge: the release route refuses the Analyst outright.
  const refused = await apiAs(
    analyst,
    `/businesses/${businessId}/data-licences/${licence!.id}/releases`,
    { method: 'POST', body: {} },
  );
  expect(refused.status).toBe(403);

  // Billing Only holds billing alone: no node, and the section is a permission page (q1145).
  await as(page, billing);
  await page.goto(`/b/${businessId}`);
  await expect(page.getByRole('link', { name: 'Data licensing' })).toHaveCount(0);
  await page.goto(`/b/${businessId}/data-licensing`);
  await expect(page.getByText('permission.business.analytics')).toBeVisible();
  await expect(visible(page, 'licence-request-form')).toHaveCount(0);
});

test('a past-due licence: the failed invoice, the bill taken over, paid by hand, then the release', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { owner, businessId, billedDatasetId } = need();
  await setGlobalConfig(K_MIN, 2);
  const { licenceId, invoiceId, period } = await plantPastDueLicence({
    businessId,
    datasetId: billedDatasetId,
    acceptedBy: owner.userId,
    priceMinor: 12_500,
    currency: 'GBP',
  });
  await as(page, owner);
  const here = `/b/${businessId}/data-licensing/licences/${licenceId}`;
  await page.goto(here);

  // The standing, the failed invoice and why it failed, and the notice beside the release button.
  await expect(visible(page, 'licence-billing-status')).toHaveAttribute('data-status', 'past_due');
  await expect(visible(page, 'licence-past-due')).toBeVisible();
  await expect(visible(page, `invoice-status-${invoiceId}`)).toHaveAttribute(
    'data-status',
    'failed',
  );
  await expect(visible(page, `invoice-amount-${invoiceId}`)).toHaveText('£125.00');
  await expect(visible(page, `invoice-error-${invoiceId}`)).toHaveText(
    'Nobody pays this licence yet. Take over the bill to pay it.',
  );
  await expect(visible(page, 'release-billing-notice')).toHaveAttribute('data-notice', 'past_due');
  // No Stripe publishable key on this machine: Pay is drawn, disabled, with its sentence.
  await expect(visible(page, `invoice-pay-${invoiceId}`)).toBeDisabled();
  await expect(visible(page, `invoice-no-stripe-${invoiceId}`)).toBeVisible();
  await axe(page);

  // A release meets the failed invoice, in words, and nothing is made.
  await visible(page, 'release-ask').click();
  await expect(visible(page, 'release-ask-refusal')).toHaveAttribute('data-code', 'past_due');
  await expect(visible(page, 'release-ask-refusal')).toHaveText(
    'An invoice for this licence is unpaid, so nothing more is delivered until it is paid.',
  );
  expect((await dataReleaseRows(licenceId)).releases).toEqual([]);

  // The owner holds a saved card and takes the bill over: the stored payer is theirs.
  await visible(page, 'licence-take-over').click();
  await page.waitForURL('**?done=payer', { timeout: 60_000 });
  await expect(visible(page, 'data-licensing-done')).toHaveAttribute('data-outcome', 'payer');
  expect((await dataLicenceBilling(licenceId)).payerUserId).toBe(owner.userId);
  await axe(page);

  // The pay route Pay would call, with a key: no Stripe here, so a reasonless 503 and no ledger row.
  const unpaid = await apiAs(
    owner,
    `/businesses/${businessId}/data-licences/${licenceId}/invoices/${invoiceId}/pay`,
    { method: 'POST', body: {}, idempotencyKey: randomUUID() },
  );
  expect(unpaid.status).toBe(503);
  expect((await dataLicenceBilling(licenceId)).invoices).toEqual([
    expect.objectContaining({ id: invoiceId, status: 'failed', transactionId: null }),
  ]);

  test.skip(!stripeWebhookConfigured(), STRIPE_WEBHOOK_REQUIRED);

  // Paid by hand: the attempt Pay records, then Stripe's signed success through the API's webhook.
  const attempt = await plantByHandAttempt({ invoiceId, payerUserId: owner.userId });
  const delivered = await deliverIntentSucceeded({
    intentId: attempt.intentId,
    amountMinor: 12_500,
    currency: 'GBP',
    metadata: {
      jeiger_user_id: owner.userId,
      jeiger_transaction_id: attempt.transactionId,
      jeiger_business_id: businessId,
      jeiger_data_licence_invoice: invoiceId,
    },
  });
  expect(delivered.status, delivered.body).toBe(201);
  // The event bus carries it to data licensing; the stored invoice is paid and past_due lifted.
  await expect
    .poll(async () => dataLicenceBilling(licenceId), { timeout: 30_000 })
    .toMatchObject({
      billingStatus: 'current',
      invoices: [{ id: invoiceId, status: 'paid', transactionId: attempt.transactionId }],
    });

  await page.goto(here);
  await expect(visible(page, 'licence-billing-status')).toHaveAttribute('data-status', 'current');
  await expect(visible(page, `invoice-status-${invoiceId}`)).toHaveAttribute('data-status', 'paid');
  await expect(visible(page, 'release-billing-notice')).toHaveCount(0);
  await expect(visible(page, `invoice-pay-${invoiceId}`)).toHaveCount(0);
  await axe(page);

  // And the release is made, for the period that was paid for.
  await visible(page, 'release-ask').click();
  await page.waitForURL('**?done=released', { timeout: 60_000 });
  const { releases } = await dataReleaseRows(licenceId);
  expect(releases.map((release) => release.period)).toEqual([period]);
  expect(releases[0]?.rows).toEqual([['product', '7', 2, 2]]);
});
