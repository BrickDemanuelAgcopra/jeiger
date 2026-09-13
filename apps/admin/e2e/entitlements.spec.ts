/**
 * P32's third acceptance criterion, end to end.
 *
 * > change entitlement → `can()` result changes
 *
 * The chain: the console's grid → a Server Action checking CSRF and
 * `permission.plan.edit` → `PUT /admin/plans/:id/entitlements` → the
 * `entitlements` rows replaced and `admin_audit` written in one transaction →
 * the resolved-matrix cache invalidated → `GET /me/can` answering differently
 * **for a different account**, read as that account through the same route
 * every client uses.
 *
 * ## The subscriber is not the operator, and that is load-bearing
 *
 * A Super Admin resolves `can()` differently from everybody else — roles are
 * step 5 of the pipeline — so asserting the change against the operator's own
 * account would prove something much weaker than the criterion claims. The
 * fixture seeds a consumer, subscribes them to a plan of this run's own, and
 * the spec reads `/me/can` as them.
 *
 * ## The wait is real, and the suite shortens it rather than skipping it
 *
 * `PlanService.setEntitlements` deliberately invalidates **nothing** — its own
 * comment says why: enumerating a popular plan's subscribers would be one Redis
 * delete per account inside an admin request. The bound is
 * `entitlement.cache_ttl_seconds`, capped at sixty by its own schema, and the
 * console says so on the screen.
 *
 * So this suite writes that config row down to a second for the run and puts it
 * back, exactly as it does with `security.mfa_required_for_internal_roles`. The
 * *mechanism* under test is unchanged — the cached matrix still has to lapse
 * before `can()` answers differently — and the alternative is three assertions
 * that each sit for a minute, which is a suite nobody runs.
 *
 * ## A revocation is asserted as well as a grant
 *
 * The matrix is a **replace**: an emptied cell is not a patch that leaves the
 * old value, it is a removal. That is the half of the API's design that is easy
 * to get wrong in a console, and it is the half a subscriber notices.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  canFor,
  cleanUpAccounts,
  cleanUpPlans,
  databaseIsLocal,
  relaxInternalMfa,
  removeConfig,
  restoreInternalMfa,
  seedConsumer,
  seedPlanWithSubscriber,
  isolateFeatureKey,
  restoreFeatureKey,
  seedStaff,
  STACK_REQUIRED,
  writeConfig,
  type StaffAccount,
} from './support/fixtures';

/** The row this suite shortens for the run. See the header. */
const CACHE_TTL_KEY = 'entitlement.cache_ttl_seconds';

const PREFIX = 'p32ent';
const SLUG = `${PREFIX}_${Date.now().toString(36)}`;

/**
 * A boolean capability gated by *nothing but the matrix*.
 *
 * That is the whole of the choice, and it is not obvious. `can()` runs six
 * steps and the matrix is the fourth, so a key gated earlier answers `false`
 * whatever the plan says: every `dating.*` key is behind Date Mode (step 3),
 * and `event.create.date`, `rps.challenge`, `gift.send`, `photo.insights` and
 * the rest of `FLAG_GATED_FEATURE_KEYS` are behind a flag (step 1) that ships
 * off. A spec using one of those would fail for a reason that has nothing to do
 * with what it claims to test — which is how a green suite comes to mean
 * nothing.
 *
 * `badges` is consumer-audience, `boolean`-kind, flag-free and mode-free. Its
 * cell is a bare `true`: `BooleanEntitlementSchema` is `z.boolean()`, not an
 * object.
 */
const KEY = 'badges';

let admin: StaffAccount | undefined;
let subscriber: StaffAccount | undefined;
let planId: string | undefined;
let isolated: readonly { planId: string; valueJson: unknown }[] = [];
let session: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);

  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await writeConfig(CACHE_TTL_KEY, 1);
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  subscriber = await seedConsumer(PREFIX);
  planId = (await seedPlanWithSubscriber({ slug: SLUG, userId: subscriber.userId })).planId;

  /*
   * `activePlanIds` resolves the subscriber's own plan PLUS the audience
   * default, so an empty matrix on the seeded plan is not enough to make the
   * first assertion below true: whatever `free` grants is also in play. On a
   * migrated database `free` grants nothing; on a staging environment P41a
   * seeded it grants everything, and these three specs failed at their first
   * line with a message about the wrong thing.
   *
   * So the precondition is established rather than assumed, and put back after.
   */
  isolated = await isolateFeatureKey(KEY, planId);

  session = await sessionCookies(browser, admin);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await restoreFeatureKey(KEY, isolated);
  await cleanUpPlans(PREFIX);
  await removeConfig(CACHE_TTL_KEY);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(admin === undefined, STACK_REQUIRED);
});

test('granting a capability in the grid changes what can() answers for a subscriber', async ({
  page,
}) => {
  await useSession(page, session);

  /*
   * The starting point, read as the subscriber. A plan with an empty matrix
   * grants nothing, so the pipeline denies at step 4 — `plan` — and reports the
   * upgrade path. Asserting the *reason* rather than just `allowed: false` is
   * what makes this about the matrix rather than about a flag or a mode.
   */
  const before = await canFor(subscriber as StaffAccount, KEY);
  expect(before?.allowed).toBe(false);
  expect(before?.reason, 'the denial must be at step 4, or this asserts the wrong step').toBe(
    'plan',
  );

  await page.goto(`/subscriptions/entitlements?planId=${planId ?? ''}`);
  await expect(page.getByRole('heading', { name: 'Entitlements', level: 1 })).toBeVisible();

  const cell = page.getByLabel(`Value for ${KEY}`);
  await expect(cell).toBeVisible();
  await cell.fill('true');

  await page.getByRole('button', { name: 'Save matrix' }).click();

  /*
   * The count, not just the shape of the sentence. "0 capabilities granted" is
   * also a successful save — of an empty matrix — and a spec that accepted it
   * would report a green run for a form that posted nothing.
   */
  await expect(page.getByText('1 capability granted', { exact: false })).toBeVisible({
    timeout: 30_000,
  });

  /*
   * The row landed. Read back through the console's own list, which is
   * `GET /admin/plans/:id` — so a save that reported a count and wrote nothing
   * is caught here rather than becoming a confusing `can()` failure below.
   */
  await page.reload();
  await expect(page.getByLabel(`Value for ${KEY}`)).toHaveValue('true');

  // The criterion. A different account, the authenticated route every client
  // uses, and the value the whole six-step pipeline resolves to.
  await expect
    .poll(async () => (await canFor(subscriber as StaffAccount, KEY))?.allowed, {
      message: 'can() should follow the matrix once the cached matrix is gone',
      /*
       * One second between reads, not Playwright's default ramp. `/me/can` is
       * throttled like every other route, and a burst of reads would turn a
       * 429 into what looks like a capability that never arrived.
       */
      intervals: [1_000],
      timeout: 30_000,
    })
    .toBe(true);
});

test('emptying the cell revokes it, because the matrix is a replace', async ({ page }) => {
  await useSession(page, session);
  await page.goto(`/subscriptions/entitlements?planId=${planId ?? ''}`);

  const cell = page.getByLabel(`Value for ${KEY}`);
  await cell.fill('true');
  await page.getByRole('button', { name: 'Save matrix' }).click();
  await expect(page.getByText(/capabilit(y|ies) granted/u)).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => (await canFor(subscriber as StaffAccount, KEY))?.allowed, {
      intervals: [1_000],
      timeout: 30_000,
    })
    .toBe(true);

  /*
   * The half that is easy to get wrong. `PUT …/entitlements` replaces rather
   * than patches, so a cell left empty is an absent grant — not "no change".
   * A console that skipped empty cells would make revoking impossible and
   * nobody would notice until somebody still had a capability they had lost.
   */
  await page.reload();
  await page.getByLabel(`Value for ${KEY}`).fill('');
  await page.getByRole('button', { name: 'Save matrix' }).click();
  await expect(page.getByText(/capabilit(y|ies) granted/u)).toBeVisible({ timeout: 30_000 });

  await expect
    .poll(async () => (await canFor(subscriber as StaffAccount, KEY))?.allowed, {
      intervals: [1_000],
      timeout: 30_000,
    })
    .toBe(false);
});

test('a value in the wrong shape is refused with the key named', async ({ page }) => {
  /*
   * `entitlementValueSchemaFor` decides the shape per key: a boolean takes a
   * bare `true`, a limit `{limit}`, a quota `{limit, period}`. Storing the
   * wrong one would be a grant the resolver silently ignores — worse than a
   * refusal, because the grid would show it as granted.
   */
  await useSession(page, session);
  await page.goto(`/subscriptions/entitlements?planId=${planId ?? ''}`);

  await page.getByLabel(`Value for ${KEY}`).fill('{"limit":5}');
  await page.getByRole('button', { name: 'Save matrix' }).click();

  await expect(page.getByRole('alert').filter({ hasText: KEY })).toBeVisible();
});

test('the matrix change is in the audit log', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/audit-logs?entityType=plan');

  const entry = page
    .getByRole('row')
    .filter({ hasText: planId ?? '' })
    .first();
  await expect(entry).toBeVisible();
});
