/**
 * Paying a cost share on the consumer site (P77 · TASK-077b · `CS-8`, `PAY-3`;
 * feature map §12 "Settlement: Pay"; ADR-085).
 *
 * - **The pay link** is read signed out — the link is the identity (P53) —
 *   and each state is a sentence: the share to pay, a forged or foreign token,
 *   a share already paid.
 * - **The account's own share** is on `/settlements` and `/settlements/:id`,
 *   the page a push or inbox notice opens, since neither carries the token.
 * - **Paying** is not driven here, for the reason `gifts.spec.ts` gives: it
 *   needs Stripe test keys this repository does not have. The card step shows
 *   either "Continue to pay" or, in a build with no publishable key, the
 *   sentence that payments are not available (PRD §12 q476). The charge,
 *   webhook and transfer are proved by
 *   `apps/api/test/integration/settlements.integration.test.ts`.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUp,
  databaseIsLocal,
  DATABASE_REQUIRED,
  plantSettlement,
  seedListing,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p77settle';
const CARD_STEP = /^(Continue to pay £30\.00|Card payments are not available on this site yet\.)$/u;

/** Signed-in and token pages are not in `a11y.spec.ts`'s walk; checked here with its tags. */
async function expectNoAxeViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

let listing: SeededListing | undefined;

test.beforeAll(async () => {
  test.skip(!(await apiIsUp()), API_REQUIRED);
  test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  await cleanUp(PREFIX);
  listing = await seedListing({ prefix: PREFIX, open: true });
});

test.afterAll(async () => {
  if (listing !== undefined) await cleanUp(PREFIX);
});

test('a pay link shows the share signed out, and refuses a forged token with a sentence', async ({
  page,
}) => {
  test.skip(listing === undefined, DATABASE_REQUIRED);
  if (listing === undefined) return;
  const planted = await plantSettlement({ venueBusinessId: listing.businessId, payerUserId: null });

  await page.goto(`/pay/${planted.chargeId}?t=${planted.token}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Pay your share' })).toBeVisible();
  const summary = page.getByTestId('pay-summary');
  await expect(summary).toContainText('60% — £30.00');
  await expect(summary).toContainText(listing.name);
  await expect(
    page.getByText(CARD_STEP).or(page.getByRole('button', { name: CARD_STEP })),
  ).toBeVisible();
  await expectNoAxeViolations(page);

  // The paid share's token opens the paid share, and never the other one.
  await page.goto(`/pay/${planted.chargeId}?t=${planted.paidToken}`);
  await expect(page.getByTestId('pay-not-found')).toContainText("This payment link isn't valid.");
  await page.goto(`/pay/${planted.chargeId}?t=${'A'.repeat(43)}`);
  await expect(page.getByTestId('pay-not-found')).toBeVisible();
  await page.goto(`/pay/${planted.chargeId}`);
  await expect(page.getByTestId('pay-not-found')).toBeVisible();

  await page.goto(`/pay/${planted.paidChargeId}?t=${planted.paidToken}`);
  await expect(page.getByTestId('pay-state')).toHaveText(
    'This share has already been paid. Thank you.',
  );
  await expect(page.getByTestId('pay-share-form')).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('the payer finds their share under Payments and opens it in the app', async ({ page }) => {
  test.skip(listing === undefined, DATABASE_REQUIRED);
  if (listing === undefined) return;

  const account = freshAccount();
  await registerThroughForm(page, account);
  const payerId = await userIdByDisplayName(account.displayName);
  const planted = await plantSettlement({
    venueBusinessId: listing.businessId,
    payerUserId: payerId,
  });

  await page.goto('/settlements');
  const shares = page.getByTestId('my-shares');
  await expect(shares).toContainText('60% · £30.00');
  await expect(shares).toContainText('To pay');
  // Somebody else's paid share on the same event is not this account's line.
  await expect(shares).not.toContainText('40%');
  await expectNoAxeViolations(page);

  await shares.getByRole('link', { name: 'Pay now' }).click();
  await expect(page).toHaveURL(new RegExp(`/settlements/${planted.chargeId}$`, 'u'));
  await expect(page.getByText('60% · £30.00').filter({ visible: true })).toBeVisible();
  await expect(
    page.getByText(CARD_STEP).or(page.getByRole('button', { name: CARD_STEP })),
  ).toBeVisible();
  await expectNoAxeViolations(page);

  // A share that is not this account's is the not-found page, as none is.
  // Asserted on the page, not the status: a streamed render has sent its 200
  // before `notFound()` runs (the arrangement groups.spec.ts records).
  await page.goto(`/settlements/${planted.paidChargeId}`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});
