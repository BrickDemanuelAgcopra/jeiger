/**
 * Monetization ▸ Partnerships/Affiliates and ▸ Commissions & Rev-Share
 * (TASK-106l · `MON-4`, `MON-3`; ADR-164).
 *
 * 1. **A partner's whole life in the console, proved where it lands.** A
 *    Super Admin registers one — a country the schema refuses is named on
 *    its box first, nothing stored —, activates it, drafts a contract (a
 *    91-day window refused on its box), activates it, makes a venue link to a
 *    published listing and disables it, and suspends the partner: without a
 *    reason refused before any request, with one stored with its reason.
 *    Each step is asserted in the stored row.
 * 2. **The conversions review.** A reversed conversion's accrual and reversal
 *    net to zero, its erased buyer said; a refused one names why.
 * 3. **Commissions & Rev-Share** draws the four partner-keyed streams, each
 *    with where it is reconciled.
 * 4. **The Read-only Auditor** reads every page and is offered no control.
 * 5. **axe** on every page of both consoles.
 * 6. **Payouts (TASK-106u).** A failed payout (no payout account) is listed
 *    by status, opened with the entry it claimed, and retried — the stored
 *    row's attempts rise and it fails the same way, because the partner still
 *    has no account; the Auditor is offered no Retry.
 * 7. **Ordering statements (TASK-106u).** A statement typed in the console
 *    settles one referred order's claim, fails another and names an order
 *    JEIGER never recorded — each asserted on the stored order and ledger
 *    row; the same reference again is refused, and nothing moves twice.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise. The
 * `affiliates` flag is switched on for the run and put back as found. The
 * conversions are **planted** (attribution needs a paid gift and `api-worker`)
 * and say so in `support/fixtures.ts`, as are the failed payout (the payout run
 * is `api-worker`'s) and the referred orders (a provider callback needs a
 * signed adapter). The statements use the one provider registered here,
 * `direct`, through the live integration partner that is it — created for the
 * run when none is, and terminated afterwards. Partners, contracts, links and
 * conversions are kept like `admin_audit` rows (commission entries are
 * append-only and reference them) under the run's `p106lpartners` prefix; the
 * listing is removed.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  API_BASE_URL,
  accessTokenFor,
  apiIsUp,
  cleanUpAccounts,
  cleanUpBusinesses,
  databaseIsLocal,
  enableFlag,
  flagState,
  orderingClaimRows,
  partnerContractRows,
  payoutRow,
  plantFailedPayout,
  plantOrderingClaims,
  partnerLinkRows,
  partnerRowByName,
  plantAffiliateConversions,
  relaxInternalMfa,
  restoreFlagState,
  restoreInternalMfa,
  seedPublishedListing,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p106lpartners';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const BASE = '/monetization/partnerships-affiliates';
const COMMISSIONS = '/monetization/commissions-rev-share';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let flagBefore: string | undefined;
let listingId: string | undefined;
/** A partner made through the API, with planted conversions. */
let fixturePartner: { id: string; reversed: string; refused: string } | undefined;
/** The live integration partner that is the `direct` provider, and whether this run made it. */
let directPartner: { id: string; made: boolean } | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  flagBefore = await flagState('affiliates');
  await enableFlag('affiliates');
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);

  listingId = await seedPublishedListing(PREFIX);
  const id = await createActivePartner(
    admin,
    `Fixture ${RUN}-${Math.random().toString(36).slice(2, 6)}`,
  );
  fixturePartner = { id, ...(await plantAffiliateConversions(id)) };
});

test.afterAll(async () => {
  if (admin === undefined) return;
  if (directPartner?.made === true) {
    // Frees the provider for the next run: one live partner per provider (q1160).
    await fetch(`${API_BASE_URL}/admin/partners/${directPartner.id}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await accessTokenFor(admin)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'terminate', reason: 'End of the TASK-106u e2e run.' }),
    });
  }
  await cleanUpBusinesses(PREFIX);
  await cleanUpAccounts(PREFIX);
  if (flagBefore !== undefined) await restoreFlagState('affiliates', flagBefore);
  await restoreInternalMfa();
});

/** An active affiliate with an active contract, through the real admin routes. */
async function createActivePartner(account: StaffAccount, name: string): Promise<string> {
  const headers = {
    Authorization: `Bearer ${await accessTokenFor(account)}`,
    'Content-Type': 'application/json',
  };
  const call = async (path: string, body: unknown): Promise<{ id: string }> => {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as { id: string };
  };
  const { id } = await call('/admin/partners', {
    kind: 'affiliate',
    name,
    country: 'CA',
    businessId: null,
    userId: null,
    website: null,
    notes: null,
  });
  await call(`/admin/partners/${id}/status`, { action: 'activate', reason: null });
  const contract = await call(`/admin/partners/${id}/contracts`, {
    startsAt: new Date(Date.now() - 86_400_000).toISOString(),
    endsAt: null,
    cookieWindowDays: 30,
    attributionModel: 'last_click',
    terms: null,
  });
  await call(`/admin/partners/${id}/contracts/${contract.id}/status`, { action: 'activate' });
  return id;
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

test('a partner registered, contracted, linked and suspended in the console', async ({ page }) => {
  test.skip(admin === undefined || listingId === undefined, STACK_REQUIRED);
  test.setTimeout(240_000);
  const name = `${RUN} Northern ${Math.random().toString(36).slice(2, 6)}`;
  await useSession(page, adminSession);

  await page.goto(BASE);
  await expect(
    page.getByRole('heading', { name: 'Partnerships/Affiliates', level: 1 }),
  ).toBeVisible();

  // A country the schema refuses lands on its box; nothing is stored.
  const register = page.getByRole('form', { name: 'Register a partner' });
  await type(page, 'Name', name);
  await type(page, 'Country', 'C1');
  await register.getByRole('button', { name: 'Register partner' }).click();
  await expect(register.getByText('A two-letter country code, e.g. CA.')).toBeVisible();
  expect(await partnerRowByName(name)).toBeUndefined();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);

  await type(page, 'Country', 'CA');
  await register.getByRole('button', { name: 'Register partner' }).click();
  await expect(outcome(page, 'Registered as pending')).toBeVisible();
  const stored = await partnerRowByName(name);
  expect(stored).toMatchObject({ state: 'pending', kind: 'affiliate', country: 'CA' });
  const partnerId = stored!.id;
  await expect(page).toHaveURL(new RegExp(`${BASE}/partners/${partnerId}`, 'u'));
  // No link can be made while pending.
  await expect(page.getByText('A pending partner’s links take no clicks.')).toBeVisible();

  await page
    .getByRole('form', { name: 'Partner standing' })
    .getByRole('button', { name: 'Activate', exact: true })
    .click();
  await expect(outcome(page, 'Active. Its links take clicks')).toBeVisible();
  expect((await partnerRowByName(name))?.state).toBe('active');
  await expect(page.getByText('No contract is in force')).toBeVisible();

  // A window beyond the bound is refused on its box; nothing is stored.
  await type(page, 'Cookie window (days)', '91');
  await page.getByRole('button', { name: 'Draft contract' }).click();
  await expect(page.getByText('A whole number of days from 1 to 90.')).toBeVisible();
  expect(await partnerContractRows(partnerId)).toEqual([]);

  await type(page, 'Cookie window (days)', '45');
  await page.getByRole('button', { name: 'Draft contract' }).click();
  await expect(outcome(page, 'The contract was drafted')).toBeVisible();
  expect(await partnerContractRows(partnerId)).toEqual([{ state: 'draft', cookieWindowDays: 45 }]);

  await page.getByRole('button', { name: /^Activate the contract starting/u }).click();
  await expect(outcome(page, 'The contract is in force')).toBeVisible();
  expect(await partnerContractRows(partnerId)).toEqual([{ state: 'active', cookieWindowDays: 45 }]);

  // A venue link to the published listing.
  const make = page.getByRole('form', { name: 'Make a link' });
  await make.getByLabel('Links to', { exact: true }).selectOption('venue');
  await type(page, 'Product or listing id', listingId!);
  await make.getByRole('button', { name: 'Make link' }).click();
  await expect(outcome(page, 'The link was made')).toBeVisible();
  const [link] = await partnerLinkRows(partnerId);
  expect(link).toMatchObject({ targetKind: 'venue', targetId: listingId, disabled: false });
  await expect(page.getByText(`/a/${link!.code}`)).toBeVisible();

  await page.getByRole('button', { name: `Disable link ${link!.code}` }).click();
  await expect(outcome(page, 'The link was disabled')).toBeVisible();
  expect((await partnerLinkRows(partnerId))[0]?.disabled).toBe(true);

  // A suspension without a reason is refused before any request; with one it lands.
  const standing = page.getByRole('form', { name: 'Partner standing' });
  await standing.getByRole('button', { name: 'Suspend' }).click();
  await expect(standing.getByText('Say why — the partner is told.')).toBeVisible();
  expect((await partnerRowByName(name))?.state).toBe('active');
  await type(page, 'Reason', 'Click pattern under review');
  await standing.getByRole('button', { name: 'Suspend' }).click();
  await expect(outcome(page, 'Suspended. Clicks and new attributions stopped')).toBeVisible();
  expect(await partnerRowByName(name)).toMatchObject({
    state: 'suspended',
    stateReason: 'Click pattern under review',
  });
  await expect(page.getByText('A suspended partner’s links take no clicks.')).toBeVisible();
});

test('the conversions review: a reversal nets to zero, a refusal says why', async ({ page }) => {
  test.skip(fixturePartner === undefined, STACK_REQUIRED);
  const planted = fixturePartner!;
  await useSession(page, adminSession);

  await page.goto(`${BASE}/conversions?partnerId=${planted.id}&state=refused`);
  const rows = page.getByRole('table', { name: 'Conversions, newest first' }).getByRole('row');
  await expect(rows).toHaveCount(2); // the header and the one refusal
  await expect(rows.nth(1)).toContainText('Refused — too_fast');

  await page.goto(`${BASE}/conversions/${planted.refused}`);
  await expect(
    page.getByText(
      'The purchase followed the click faster than affiliates.min_seconds_to_convert allows.',
    ),
  ).toBeVisible();
  await expect(page.getByText('A refused conversion owes nothing.')).toBeVisible();

  await page.goto(`${BASE}/conversions/${planted.reversed}`);
  const entries = page.getByRole('table', { name: 'Commission entries' }).getByRole('row');
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(1)).toContainText('Accrual');
  await expect(entries.nth(2)).toContainText('Reversal');
  await expect(page.getByText(/^Net:/u)).toContainText('0.00');
  await expect(page.getByText('the entries and the figure disagree')).toHaveCount(0);
  await expect(page.getByText('Erased', { exact: true })).toBeVisible();

  await page.goto(`${BASE}/conversions?partnerId=not-an-id`);
  await expect(
    page.getByText('That partner id is not an id, so every partner is shown.'),
  ).toBeVisible();
});

test('Commissions & Rev-Share draws the four partner-keyed streams', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);
  await page.goto(COMMISSIONS);
  await expect(
    page.getByRole('heading', { name: 'Commissions & Rev-Share', level: 1 }),
  ).toBeVisible();
  await Promise.all(
    [
      'referral_commission',
      'affiliate_commission',
      'commission_ordering',
      'ad_syndication_share',
    ].map((stream) =>
      expect(page.getByRole('heading', { name: stream, exact: true })).toBeVisible(),
    ),
  );
  // TASK-106u: payouts and the ordering reconciliation are built, and the page says where.
  await expect(page.getByText(/Partnerships\/Affiliates ▸ Payouts/u)).toBeVisible();
  await expect(page.getByText(/Partnerships\/Affiliates ▸ Ordering statements/u)).toBeVisible();
  await expect(page.getByText(/not built/u)).toHaveCount(0);
  // Read-only: nothing on the page writes.
  await expect(page.locator('main form')).toHaveCount(0);
});

test('the Read-only Auditor reads every page and is offered no control', async ({ page }) => {
  test.skip(auditor === undefined || fixturePartner === undefined, STACK_REQUIRED);
  const planted = fixturePartner!;
  await useSession(page, auditorSession);

  await page.goto(BASE);
  await expect(page.getByRole('table', { name: 'Partners, newest first' })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Register a partner' })).toHaveCount(0);
  await expect(page.getByText(/Registering or changing a partner needs/u)).toBeVisible();

  await page.goto(`${BASE}/partners/${planted.id}`);
  await expect(page.getByRole('table', { name: 'Contracts, newest first' })).toBeVisible();
  await Promise.all(
    ['Suspend', 'Terminate', 'End', 'Make link', 'Draft contract', 'Save partner'].map((name) =>
      expect(page.getByRole('button', { name, exact: true })).toHaveCount(0),
    ),
  );
  await expect(page.getByRole('button', { name: /^Disable link/u })).toHaveCount(0);
  await expect(page.getByText(/Changing a partner’s standing needs/u)).toBeVisible();

  await page.goto(`${BASE}/conversions/${planted.reversed}`);
  await expect(page.getByRole('table', { name: 'Commission entries' })).toBeVisible();
  await page.goto(COMMISSIONS);
  await expect(
    page.getByRole('heading', { name: 'affiliate_commission', exact: true }),
  ).toBeVisible();
});

/*
 * One test per screen (TASK-163), as `a11y.spec.ts` since TASK-132: as one
 * walk, WebKit timed out in `frame.evaluate` with no screen named (run
 * 40026350407). WebKit runs axe in the page itself (`setLegacyMode`), because
 * the blank page axe opens to finish a run can stop answering there; the
 * console has no cross-origin frames, so legacy mode tests what the default does.
 */
test.describe('axe finds nothing on the consoles', () => {
  type Planted = NonNullable<typeof fixturePartner>;
  const screens: readonly (readonly [string, (planted: Planted) => string])[] = [
    [BASE, () => BASE],
    [`${BASE}/partners/:id`, (planted) => `${BASE}/partners/${planted.id}`],
    [`${BASE}/conversions`, () => `${BASE}/conversions`],
    [`${BASE}/conversions/:reversed`, (planted) => `${BASE}/conversions/${planted.reversed}`],
    [`${BASE}/conversions/:refused`, (planted) => `${BASE}/conversions/${planted.refused}`],
    [`${BASE}/payouts`, () => `${BASE}/payouts`],
    [`${BASE}/ordering-statements`, () => `${BASE}/ordering-statements`],
    [COMMISSIONS, () => COMMISSIONS],
  ];
  for (const [screen, pathOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(fixturePartner === undefined, STACK_REQUIRED);
      const path = pathOf(fixturePartner!);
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

/** The live integration partner that is the `direct` provider: the existing one, or one made for the run. */
async function directProvider(account: StaffAccount): Promise<string> {
  if (directPartner !== undefined) return directPartner.id;
  const headers = {
    Authorization: `Bearer ${await accessTokenFor(account)}`,
    'Content-Type': 'application/json',
  };
  const listed = await fetch(
    `${API_BASE_URL}/admin/partners?kind=integration&state=active&limit=100`,
    {
      headers,
    },
  );
  const { items } = (await listed.json()) as {
    items: { id: string; orderingProvider: string | null }[];
  };
  const existing = items.find((partner) => partner.orderingProvider === 'direct');
  if (existing !== undefined) {
    directPartner = { id: existing.id, made: false };
    return existing.id;
  }
  const created = await fetch(`${API_BASE_URL}/admin/partners`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      kind: 'integration',
      name: `Direct ordering ${RUN}`,
      country: 'GB',
      businessId: null,
      userId: null,
      website: null,
      notes: null,
      orderingProvider: 'direct',
    }),
  });
  if (!created.ok) throw new Error(`register direct: ${created.status} ${await created.text()}`);
  const { id } = (await created.json()) as { id: string };
  const activated = await fetch(`${API_BASE_URL}/admin/partners/${id}/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'activate', reason: null }),
  });
  if (!activated.ok) throw new Error(`activate direct: ${activated.status}`);
  directPartner = { id, made: true };
  return id;
}

test('a failed payout: listed by status, its entry shown, and retried', async ({ page }) => {
  test.skip(fixturePartner === undefined || auditor === undefined, STACK_REQUIRED);
  const planted = fixturePartner!;
  const { payoutId, conversionId } = await plantFailedPayout(planted.id);
  await useSession(page, adminSession);

  await page.goto(`${BASE}/payouts?partnerId=${planted.id}&status=failed`);
  await expect(page.getByTestId(`payout-status-${payoutId}`)).toHaveText('failed');
  await page.getByRole('link', { name: 'Open' }).first().click();
  await page.waitForURL(`**/payouts/${payoutId}`);
  await expect(page.getByRole('heading', { name: 'Payout of CA$6.00', level: 1 })).toBeVisible();
  await expect(page.getByText('no_payout_account')).toBeVisible();
  const entries = page.getByRole('table', { name: 'Commission entries this payout claimed' });
  await expect(entries.getByRole('row')).toHaveCount(2);
  await expect(entries.getByRole('link', { name: conversionId.slice(0, 8) })).toBeVisible();

  // Retry runs the real payout path: the partner still has no account, so it fails the same way.
  await page.getByRole('button', { name: 'Retry the payout' }).click();
  await expect(outcome(page, /Tried again with the same transfer key/u)).toBeVisible();
  expect(await payoutRow(payoutId)).toEqual({
    status: 'failed',
    attempts: 2,
    lastError: 'no_payout_account',
  });

  // The Auditor reads it and is offered no Retry.
  await useSession(page, auditorSession);
  await page.goto(`${BASE}/payouts/${payoutId}`);
  await expect(page.getByTestId('payout-status')).toHaveText('failed');
  await expect(page.getByRole('button', { name: 'Retry the payout' })).toHaveCount(0);
  await expect(page.getByText(/Retrying a payout needs/u)).toBeVisible();
});

test('an ordering statement settles one claim, fails another, and is recorded once', async ({
  page,
}) => {
  test.skip(admin === undefined || auditor === undefined, STACK_REQUIRED);
  await directProvider(admin!);
  const tag = RUN.replaceAll('-', '');
  const settles = `${tag}-a`;
  const fails = `${tag}-b`;
  const unknown = `${tag}-z`;
  await plantOrderingClaims('direct', [
    { providerOrderId: settles, subtotalMinor: 4000, commissionMinor: 400, currency: 'GBP' },
    { providerOrderId: fails, subtotalMinor: 2000, commissionMinor: 200, currency: 'GBP' },
  ]);
  await useSession(page, adminSession);
  await page.goto(`${BASE}/ordering-statements`);

  const reference = `${tag}-sept`;
  await type(page, 'Provider', 'direct');
  await type(page, 'Statement reference', reference);
  await type(page, 'Period from', '2026-09-01');
  await type(page, 'Period to', '2026-09-30');
  const lines = [
    `${settles} | accepted | 4.00 | GBP`,
    `${fails} | rejected | 2.00 | GBP | not ours`,
    `${unknown} | accepted | 1.00 | GBP`,
  ].join('\n');
  await type(page, 'Orders', lines);
  await page.getByRole('button', { name: 'Record the statement' }).click();
  await page.waitForURL('**/ordering-statements/*?done=recorded', { timeout: 60_000 });
  await expect(outcome(page, /The statement was recorded/u)).toBeVisible();
  await expect(page.getByTestId(`statement-outcome-${settles}`)).toHaveText('settled');
  await expect(page.getByTestId(`statement-outcome-${fails}`)).toHaveText('rejected');
  await expect(page.getByTestId(`statement-outcome-${unknown}`)).toHaveText('unknown_order');

  // The stored claims moved: one succeeded, one failed — once.
  expect(await orderingClaimRows('direct')).toMatchObject({
    [settles]: { reconciliation: 'settled', status: 'succeeded' },
    [fails]: { reconciliation: 'rejected', status: 'failed' },
  });

  // The same reference again is refused as the API words it, and the boxes are kept.
  await page.goto(`${BASE}/ordering-statements`);
  await type(page, 'Provider', 'direct');
  await type(page, 'Statement reference', reference);
  await type(page, 'Period from', '2026-09-01');
  await type(page, 'Period to', '2026-09-30');
  await type(page, 'Orders', `${settles} | rejected | 4.00 | GBP`);
  await page.getByRole('button', { name: 'Record the statement' }).click();
  await expect(page.getByText('That statement has already been recorded.')).toBeVisible();
  await expect(page.getByLabel('Statement reference', { exact: true })).toHaveValue(reference);
  expect((await orderingClaimRows('direct'))[settles]).toEqual({
    reconciliation: 'settled',
    status: 'succeeded',
  });

  // A line the box cannot read is named before any request.
  await type(page, 'Statement reference', `${reference}-2`);
  await type(page, 'Orders', `${settles} | maybe | 4.00 | GBP`);
  await page.getByRole('button', { name: 'Record the statement' }).click();
  await expect(page.getByTestId('statement-line-problems')).toHaveText(
    'Line 1: the verdict is accepted or rejected.',
  );

  // The Auditor reads the list and is offered no form.
  await useSession(page, auditorSession);
  await page.goto(`${BASE}/ordering-statements?provider=direct`);
  await expect(page.getByRole('cell', { name: reference })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Record a statement' })).toHaveCount(0);
  await expect(page.getByText(/Recording a statement needs/u)).toBeVisible();
});
