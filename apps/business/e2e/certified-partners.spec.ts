/**
 * TASK-106g's acceptance, end to end: the Certified Partner section as a
 * service business's owner and Billing Only member use it, and as a
 * Marketing member is refused it (`permission.billing.manage`, PRD §12 q1100).
 *
 * ## What is real and what is planted
 *
 * **Real, through the dashboard and P106a/b's routes:** applying, withdrawing,
 * reporting and revising a job's value (the commission resolved from the
 * `referral_commission` row and the entries the engine appends), disputing,
 * and becoming the billing member — each asserted **in the stored row**.
 *
 * **Planted, and why:** the open program (the Super Admin builder is
 * TASK-106f's spec), its fee row, the certification's move to `certified` (an
 * administrator's audit and decision, ditto), a referred job (opened by the
 * won-lead listener on `api-worker`), and a failed statement (the hourly
 * billing run). Paying is **not** pressed: this machine has no Stripe key, so
 * the button is drawn disabled with its sentence — `certified-actions.test.ts`
 * pins what the press sends.
 *
 * The audits, commission entries and statement rows are append-only and stay,
 * like `admin_audit`; the program, its fee row and the listing are this run's
 * own (a fresh category each run), and the fee row is deleted.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  allowQuotes,
  apiAs,
  apiIsUp,
  certifyBusiness,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  liveCertification,
  partnerBillingUser,
  plantAwaitingJob,
  plantFailedStatement,
  plantOpenProgram,
  plantReferralCommission,
  referralJobState,
  removeFeeRows,
  restoreQuotes,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setFlagState,
  STACK_REQUIRED,
  type Account,
  type QuotesRestore,
} from './support/fixtures';

const PREFIX = 'p106g';

interface Fixtures {
  readonly owner: Account;
  readonly billing: Account;
  readonly marketing: Account;
  readonly businessId: string;
  readonly programId: string;
  readonly restore: QuotesRestore;
  readonly flag: string;
}

let fixtures: Fixtures | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, billing, marketing, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}bill`),
    seedAccount(`${PREFIX}mkt`),
    seedCategory(`${PREFIX}-plumbing-${unique}`),
  ]);
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Plumbers ${unique}`,
    slug: `${PREFIX}-plumbers-${unique}`,
    categoryId: category.id,
  });
  for (const [account, role] of [
    [owner, 'business.owner'],
    [billing, 'business.billing_only'],
    [marketing, 'business.marketing'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId: business.id, role });
  }

  // `raq` on the owner's plan and the `business` audience (q543), before sign-in.
  const restore = await allowQuotes({ businessId: business.id, ownerUserId: owner.userId });
  const flag = await setFlagState('certified_partners', 'enabled');
  const programId = await plantOpenProgram({
    categoryId: category.id,
    name: `${PREFIX} Plumbing ${unique}`,
  });
  await plantReferralCommission(programId, `${PREFIX}-${unique}`);

  for (const account of [owner, billing, marketing]) {
    // One sign-in per account: the auth bucket is twenty a minute (P83d).
    // oxlint-disable-next-line no-await-in-loop -- sequential, for the throttle.
    cookies.set(account.email, await sessionCookies(browser, account));
  }

  fixtures = {
    owner,
    billing,
    marketing,
    businessId: business.id,
    programId,
    restore,
    flag,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await setFlagState('certified_partners', fixtures.flag === 'enabled' ? 'enabled' : 'disabled');
  await restoreQuotes(fixtures.restore, fixtures.owner.userId);
  await removeFeeRows(PREFIX);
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

test('the owner applies to an open program, and can withdraw', async ({ page }) => {
  test.setTimeout(120_000);
  const { owner, businessId, programId } = need();
  await as(page, owner);

  await page.goto(`/b/${businessId}/certified`);
  const card = visible(page, `program-${programId}`);
  await expect(card).toContainText('Holds a trade licence');
  await axe(page);
  await card.getByTestId(`apply-${programId}`).click();
  await page.waitForURL('**/certified?done=applied', { timeout: 60_000 });
  await expect(visible(page, 'certified-done')).toHaveAttribute('data-outcome', 'applied');

  const applied = await liveCertification(businessId, programId);
  expect(applied?.state).toBe('applied');
  const certificationId = applied?.id ?? '';
  await expect(visible(page, `certification-state-${certificationId}`)).toHaveAttribute(
    'data-state',
    'applied',
  );
  // A place is held, so the program is no longer offered — the service would say `conflict`.
  await expect(visible(page, `program-${programId}`)).toHaveCount(0);

  // Withdrawing asks to be ticked first, then ends the application for good.
  await visible(page, `withdraw-confirm-${certificationId}`).check();
  await visible(page, `withdraw-${certificationId}`).click();
  await page.waitForURL('**/certified?done=withdrawn', { timeout: 60_000 });
  expect(await liveCertification(businessId, programId)).toBeUndefined();
  await expect(visible(page, `certification-state-${certificationId}`)).toHaveAttribute(
    'data-state',
    'withdrawn',
  );
  // Applying again is a new application, so the program is offered again.
  await expect(visible(page, `program-${programId}`)).toBeVisible();
});

test('a certified member reports, revises and disputes a referred job', async ({ page }) => {
  test.setTimeout(150_000);
  const { owner, businessId, programId } = need();
  const certificationId = await certifyBusiness(businessId, programId);
  const jobId = await plantAwaitingJob({ programId, certificationId, businessId });
  await as(page, owner);

  await page.goto(`/b/${businessId}/certified/jobs`);
  await expect(visible(page, `job-state-${jobId}`)).toHaveAttribute('data-state', 'awaiting_value');
  await axe(page);
  await visible(page, `job-link-${jobId}`).click();
  await page.waitForURL(`**/certified/jobs/${jobId}`);
  await expect(visible(page, 'dispute-form')).toHaveCount(0);

  // An unreadable value is refused on its box, and nothing is stored.
  const form = visible(page, 'value-form');
  await form.getByTestId('value-amount').fill('a lot');
  await form.getByTestId('value-currency').fill('GBP');
  await expect(form.getByTestId('value-currency')).toHaveValue('GBP');
  await form.getByTestId('value-submit').click();
  await expect(visible(page, 'value-refusal')).toHaveAttribute('data-code', 'validation_failed');
  await expect(
    form.getByText('Enter what the job was worth as a number, like 1250.50.'),
  ).toBeVisible();
  expect((await referralJobState(jobId)).state).toBe('awaiting_value');

  // £1,200.00 at the program's 10 %: one £120.00 charge.
  await form.getByTestId('value-amount').fill('1,200.00');
  await expect(form.getByTestId('value-amount')).toHaveValue('1,200.00');
  await form.getByTestId('value-submit').click();
  await page.waitForURL(`**/certified/jobs/${jobId}?done=reported`, { timeout: 60_000 });
  expect(await referralJobState(jobId)).toEqual({
    state: 'reported',
    valueMinor: 120_000,
    currency: 'GBP',
    entries: [{ kind: 'charge', amountMinor: 12_000 }],
  });
  await expect(visible(page, 'job-commission')).toHaveText('£120.00');

  // A revision keeps the currency (read-only now) and claws the difference back.
  const revise = visible(page, 'value-form');
  await expect(revise.getByTestId('value-currency')).toHaveJSProperty('readOnly', true);
  await revise.getByTestId('value-amount').fill('1000');
  await expect(revise.getByTestId('value-amount')).toHaveValue('1000');
  await revise.getByTestId('value-submit').click();
  await expect(visible(page, 'job-commission')).toHaveText('£100.00', { timeout: 60_000 });
  expect((await referralJobState(jobId)).entries).toEqual([
    { kind: 'charge', amountMinor: 12_000 },
    { kind: 'clawback', amountMinor: 2_000 },
  ]);

  // A dispute needs a reason; with one, the value freezes until an administrator answers.
  const dispute = visible(page, 'dispute-form');
  await dispute.getByTestId('dispute-submit').click();
  await expect(dispute.getByText('Say why the commission is wrong.')).toBeVisible();
  await expect(visible(page, 'dispute-refusal')).toHaveAttribute('data-code', 'validation_failed');
  expect((await referralJobState(jobId)).state).toBe('reported');
  await dispute.getByTestId('dispute-reason').fill('The customer cancelled half the job.');
  await expect(dispute.getByTestId('dispute-reason')).toHaveValue(
    'The customer cancelled half the job.',
  );
  await dispute.getByTestId('dispute-submit').click();
  await page.waitForURL(`**/certified/jobs/${jobId}?done=disputed`, { timeout: 60_000 });
  expect((await referralJobState(jobId)).state).toBe('disputed');
  await expect(visible(page, 'job-waiting')).toBeVisible();
  await expect(visible(page, 'value-form')).toHaveCount(0);
  await expect(visible(page, 'dispute-form')).toHaveCount(0);
  await axe(page);
});

test('Billing Only takes over the statements and sees what is past due', async ({ page }) => {
  test.setTimeout(120_000);
  const { billing, businessId, programId } = need();
  const certificationId = await certifyBusiness(businessId, programId);
  const statementId = await plantFailedStatement({
    programId,
    certificationId,
    businessId,
    month: '2026-09',
  });
  await as(page, billing);

  // Billing links here, and the node is drawn for the one permission Billing Only holds.
  await page.goto(`/b/${businessId}/billing`);
  await visible(page, 'billing-certified-link').click();
  await page.waitForURL(`**/b/${businessId}/certified/statements`);

  await expect(visible(page, 'partner-payer-who')).toHaveText(/Nobody yet/u);
  await expect(visible(page, `statement-status-${statementId}`)).toHaveAttribute(
    'data-status',
    'failed',
  );
  await axe(page);
  await visible(page, 'partner-become-payer').click();
  await page.waitForURL('**/certified/statements?done=payer', { timeout: 60_000 });
  await expect(visible(page, 'partner-payer-who')).toHaveText('You');
  expect(await partnerBillingUser(businessId)).toBe(billing.userId);

  await visible(page, `statement-link-${statementId}`).click();
  await page.waitForURL(`**/certified/statements/${statementId}`);
  await expect(visible(page, 'statement-error')).toHaveText(
    'Nobody pays this business’s partner statements yet.',
  );
  await expect(visible(page, 'statement-amount')).toHaveText('£25.00');
  // No Stripe key on this machine: Pay is drawn, disabled, with its sentence.
  await expect(visible(page, `statement-pay-${statementId}`)).toBeDisabled();
  await axe(page);

  // The landing page says the badge and referrals are paused, and why.
  await page.goto(`/b/${businessId}/certified`);
  await expect(visible(page, 'certified-past-due')).toBeVisible();
  await expect(visible(page, `certification-past-due-${certificationId}`)).toBeVisible();
});

test('a Marketing member is offered none of it, and the API agrees', async ({ page }) => {
  const { marketing, businessId } = need();
  await as(page, marketing);
  await page.goto(`/b/${businessId}/certified`);
  await expect(page.getByRole('heading', { name: /permission\.billing\.manage/u })).toBeVisible();
  await expect(page.getByTestId('certified-tabs')).toHaveCount(0);

  const response = await apiAs(marketing, `/businesses/${businessId}/certifications`);
  expect(response.status).toBe(403);
});
