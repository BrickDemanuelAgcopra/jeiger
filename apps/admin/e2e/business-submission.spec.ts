/**
 * P32's second acceptance criterion, end to end.
 *
 * > approve business submission → business live
 *
 * The chain: a real submission through `POST /businesses/submissions` (so the
 * duplicate engine runs at intake, which is what the detail screen is about) →
 * the §8 queue → the console's decision form → a Server Action checking CSRF
 * and `permission.business.verify` → `POST /admin/business-submissions/:id/
 * decision` → a **published** `businesses` row, a `business.owner` grant and an
 * `admin_audit` entry in one transaction → the **public** `GET /businesses/:id`
 * answering 200, read with no session at all.
 *
 * The duplicate-suggestions panel is asserted separately because it is new in
 * this task and because its value is the negative case: "we looked at these and
 * none matched" is what lets somebody approve with confidence, and an empty
 * table that might mean "nothing similar" or might mean "the query failed" is
 * the one shape a review screen must not have.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpBusinesses,
  cleanUpCategories,
  databaseIsLocal,
  publicBusiness,
  relaxInternalMfa,
  restoreInternalMfa,
  seedAddSubmission,
  seedCategory,
  seedConsumer,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p32biz';
const RUN = Date.now().toString(36);

/** The listing this run creates. The slug the API derives is the folded name. */
const NAME = `${PREFIX} Bakery ${RUN}`;

let admin: StaffAccount | undefined;
let submissionId: string | undefined;
let session: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  // Two registrations, two sign-ins and a first console render, each paying an
  // Argon2id hash. See `support/console.ts`.
  test.setTimeout(240_000);

  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });

  const submitter = await seedConsumer(PREFIX);
  const category = await seedCategory(`${PREFIX}-${RUN}`);
  submissionId = (await seedAddSubmission({ submitter, name: NAME, categoryId: category.id })).id;

  session = await sessionCookies(browser, admin);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await cleanUpBusinesses(PREFIX);
  await cleanUpCategories(PREFIX);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(admin === undefined, STACK_REQUIRED);
});

test('the submission queue shows what the duplicate engine found', async ({ page }) => {
  await useSession(page, session);
  await page.goto(`/businesses/duplicates-edits/${submissionId ?? ''}`);

  await expect(page.getByRole('heading', { name: 'add submission', level: 1 })).toBeVisible();

  // Verified, because an `add` cannot be approved otherwise — and the screen
  // says which of the two states it is in rather than disabling a button with
  // no explanation.
  await expect(page.getByText('address verified')).toBeVisible();

  /*
   * The suggestions panel — the route this task added.
   *
   * What is asserted is that it *answered*, not what it found: the seed
   * database's contents decide whether this run's bakery has near neighbours,
   * and a spec that demanded one outcome would be asserting the fixture rather
   * than the feature. So: the panel renders, it renders the engine's own
   * explanation of how a score is reached, and it renders no read failure —
   * which is what a missing or refused route would produce.
   */
  await expect(page.getByRole('heading', { name: 'Duplicate suggestions' })).toBeVisible();
  await expect(page.getByText('A matching phone scores 1 on its own')).toBeVisible();
  await expect(page.getByText(/You do not hold the permission|could not be reached/u)).toBeHidden();

  /*
   * And that it distinguishes "nothing matched" from "nothing answered". One of
   * the two is always true, and both are sentences rather than a blank table —
   * which is the shape a review screen must not have.
   */
  const table = page.getByRole('table', {
    name: /Listings this submission may duplicate/u,
  });
  const empty = page.getByText(/no name is close, no pin is near and no phone matches/u);
  await expect(table.or(empty).first()).toBeVisible();
});

test('approving the submission makes the business live on the public route', async ({ page }) => {
  await useSession(page, session);
  await page.goto(`/businesses/duplicates-edits/${submissionId ?? ''}`);

  const decide = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Approve' }) });

  await decide.getByRole('button', { name: 'Approve' }).click();

  // The console's own confirmation names the listing it created, which is the
  // thing the next assertion reads.
  await expect(decide.getByText(/is published and its submitter owns it/u)).toBeVisible({
    timeout: 30_000,
  });

  const message = await decide.getByText(/is published and its submitter owns it/u).innerText();
  const businessId = /Listing (\S+) is published/u.exec(message)?.[1];
  expect(businessId, 'the success message should name the listing').toBeDefined();

  // The criterion. Public route, no session, no `Authorization` header.
  await expect
    .poll(async () => (await publicBusiness(businessId ?? '')).status, {
      message: 'the public business route should answer for a just-approved listing',
      timeout: 15_000,
    })
    .toBe(200);

  expect((await publicBusiness(businessId ?? '')).name).toBe(NAME);
});

test('the approved listing is in the console, published and claimed', async ({ page }) => {
  await useSession(page, session);
  await page.goto(`/businesses/all-pending-claimed?q=${encodeURIComponent(PREFIX)}`);

  const row = page.getByRole('row').filter({ hasText: NAME });
  await expect(row).toBeVisible();
  await expect(row.getByText('published')).toBeVisible();

  /*
   * Claimed, because approving an `add` makes the submitter the owner in the
   * same transaction. An approved claim that wrote `claimed_at` and lost its
   * role grant would leave a listing claimed by somebody who cannot open it,
   * which is why the API does both or neither.
   */
  await expect(row.getByText('unclaimed')).toBeHidden();

  /*
   * And the row's link opens the listing rather than the catch-all.
   *
   * Worth asserting because the failure is silent: a detail route is not a §40
   * node, so `nav.test.ts` does not check it, and a page file in the wrong
   * directory leaves every link to it resolving to a 404 that looks like a
   * missing record. P32 shipped exactly that for an hour.
   */
  await row.getByRole('link', { name: NAME }).click();
  await expect(page.getByRole('heading', { name: NAME, level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Facts' })).toBeVisible();
});

test('the decision is in the audit log', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/audit-logs?entityType=business_submission');

  const entry = page
    .getByRole('row')
    .filter({ hasText: submissionId ?? '' })
    .first();
  await expect(entry).toBeVisible();
  await entry.getByRole('group').click();
  await expect(entry.getByText('approved')).toBeVisible();
});
