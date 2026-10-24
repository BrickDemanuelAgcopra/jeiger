/**
 * TASK-107k's dashboard acceptance, end to end: the SDK partner console over
 * TASK-107c/d's `/businesses/:id/sdk/licences/*` (ADR-172, ADR-173).
 *
 * 1. **Keys, proved where they land.** The Owner reaches SDK licences from
 *    the sidebar and opens the active licence: its engines with their routes,
 *    and that its keys are refused with 402 while a bill is unpaid — the
 *    gateway's order. A key with a range that is not CIDR is refused on its
 *    box, nothing stored; a good one is minted, its secret shown once and the
 *    stored row holding only the secret's SHA-256 and the range; it is
 *    revoked. With `sdk_licensing` switched off a mint is refused in words
 *    and nothing is stored.
 * 2. **Usage.** Last month's planted calls per day and engine, and the closed
 *    rollup; a month that is not one is said.
 * 3. **Bills.** The planted failed invoice is worded as the card's decline,
 *    the licence past due, nobody paying. Pay is drawn disabled with its
 *    sentence (no Stripe publishable key on this machine — the pay route is
 *    pinned by the action test). With no saved card the Owner is sent to
 *    Billing; with one they take the bills on, asserted on the stored payer.
 *    A gross the box cannot read is refused on it, nothing stored; last
 *    month's is declared in minor units, stored, and no longer offered.
 * 4. **A draft and an ended licence.** The draft is not served yet and mints;
 *    nothing is declarable. The ended one says JEIGER's reason and mints
 *    nothing.
 * 5. **Isolation and permission.** Another business's licence is the same
 *    "no such licence" as none, on both pages; a business that holds none is
 *    told who issues them; a Marketing member has no node and the page
 *    refuses.
 * 6. **axe** on every page of the section.
 *
 * **Planted, and why:** licences are JEIGER's acts (TASK-107j's console) and
 * this dashboard has no staff session; the usage rows are the meter's and the
 * rollup's, and the failed invoice the `sdk-billing` run's on a declined card
 * (which needs Stripe). Partners, licences and everything under them are kept
 * like `admin_audit` rows (`RESTRICT` children) under the run's name.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise.
 * `sdk_licensing` is switched on for the run and put back as found.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  plantSavedCard,
  plantSdkActivity,
  plantSdkLicence,
  plantSdkLicensee,
  removeSavedCards,
  sdkKeyHashOf,
  sdkKeyRows,
  sdkLicencePayer,
  sdkStatementRows,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p107k';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

interface Fixtures {
  readonly owner: Account;
  readonly marketing: Account;
  readonly otherOwner: Account;
  readonly businessId: string;
  readonly otherBusinessId: string;
  readonly liveId: string;
  readonly liveName: string;
  readonly draftId: string;
  readonly endedId: string;
  /** A licence a third business holds: never reachable from this one. */
  readonly foreignId: string;
  readonly invoiceId: string;
  readonly month: string;
  readonly flag: string;
}

let fixtures: Fixtures | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, marketing, otherOwner, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}mkt`),
    seedAccount(`${PREFIX}other`),
    seedCategory(`${PREFIX}-engines-${unique}`),
  ]);
  const [business, otherBusiness, foreignBusiness] = await Promise.all(
    ['Licensee', 'Plain', 'Foreign'].map((name) =>
      seedUnclaimedBusiness({
        name: `${PREFIX} ${name} ${unique}`,
        slug: `${PREFIX}-${name.toLowerCase()}-${unique}`,
        categoryId: category.id,
      }),
    ),
  );
  for (const [account, businessId, role] of [
    [owner, business!.id, 'business.owner'],
    [marketing, business!.id, 'business.marketing'],
    [otherOwner, otherBusiness!.id, 'business.owner'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId, role });
  }

  const { partnerId } = await plantSdkLicensee({
    businessId: business!.id,
    name: `${RUN} licensee`,
  });
  const foreign = await plantSdkLicensee({
    businessId: foreignBusiness!.id,
    name: `${RUN} foreign licensee`,
  });
  const liveName = `${RUN} Arcade engines`;
  const live = await plantSdkLicence({
    partnerId,
    name: liveName,
    state: 'active',
    engines: ['rps', 'reviews'],
    startsMonthsAgo: 3,
  });
  const draft = await plantSdkLicence({
    partnerId,
    name: `${RUN} Matching pilot`,
    state: 'draft',
    engines: ['matching'],
    startsMonthsAgo: 0,
  });
  const ended = await plantSdkLicence({
    partnerId,
    name: `${RUN} Old reviews`,
    state: 'ended',
    engines: ['reviews'],
    startsMonthsAgo: 6,
  });
  const other = await plantSdkLicence({
    partnerId: foreign.partnerId,
    name: `${RUN} Foreign engines`,
    state: 'active',
    engines: ['rps'],
    startsMonthsAgo: 1,
  });
  const { invoiceId, month } = await plantSdkActivity(live.licenceId);
  const flag = await setFlagState('sdk_licensing', 'enabled');

  fixtures = {
    owner,
    marketing,
    otherOwner,
    businessId: business!.id,
    otherBusinessId: otherBusiness!.id,
    liveId: live.licenceId,
    liveName,
    draftId: draft.licenceId,
    endedId: ended.licenceId,
    foreignId: other.licenceId,
    invoiceId,
    month,
    flag,
  };
  for (const account of [owner, marketing, otherOwner]) {
    // oxlint-disable-next-line no-await-in-loop -- one sign-in at a time (the auth throttle).
    cookies.set(account.email, await sessionCookies(browser, account));
  }
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await setFlagState('sdk_licensing', fixtures.flag === 'enabled' ? 'enabled' : 'disabled');
  await removeSavedCards(fixtures.owner.userId);
  await cleanUp(PREFIX);
});

function ready(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures!;
}

async function as(page: Page, account: Account): Promise<void> {
  await useSession(page, cookies.get(account.email) ?? []);
}

/** Fill a box and read it back (WebKit can empty a controlled box after `fill()`). */
async function type(page: Page, testId: string, value: string): Promise<void> {
  const box = page.getByTestId(testId);
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass();
}

async function landed(page: Page, outcome: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`done=${outcome}`, 'u'));
  await expect(page.getByTestId('sdk-done')).toHaveAttribute('data-outcome', outcome);
}

test('keys minted, shown once and revoked, and the switch', async ({ page }) => {
  test.setTimeout(180_000);
  const f = ready();
  await as(page, f.owner);

  await page.goto(`/b/${f.businessId}`);
  await page
    .getByRole('navigation', { name: /dashboard sections/iu })
    .getByRole('link', { name: 'SDK licences' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'SDK licences' })).toBeVisible();
  for (const [id, state] of [
    [f.liveId, 'active'],
    [f.draftId, 'draft'],
    [f.endedId, 'ended'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one row, asserted in turn.
    await expect(page.getByTestId(`sdk-licence-state-${id}`)).toHaveAttribute('data-state', state);
  }
  await expect(page.getByTestId(`sdk-licence-billing-${f.liveId}`)).toHaveAttribute(
    'data-status',
    'past_due',
  );
  await expect(page.getByTestId(`sdk-licence-link-${f.foreignId}`)).toHaveCount(0);
  await page.getByTestId(`sdk-licence-link-${f.liveId}`).click();
  await expect(page.getByRole('heading', { level: 1, name: f.liveName })).toBeVisible();
  await expect(page.getByTestId('sdk-licence-engines')).toContainText(
    'POST /api/v1/public/engines/rps/matches',
  );
  await expect(page.getByTestId('sdk-licence-engines')).toContainText(
    'POST /api/v1/public/engines/reviews/aggregates',
  );
  await expect(page.getByTestId('sdk-licence-serving')).toHaveAttribute('data-serving', 'past_due');
  // The licensee never moves its licence: no standing control is drawn.
  await expect(
    page.getByRole('button', { name: /^(?:Activate|Suspend|Reinstate|End)$/u }),
  ).toHaveCount(0);

  // A range that is not CIDR: refused on its box, nothing stored.
  await type(page, 'sdk-key-mint-name', 'Production');
  await type(page, 'sdk-key-mint-cidrs', '203.0.113.0/24\nnot a range');
  await page.getByTestId('sdk-key-mint-submit').click();
  await expect(page.getByTestId('sdk-key-mint-cidrs-hint')).toContainText('Write each address');
  expect(await sdkKeyRows(f.liveId)).toEqual([]);

  // A good one: the secret once, the row holding only its hash and the range.
  await type(page, 'sdk-key-mint-cidrs', '203.0.113.0/24');
  await page.getByTestId('sdk-key-mint-submit').click();
  const secretBox = page.getByTestId('sdk-key-secret-value');
  await expect(secretBox).toHaveValue(/^jsk_[A-Za-z0-9_-]{43}$/u);
  const secret = await secretBox.inputValue();
  const [stored] = await sdkKeyRows(f.liveId);
  expect(stored).toMatchObject({
    name: 'Production',
    allowedCidrs: ['203.0.113.0/24'],
    revoked: false,
    keyHash: sdkKeyHashOf(secret),
  });
  await expect(page.getByTestId(`sdk-key-name-${stored!.id}`)).toHaveText('Production');
  await expect(page.getByTestId(`sdk-key-cidrs-${stored!.id}`)).toHaveText('203.0.113.0/24');

  // Revoked: the row says so and the next read has no secret anywhere.
  await page.getByTestId(`sdk-key-revoke-confirm-${stored!.id}`).check();
  await page.getByTestId(`sdk-key-revoke-${stored!.id}`).click();
  await landed(page, 'revoked');
  await expect(page.getByTestId(`sdk-key-status-${stored!.id}`)).toHaveAttribute(
    'data-status',
    'revoked',
  );
  expect((await sdkKeyRows(f.liveId))[0]?.revoked).toBe(true);
  await expect(page.getByTestId('sdk-key-secret')).toHaveCount(0);
  expect(await page.content()).not.toContain(secret);

  // The switch off: a mint is refused in words, nothing stored.
  await setFlagState('sdk_licensing', 'disabled');
  try {
    await type(page, 'sdk-key-mint-name', 'Staging');
    await page.getByTestId('sdk-key-mint-submit').click();
    await expect(page.getByTestId('sdk-key-mint-refusal')).toHaveAttribute('data-code', 'flag');
    await expect(page.getByTestId('sdk-key-mint-refusal')).toContainText(
      'SDK licensing is switched off',
    );
    expect(await sdkKeyRows(f.liveId)).toHaveLength(1);
  } finally {
    await setFlagState('sdk_licensing', 'enabled');
  }
});

test('a month of usage per day and engine, and its rollup', async ({ page }) => {
  const f = ready();
  await as(page, f.owner);
  await page.goto(`/b/${f.businessId}/sdk/licences/${f.liveId}?month=${f.month}`);
  await expect(page.getByTestId('sdk-usage-month')).toHaveAttribute('data-month', f.month);
  await expect(page.getByTestId(`sdk-usage-${f.month}-03-rps`)).toHaveText('1,200');
  await expect(page.getByTestId(`sdk-usage-${f.month}-03-reviews`)).toHaveText('7');
  await expect(page.getByTestId(`sdk-usage-${f.month}-04-rps`)).toHaveText('34');
  // Not licensed and not metered: no column.
  await expect(page.getByTestId(`sdk-usage-${f.month}-03-matching`)).toHaveCount(0);
  await expect(page.getByTestId('sdk-usage-month-rps')).toHaveText('1,234');
  await expect(page.getByTestId('sdk-usage-month-status-rps')).toHaveAttribute(
    'data-status',
    'closed',
  );
  await expect(page.getByTestId('sdk-usage-later')).toBeVisible();

  await page.goto(`/b/${f.businessId}/sdk/licences/${f.liveId}?month=last-month`);
  await expect(page.getByTestId('sdk-usage-adjusted')).toBeVisible();
  await expect(page.getByTestId('sdk-usage-later')).toHaveCount(0);
});

test('bills: the failed invoice, the payer and a declared month', async ({ page }) => {
  test.setTimeout(120_000);
  const f = ready();
  await as(page, f.owner);
  await page.goto(`/b/${f.businessId}/sdk/licences/${f.liveId}`);
  await page.getByTestId('sdk-bills-link').click();
  await expect(page.getByRole('heading', { level: 1, name: f.liveName })).toBeVisible();

  await expect(page.getByTestId('sdk-bills-standing')).toHaveAttribute('data-status', 'past_due');
  await expect(page.getByTestId('sdk-bills-past-due')).toBeVisible();
  await expect(page.getByTestId('sdk-bills-payer')).toHaveAttribute('data-payer', 'nobody');
  await expect(page.getByTestId(`sdk-invoice-status-${f.invoiceId}`)).toHaveAttribute(
    'data-status',
    'failed',
  );
  await expect(page.getByTestId(`sdk-invoice-error-${f.invoiceId}`)).toHaveText(
    'The card was declined (card_declined).',
  );
  await expect(page.getByTestId(`sdk-invoice-amount-${f.invoiceId}`)).toHaveText('£49.50');
  // No Stripe publishable key on this machine: Pay is drawn, disabled, with its sentence.
  await expect(page.getByTestId(`sdk-invoice-pay-${f.invoiceId}`)).toBeDisabled();
  await expect(page.getByTestId(`sdk-invoice-no-stripe-${f.invoiceId}`)).toBeVisible();

  // No saved card: sent to Billing. With one: the bills taken on, in the stored row.
  await expect(page.getByTestId('sdk-take-over-card')).toContainText('save a card first');
  await expect(page.getByTestId('sdk-take-over')).toHaveCount(0);
  await plantSavedCard(f.owner.userId);
  await page.reload();
  await page.getByTestId('sdk-take-over').click();
  await landed(page, 'payer');
  await expect(page.getByTestId('sdk-bills-payer')).toHaveAttribute('data-payer', 'you');
  expect(await sdkLicencePayer(f.liveId)).toBe(f.owner.userId);
  await expect(page.getByTestId('sdk-take-over')).toHaveCount(0);

  // A gross the box cannot read: refused on it, nothing stored.
  const month = page.getByTestId('sdk-declare-month');
  await expect(month.locator('option')).toHaveCount(3);
  await month.selectOption(f.month);
  await type(page, 'sdk-declare-gross', 'lots');
  await type(page, 'sdk-declare-currency', 'usd');
  await page.getByTestId('sdk-declare-confirm').check();
  await page.getByTestId('sdk-declare-submit').click();
  await expect(page.getByText('Write the gross the engines made')).toBeVisible();
  expect(await sdkStatementRows(f.liveId)).toEqual([]);

  // Last month's gross, in minor units, stored — and no longer offered.
  await type(page, 'sdk-declare-gross', '12,500.50');
  await page.getByTestId('sdk-declare-submit').click();
  await landed(page, 'declared');
  expect(await sdkStatementRows(f.liveId)).toEqual([
    { month: f.month, base: 1_250_050, currency: 'USD' },
  ]);
  await expect(page.getByRole('row').filter({ hasText: 'Rev-share statement' })).toContainText(
    '$12,500.50 declared',
  );
  await expect(page.getByTestId('sdk-declare-month').locator('option')).toHaveCount(2);
  await expect(
    page.getByTestId('sdk-declare-month').locator(`option[value="${f.month}"]`),
  ).toHaveCount(0);
});

test('a draft licence mints and owes nothing; an ended one is a record', async ({ page }) => {
  const f = ready();
  await as(page, f.owner);
  await page.goto(`/b/${f.businessId}/sdk/licences/${f.draftId}`);
  await expect(page.getByTestId('sdk-licence-serving')).toHaveAttribute('data-serving', 'draft');
  await expect(page.getByTestId('sdk-key-mint')).toBeVisible();
  await page.goto(`/b/${f.businessId}/sdk/licences/${f.draftId}/bills`);
  await expect(page.getByTestId('sdk-declare-none')).toHaveText(
    'Nothing is owed until JEIGER activates the licence.',
  );

  await page.goto(`/b/${f.businessId}/sdk/licences/${f.endedId}`);
  await expect(page.getByTestId('sdk-licence-state')).toHaveAttribute('data-state', 'ended');
  await expect(page.getByTestId('sdk-licence-reason')).toHaveText('Closed after the pilot ended.');
  await expect(page.getByTestId('sdk-licence-serving')).toHaveAttribute('data-serving', 'ended');
  await expect(page.getByTestId('sdk-key-ended')).toBeVisible();
  await expect(page.getByTestId('sdk-key-mint')).toHaveCount(0);
});

test('another business’s licence, a business with none, and a member without the key', async ({
  page,
}) => {
  const f = ready();
  await as(page, f.owner);
  for (const path of [
    `/b/${f.businessId}/sdk/licences/${f.foreignId}`,
    `/b/${f.businessId}/sdk/licences/${f.foreignId}/bills`,
    `/b/${f.businessId}/sdk/licences/not-an-id`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one page, visited in turn.
    await page.goto(path);
    // oxlint-disable-next-line no-await-in-loop -- asserted on the page just visited.
    await expect(page.getByTestId('sdk-licence-missing')).toHaveText(
      'There is no SDK licence with that id at this business.',
    );
  }
  await expect(page.locator('main form')).toHaveCount(0);

  await page.context().clearCookies();
  await as(page, f.otherOwner);
  await page.goto(`/b/${f.otherBusinessId}/sdk`);
  await expect(page.getByTestId('sdk-none')).toContainText('This business holds no SDK licence.');

  await page.context().clearCookies();
  await as(page, f.marketing);
  await page.goto(`/b/${f.businessId}`);
  await expect(
    page
      .getByRole('navigation', { name: /dashboard sections/iu })
      .getByRole('link', { name: 'SDK licences' }),
  ).toHaveCount(0);
  await page.goto(`/b/${f.businessId}/sdk/licences/${f.liveId}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'permission.developer.manage',
  );
  await expect(page.locator('main form')).toHaveCount(0);
});

/*
 * One test per screen, and WebKit runs axe in the page itself (`setLegacyMode`):
 * TASK-163, as `a11y.spec.ts`, which says why.
 */
test.describe('every page of the section passes axe', () => {
  const screens: readonly (readonly [string, (f: Fixtures) => string])[] = [
    ['/b/:id/sdk', (f) => `/b/${f.businessId}/sdk`],
    [
      '/b/:id/sdk/licences/:live?month',
      (f) => `/b/${f.businessId}/sdk/licences/${f.liveId}?month=${f.month}`,
    ],
    ['/b/:id/sdk/licences/:live/bills', (f) => `/b/${f.businessId}/sdk/licences/${f.liveId}/bills`],
    ['/b/:id/sdk/licences/:ended', (f) => `/b/${f.businessId}/sdk/licences/${f.endedId}`],
  ];
  for (const [screen, pathOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      const f = ready();
      await as(page, f.owner);
      const path = pathOf(f);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(TAGS)
        // The shell's tokens, tracked in `a11y.spec.ts` (every console spec).
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(results.violations, path).toEqual([]);
    });
  }
});
