/**
 * Monetization ▸ API Plans & Metering ▸ SDK licences (TASK-107j · `MON-4`;
 * ADR-172, ADR-173).
 *
 * 1. **A licence's whole life in the console, proved where it lands.** A
 *    Super Admin opens it from API Plans & Metering and issues one — a form
 *    with no engine ticked is refused on its box first, nothing stored —; its
 *    licensee partner is pending, so Activate is not drawn and the page says
 *    why; once the partner is active the licence is activated. Its terms are
 *    replaced; suspending without a reason is refused before any request, with
 *    one it is stored; it is reinstated, then ended with a reason, leaving no
 *    control. Each step is asserted in the stored row.
 * 2. **The Read-only Auditor** reads every page and is offered no control.
 * 3. **Keys, usage and bills.** On an active licence with a planted key, last
 *    month's metered calls and that month's invoice failed on a declined card:
 *    the page says the licence is past due and its keys answer 402, draws the
 *    month's calls per day and engine and the closed rollup, lists the failed
 *    bill with its reason, the bill's page says what priced it, the bills list
 *    filters to it — and Revoke stores the key revoked.
 * 4. **axe** on every page of the console.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise.
 * The `sdk_licensing` flag is switched on for the run and put back as found.
 * Businesses, partners, licences and the planted key, usage and invoice rows
 * are kept like `admin_audit` rows (an ended licence never changes, and a
 * bill references its licence) under the run's `p107jsdk` prefix.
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
  enableFlag,
  flagState,
  plantLicenseeBusiness,
  plantSdkLicenceActivity,
  relaxInternalMfa,
  restoreFlagState,
  restoreInternalMfa,
  sdkKeyRow,
  sdkLicenceRowByName,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p107jsdk';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const PLANS = '/monetization/api-plans-metering';
const BASE = `${PLANS}/sdk-licences`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let flagBefore: string | undefined;
/** An active licence of an active licensee, made through the API, with planted activity. */
let fixture:
  | {
      licenceId: string;
      licenceName: string;
      keyId: string;
      keyName: string;
      invoiceId: string;
      month: string;
    }
  | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  flagBefore = await flagState('sdk_licensing');
  await enableFlag('sdk_licensing');
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);

  const partnerId = await licensee(admin, `${RUN}-fixture`, true);
  const licenceName = `Fixture licence ${RUN}`;
  const licence = await call(admin, '/admin/sdk/licences', {
    partnerId,
    name: licenceName,
    engines: ['rps', 'reviews'],
    rateLimitPerMinute: 600,
    startsOn: '2026-01-01',
    endsOn: null,
  });
  await call(admin, `/admin/sdk/licences/${licence.id}/status`, {
    action: 'activate',
    reason: null,
  });
  const keyName = `${RUN} production`;
  const planted = await plantSdkLicenceActivity({ licenceId: licence.id, keyName });
  fixture = { licenceId: licence.id, licenceName, keyName, ...planted };
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await cleanUpAccounts(PREFIX);
  if (flagBefore !== undefined) await restoreFlagState('sdk_licensing', flagBefore);
  await restoreInternalMfa();
});

async function call(account: StaffAccount, path: string, body: unknown): Promise<{ id: string }> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await accessTokenFor(account)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as { id: string };
}

/** An `integration` partner that is a business, through the real admin routes. */
async function licensee(account: StaffAccount, slug: string, active: boolean): Promise<string> {
  const businessId = await plantLicenseeBusiness(slug);
  const { id } = await call(account, '/admin/partners', {
    kind: 'integration',
    name: `${slug} Labs`,
    country: 'GB',
    businessId,
    userId: null,
    website: null,
    notes: null,
  });
  if (active) {
    await call(account, `/admin/partners/${id}/status`, { action: 'activate', reason: null });
  }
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

test('a licence issued, activated, re-termed, suspended and ended in the console', async ({
  page,
}) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  test.setTimeout(240_000);
  const suffix = Math.random().toString(36).slice(2, 6);
  const name = `${RUN} Engines ${suffix}`;
  const partnerId = await licensee(admin!, `${RUN}-${suffix}`, false);
  await useSession(page, adminSession);

  await page.goto(PLANS);
  await page.getByRole('link', { name: 'Open SDK licences' }).click();
  await expect(page.getByRole('heading', { name: 'SDK licences', level: 1 })).toBeVisible();

  // No engine ticked: refused on its box, nothing stored.
  const issue = page.getByRole('form', { name: 'Issue a licence' });
  await issue.getByLabel('Licensee partner').selectOption(partnerId);
  await type(page, 'Licence name', name);
  await type(page, 'Calls a minute', '600');
  await type(page, 'First day (UTC)', '2026-01-01');
  await issue.getByRole('button', { name: 'Issue licence' }).click();
  await expect(issue.getByText('Tick at least one engine.')).toBeVisible();
  expect(await sdkLicenceRowByName(name)).toBeUndefined();
  await expect(page.getByLabel('Licence name', { exact: true })).toHaveValue(name);

  await issue.getByRole('checkbox', { name: 'Review engine' }).check();
  await issue.getByRole('checkbox', { name: 'RPS game engine' }).check();
  await issue.getByRole('button', { name: 'Issue licence' }).click();
  await expect(outcome(page, 'Issued as a draft.')).toBeVisible();
  const stored = await sdkLicenceRowByName(name);
  expect(stored).toMatchObject({
    state: 'draft',
    engines: ['rps', 'reviews'],
    rateLimitPerMinute: 600,
    startsOn: '2026-01-01',
    endsOn: null,
  });
  const licenceId = stored!.id;
  await expect(page).toHaveURL(new RegExp(`${BASE}/licences/${licenceId}`, 'u'));

  // The licensee is pending: Activate is not drawn, and the page says why.
  const standing = page.getByRole('form', { name: 'Licence standing' });
  await expect(page.getByTestId('sdk-moves-wait')).toHaveText(
    'The licensee partner is pending, so the licence cannot activate until the partner is active.',
  );
  await expect(standing.getByRole('button', { name: 'Activate' })).toHaveCount(0);
  await expect(standing.getByRole('button', { name: 'End', exact: true })).toBeVisible();

  await call(admin!, `/admin/partners/${partnerId}/status`, { action: 'activate', reason: null });
  await page.reload();
  await expect(page.getByTestId('sdk-moves-wait')).toHaveCount(0);
  await standing.getByRole('button', { name: 'Activate' }).click();
  await expect(outcome(page, /^Active\. Its keys are served/u)).toBeVisible();
  expect((await sdkLicenceRowByName(name))?.state).toBe('active');
  await expect(page.getByTestId('sdk-serving')).toHaveText(
    'Served, while the licensee partner is active and the switch is on.',
  );

  // The terms, replaced whole.
  const terms = page.getByRole('form', { name: `Terms of ${name}` });
  await type(page, 'Calls a minute', '1200');
  await type(page, 'Last day (UTC)', '2027-12-31');
  await terms.getByRole('checkbox', { name: 'Matching engine' }).check();
  await terms.getByRole('button', { name: 'Save terms' }).click();
  await expect(outcome(page, 'The terms were saved.')).toBeVisible();
  expect(await sdkLicenceRowByName(name)).toMatchObject({
    engines: ['rps', 'matching', 'reviews'],
    rateLimitPerMinute: 1200,
    endsOn: '2027-12-31',
  });

  // Suspending needs a reason: refused before any request, stored with one.
  await standing.getByRole('button', { name: 'Suspend' }).click();
  await expect(standing.getByText('To suspend a licence, give a reason.')).toBeVisible();
  expect((await sdkLicenceRowByName(name))?.state).toBe('active');
  await type(page, 'Reason', 'Calls from an unexpected range');
  await standing.getByRole('button', { name: 'Suspend' }).click();
  await expect(outcome(page, 'Suspended. Every call with its keys is refused.')).toBeVisible();
  expect(await sdkLicenceRowByName(name)).toMatchObject({
    state: 'suspended',
    stateReason: 'Calls from an unexpected range',
  });
  await expect(page.getByTestId('sdk-serving')).toHaveText('Refused: the licence is suspended.');

  await standing.getByRole('button', { name: 'Reinstate' }).click();
  await expect(outcome(page, 'Reinstated. Its keys are served again.')).toBeVisible();
  expect(await sdkLicenceRowByName(name)).toMatchObject({ state: 'active', stateReason: null });

  // Ending leaves a record and no control.
  await type(page, 'Reason', 'Contract over');
  await standing.getByRole('button', { name: 'End', exact: true }).click();
  await expect(
    outcome(page, 'Ended. Nothing about this licence can change any more.'),
  ).toBeVisible();
  expect(await sdkLicenceRowByName(name)).toMatchObject({
    state: 'ended',
    stateReason: 'Contract over',
  });
  await expect(page.getByRole('form', { name: 'Licence standing' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: `Terms of ${name}` })).toHaveCount(0);
  await expect(page.getByText('An ended licence is a record').first()).toBeVisible();
});

test('the Read-only Auditor reads every page and is offered no control', async ({ page }) => {
  test.skip(fixture === undefined, STACK_REQUIRED);
  const { licenceId, keyName, invoiceId } = fixture!;
  await useSession(page, auditorSession);

  await page.goto(BASE);
  await expect(page.getByRole('heading', { name: 'SDK licences', level: 1 })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Issue a licence' })).toHaveCount(0);
  await expect(
    page.getByText('Issuing or changing a licence needs permission.api.manage'),
  ).toBeVisible();

  await page.goto(`${BASE}/licences/${licenceId}`);
  await expect(page.getByTestId('sdk-licence-state')).toHaveText('active');
  await expect(page.getByTestId(`sdk-key-status-${keyName}`)).toHaveText('active');
  await expect(page.getByRole('form', { name: 'Licence standing' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: /^Terms of / })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Revoke|Suspend|End|Save/u })).toHaveCount(0);

  await page.goto(`${BASE}/invoices/${invoiceId}`);
  await expect(page.getByTestId('sdk-bill-status')).toHaveText('failed');
  await expect(page.getByRole('button', { name: /Pay|Retry|Refund/u })).toHaveCount(0);
});

test('keys, usage and a failed bill, and a key revoked', async ({ page }) => {
  test.skip(fixture === undefined, STACK_REQUIRED);
  test.setTimeout(120_000);
  const { licenceId, licenceName, keyId, keyName, invoiceId, month } = fixture!;
  await useSession(page, adminSession);

  await page.goto(`${BASE}/licences/${licenceId}?month=${month}`);
  await expect(page.getByRole('heading', { name: licenceName, level: 1 })).toBeVisible();
  await expect(page.getByTestId('sdk-licence-billing')).toHaveText('past_due');
  await expect(page.getByTestId('sdk-serving')).toHaveText(
    'Refused with 402: a bill failed and is unpaid.',
  );
  await expect(page.getByTestId('sdk-billing-text')).toContainText('its keys answer 402');

  // The month: each day with a cell per engine, and the closed rollup.
  const days = page.getByRole('table', { name: `Calls per day, ${month}` });
  await expect(days.getByRole('row').filter({ hasText: `${month}-03` })).toContainText('1,200');
  await expect(days.getByRole('row').filter({ hasText: `${month}-03` })).toContainText('7');
  await expect(days.getByRole('row').filter({ hasText: `${month}-04` })).toContainText('34');
  const months = page.getByRole('table', { name: `Each engine’s month, ${month}` });
  await expect(months.getByRole('row').filter({ hasText: 'RPS game engine' })).toContainText(
    '1,234',
  );
  await expect(months.getByRole('row').filter({ hasText: 'RPS game engine' })).toContainText(
    'closed',
  );

  // The failed bill, worded, and its own page.
  const bill = page
    .getByRole('row')
    .filter({ has: page.getByTestId(`sdk-invoice-status-${invoiceId}`) });
  await expect(bill).toContainText('£49.50');
  await expect(bill).toContainText('1,241 calls');
  await expect(bill).toContainText('card_declined');
  await bill.getByRole('link', { name: 'Open' }).click();
  await expect(
    page.getByRole('heading', { name: `Licence invoice · ${month}`, level: 1 }),
  ).toBeVisible();
  await expect(page.getByTestId('sdk-bill-amount')).toHaveText('£49.50');
  await expect(page.getByText('1,241 metered calls (sdk_licence)')).toBeVisible();

  // The bills list, filtered to the licence's failed bills.
  await page.goto(`${BASE}/invoices?status=failed&licenceId=${licenceId}`);
  await expect(page.getByTestId(`sdk-invoice-status-${invoiceId}`)).toHaveText('failed');
  await expect(
    page.getByRole('table', { name: 'SDK bills, newest first' }).getByRole('row'),
  ).toHaveCount(2);

  // Revoke stores the key revoked and draws no second Revoke.
  await page.goto(`${BASE}/licences/${licenceId}`);
  await page
    .getByRole('form', { name: `Revoke ${keyName}` })
    .getByRole('button', { name: 'Revoke' })
    .click();
  await expect(outcome(page, 'The key was revoked.')).toBeVisible();
  expect(await sdkKeyRow(keyId)).toEqual({ status: 'revoked', revoked: true });
  await expect(page.getByTestId(`sdk-key-status-${keyName}`)).toHaveText('revoked');
  await expect(page.getByRole('form', { name: `Revoke ${keyName}` })).toHaveCount(0);
});

/*
 * One test per screen, and WebKit runs axe in the page itself (`setLegacyMode`):
 * TASK-163, as `a11y.spec.ts` since TASK-132, which says why. Each screen has
 * the default budget; the walk of all five had 120 s.
 */
test.describe('every page passes axe', () => {
  const screens: readonly (readonly [string, (f: NonNullable<typeof fixture>) => string])[] = [
    [PLANS, () => PLANS],
    [BASE, () => BASE],
    [`${BASE}/licences/:id`, (f) => `${BASE}/licences/${f.licenceId}`],
    [`${BASE}/invoices`, () => `${BASE}/invoices`],
    [`${BASE}/invoices/:id`, (f) => `${BASE}/invoices/${f.invoiceId}`],
  ];
  for (const [screen, pathOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(fixture === undefined, STACK_REQUIRED);
      const path = pathOf(fixture!);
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
