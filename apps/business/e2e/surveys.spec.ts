/**
 * P85f's dashboard half: **View dashboard**, and nothing else (`REV-3`,
 * feature map §16 row 8).
 *
 * The screen has no control on it, which makes the interesting assertions the
 * negative ones. §16 row 8's Business column says "View dashboard" and names
 * no verb, so the criterion is not "a venue can edit the template" — it is
 * that the venue **cannot**, that the figures it reads are the ones the API
 * computed, and that the two states where there is no number are said in
 * words rather than rendered as a zero.
 *
 * ## The three claims
 *
 * 1. **Blank, never zero.** Nobody rated the drinks, so the drinks average is
 *    "Not measured" and not `0.0`. A venue shown a zero for a bar nobody
 *    commented on is being told something untrue, and that is the single most
 *    misleading thing a dashboard like this can do.
 * 2. **An absent summary is a notice.** `survey.summary_prompt_key` names a
 *    prompt nobody has written — the shipped state — so `summary` is `null`
 *    and the panel says *why* rather than rendering an empty box.
 * 3. **No editor, anywhere.** The rules panel explains what guests are asked
 *    and offers no way to change it, because the questions are a config row
 *    and a Super Admin owns them.
 *
 * The flag is the capability (§29's matrix sells no tier of a survey), so the
 * spec turns `guest_survey` on for the run and **puts it back**: a flag left
 * on would silently change what the next suite sees.
 */

import { expect, test } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  allowReservations,
  apiIsUp,
  claimAndApprove,
  cleanUp,
  cleanUpGuestSurveys,
  databaseIsLocal,
  plantGuestSurvey,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p85fsur';

interface Fixtures {
  readonly owner: Account;
  readonly businessId: string;
  readonly previousFlag: string;
  readonly previousReservations: string;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }

  await cleanUp(PREFIX);

  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const owner = await seedAccount(`${PREFIX}own`);
  const operator = await seedStaff(`${PREFIX}ops`, 'super_admin');
  const category = await seedCategory(`${PREFIX}-restaurants-${unique}`);
  const listing = await seedUnclaimedBusiness({
    name: `${PREFIX} The Long Table ${unique}`,
    slug: `${PREFIX}-long-table-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId: listing.id });

  /*
   * Two switches, and they answer two different questions.
   *
   * **The survey itself** is the `guest_survey` flag and nothing else: §29's
   * matrix sells no tier of one, so there is no feature key and no plan cell.
   *
   * **Reading it** is `permission.reservation.manage`, and that permission
   * `gates: ['reservations', 'kiosk', 'receptionist']` — so `RolesGuard`
   * refuses an owner whose plan does not carry the Reservations cell, before
   * the survey service is reached at all. `allowReservations` is what grants
   * it, and it also promotes the account to `user_type = 'business'` (q543),
   * without which every business-audience capability denies at `plan`.
   *
   * That is the honest shape rather than an accident of the fixtures: a venue
   * reading what its guests said about a visit is a venue that takes bookings.
   * The first run of this spec left it out and every panel on the screen read
   * "You do not hold the permission this section reads with" — which was
   * true, and was the API refusing exactly as it should.
   */
  const previousReservations = await allowReservations(owner.userId);
  const previousFlag = await setFlagState('guest_survey', 'enabled');

  // One answered visit and one that nobody answered. The second is the half a
  // list that quietly dropped it would hide: "we texted two and one replied".
  await plantGuestSurvey({
    businessId: listing.id,
    guestName: `${PREFIX} Ada Lovelace`,
    partySize: 4,
    answered: true,
    // Deliberately partial: nothing about the drinks or the staff.
    ratings: { food: 5, service: 4 },
    nps: 9,
    comment: `${PREFIX} the risotto was the best thing on the table`,
  });
  await plantGuestSurvey({ businessId: listing.id, guestName: `${PREFIX} Alan Turing` });

  fixtures = { owner, businessId: listing.id, previousFlag, previousReservations };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await cleanUpGuestSurveys(fixtures.businessId);
  // Both flags back where they were: one left on would silently change what
  // the next suite sees.
  await setFlagState('guest_survey', fixtures.previousFlag === 'enabled' ? 'enabled' : 'disabled');
  await setFlagState(
    'restaurant',
    fixtures.previousReservations === 'enabled' ? 'enabled' : 'disabled',
  );
  await cleanUp(PREFIX);
});

test('the dashboard reads the answers, and says nothing it does not know', async ({ page }) => {
  test.skip(skipReason !== undefined, skipReason ?? '');
  const { owner, businessId } = fixtures!;

  await signIn(page, owner);
  await page.goto(`/b/${businessId}/reservations/surveys`);

  await expect(page.getByRole('heading', { level: 1 })).toContainText(/surveys/iu);

  // The tab strip reached it, which is what makes it a section rather than a
  // route somebody has to know about.
  await expect(page.getByTestId('reservation-tab-surveys')).toBeVisible();

  /*
   * Claim 1. The food was rated and the drinks were not, so one is a number
   * and the other is a sentence. Asserting both is what stops this passing
   * because the panel renders nothing at all.
   */
  await expect(page.getByTestId('survey-aspect-food')).toHaveText('5.0');
  await expect(page.getByTestId('survey-aspect-drinks')).toHaveText(/not measured/iu);
  await expect(page.getByTestId('survey-aspect-drinks')).not.toHaveText(/0/u);

  /*
   * The NPS panel shows the **score**, not the answer: one promoter and no
   * detractors is 100, which is the standard definition `npsBucketOf` and
   * `summariseSurveys` implement. Asserting the raw 9 here (the first draft)
   * would have been asserting that the dashboard does not compute an NPS.
   * The answer itself is on its row, below.
   */
  await expect(page.getByTestId('survey-nps')).toHaveText('100');

  // Both visits are listed — the answered one and the one nobody answered.
  const rows = page.getByTestId('survey-response');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Ada Lovelace' })).toContainText('risotto');
  // The answer, beside the booking it came from (q626).
  await expect(rows.filter({ hasText: 'Ada Lovelace' })).toContainText('NPS');
  await expect(rows.filter({ hasText: 'Alan Turing' })).toContainText(/not answered/iu);
});

test('an absent written summary is a notice, not an empty panel', async ({ page }) => {
  test.skip(skipReason !== undefined, skipReason ?? '');
  const { owner, businessId } = fixtures!;

  await signIn(page, owner);
  await page.goto(`/b/${businessId}/reservations/surveys`);

  /*
   * Claim 2. `survey.summary_prompt_key` names a prompt nobody has written,
   * which is the shipped state, so the paragraph is `null`. "No summary yet"
   * would be misleading — it invites a venue to wait for something that is
   * never coming — so the copy says nothing is being produced.
   */
  await expect(page.getByText(/no written summary is being produced/iu)).toBeVisible();
});

test('the questions are explained and cannot be changed here', async ({ page }) => {
  test.skip(skipReason !== undefined, skipReason ?? '');
  const { owner, businessId } = fixtures!;

  await signIn(page, owner);
  await page.goto(`/b/${businessId}/reservations/surveys`);

  await expect(page.getByText(/ratings for:/iu)).toBeVisible();
  await expect(page.getByText(/cannot be changed here/iu)).toBeVisible();

  /*
   * Claim 3, as a sweep rather than as a sentence: the screen draws no verb at
   * all. A template editor is the thing this task most plausibly would have
   * invented, and §16 row 8 names none — so the assertion is that there is
   * nothing to press.
   *
   * Scoped to `<main>`, which is the page. The dashboard shell around it has a
   * Sign out button and the form it sits in, and sweeping the whole document
   * would have been asserting something about the chrome rather than about
   * this screen — and would have spent the full timeout doing it.
   */
  const screen = page.locator('main');
  await expect(screen.getByRole('button')).toHaveCount(0);
  await expect(screen.locator('form')).toHaveCount(0);
});
