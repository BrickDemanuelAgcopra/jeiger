/**
 * P83d, the dashboard half: **answering a question about this listing**
 * (`QA-1`, feature map §20's "Answer" column).
 *
 * ## The screen is ungated, and that is what is being asserted
 *
 * Every Q&A route carries no `@Requires()` and no `@RequiresPermission()`:
 * answering a question about a business is something any account may do from
 * the listing's own page, and what marks the shop's answer as the shop's is
 * the **role label** derived when it is read (PRD §12 q560). So the subject
 * here is a Customer Service account — one of the narrowest business roles,
 * which holds neither `permission.business.edit` nor
 * `permission.marketing.manage` — answering and being labelled.
 *
 * A screen that had named a permission would have refused exactly this person
 * while the API accepted them, which is the failure P55 recorded and which
 * `nav.test.ts` can only half catch: it proves nothing names a role, not that
 * the key named is the key the routes ask.
 *
 * ## One sign-in, and the suite has no headroom for a second
 *
 * `POST /auth/login` is throttled at twenty a minute (`THROTTLE_BUCKETS.auth`)
 * and this suite already runs at that ceiling: adding this file's single
 * `sessionCookies` call pushed `reservations.spec.ts`'s guest sign-in over it,
 * and a throttled sign-in presents as `page.waitForURL` timing out on
 * `/login` — which reads as "the app is broken". Both specs pass alone and
 * pass together; only the whole serial run tips over. Recorded in PRD §12
 * rather than worked around, because the next spec to sign in will hit it too.
 *
 * ## The owner badge is the API's answer, not this app's
 *
 * `isOwner` is true for `business.owner` and for nobody else, and `roleLabel`
 * is the RBAC catalogue's label — never a job title somebody typed. Both are
 * resolved per read, so this asserts the label rather than the badge: the
 * subject is staff, not the owner.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  STACK_REQUIRED,
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  seedAccount,
  seedCategory,
  seedQuestion,
  seedUnclaimedBusiness,
  setFlagState,
  type Account,
} from './support/fixtures';

/**
 * Its own prefix, not `p83qa`.
 *
 * `apps/web`'s Q&A spec seeds a listing under that prefix against the **same**
 * database, down to the slug — two suites racing one unique key. Every fixture
 * here derives its rows from this string, so one prefix per spec is what keeps
 * two runs out of each other's way.
 */
const PREFIX = 'p83qabiz';

let staff: Account | undefined;
let session: readonly Cookie[] = [];
let businessId = '';
let question = '';
/**
 * Whatever `business_qa` was before this ran.
 *
 * Restored rather than set back to `disabled`: on an environment where a
 * rollout has been completed, "put it back to the shipped default" is a silent
 * un-rollout — the failure `setFlagState`'s own header records.
 */
let flagWas = 'disabled';

test.describe('Questions', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

    await cleanUp(PREFIX);
    flagWas = await setFlagState('business_qa', 'enabled');

    const category = await seedCategory(`${PREFIX}-izakaya`);
    const seededBusiness = await seedUnclaimedBusiness({
      name: `${PREFIX} Koya`,
      slug: `${PREFIX}-koya`,
      categoryId: category.id,
    });
    businessId = seededBusiness.id;

    staff = await seedAccount(PREFIX);
    await grantBusinessRole({
      userId: staff.userId,
      businessId,
      // The narrowest role that still works a counter, and one that holds
      // neither `permission.business.edit` nor `permission.marketing.manage`.
      role: 'business.customer_service',
    });

    question = (await seedQuestion(businessId, `Is there parking nearby ${PREFIX}?`)).body;
    session = await sessionCookies(browser, staff);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await setFlagState('business_qa', flagWas === 'enabled' ? 'enabled' : 'disabled');
    await cleanUp(PREFIX);
  });

  test.beforeEach(() => {
    test.skip(staff === undefined, STACK_REQUIRED);
  });

  test('Customer Service answers, labelled by their role, and may edit their own', async ({
    page,
  }) => {
    await useSession(page, session);
    await page.goto(`/b/${businessId}/qa`);

    // The node is offered at all — it names no permission, because its routes
    // ask none.
    await expect(page.getByRole('link', { name: 'Questions' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Questions' })).toBeVisible();

    // Unanswered first: the only thing on this page with a deadline on it.
    await expect(page.getByText(/1 question waiting for an answer/iu)).toBeVisible();
    await expect(page.getByText(question)).toBeVisible();

    await page.getByLabel('Your answer').fill(`Twelve spaces at the back ${PREFIX}.`);
    await page.getByRole('button', { name: 'Post answer' }).click();

    /*
     * The answer itself is the confirmation: it arrives under the question in
     * the same round trip, and the question moves to the answered group. There
     * is deliberately no "Saved." — the form that posted it is re-parented by
     * that very move, so any message on it would render to nobody (P52).
     */
    const answer = page.getByText(`Twelve spaces at the back ${PREFIX}.`);
    await expect(answer).toBeVisible();
    await expect(page.getByText(/1 answered question/iu)).toBeVisible();

    /*
     * The label, not the badge. `isOwner` is true for `business.owner` alone,
     * so a Customer Service answer is marked with its role and never as "from
     * the business" — the distinction §20 asks for, and the one a reader uses.
     *
     * Scoped to the list: the screen's own subtitle talks about roles, and a
     * page-wide text locator would match the explanation rather than the row.
     */
    const list = page.getByRole('list').filter({ hasText: question });
    await expect(list.getByText('Customer Service')).toBeVisible();
    await expect(list.getByText('From the business')).toHaveCount(0);

    /*
     * `canEdit` is author-only: "the business" is not an account, and an Owner
     * cannot rewrite what a staff member wrote under their own name. Asserted
     * here rather than in a second test, because a test that depended on this
     * one's write would be two tests sharing one row.
     */
    await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Withdraw' })).toBeVisible();
  });
});
