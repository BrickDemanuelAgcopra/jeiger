/**
 * P33's first acceptance criterion, end to end:
 *
 * > claim → add product → mark venue-capable → the product appears in the
 * > consumer masonry, and the listing in the venue search.
 *
 * ## Why the last step is an unauthenticated read
 *
 * "It saved" and "a visitor can see it" are different facts, and only the
 * second is what the criterion claims. `GET /feed/masonry` and
 * `GET /businesses/venues` are both `@Public()`, so the assertions are made
 * with **no session and no `Authorization` header** — the same request a
 * stranger's browser makes.
 *
 * ## What is done through the browser, and what is not
 *
 * The **product** and the **venue block** go through the dashboard's own forms,
 * because that is the thing this task built. The claim goes through the API
 * because it is P19's flow and the dashboard's onboarding screen already posts
 * the same payload — asserting it twice would test the queue rather than the
 * dashboard. The approval goes through `/admin/business-submissions/:id`, so
 * the `business.owner` grant and `owner_user_id` are written by the code that
 * is supposed to write them.
 *
 * ## Two fixtures that are not cheating
 *
 * `entitlements` ships **empty** — the fourteen plans are seeded and not one
 * cell of the matrix — so on a fresh database every `@Requires()` denies with
 * `reason: 'plan'`. The fixture grants `venue.book` on the audience's default
 * plan, which is what an administrator would do in the plan builder. And the
 * masonry's order is cached in Redis for the life of its seed window, so the
 * fixture drops it; without that the spec would fail on a fast machine and pass
 * on a slow one.
 *
 * What it deliberately does **not** do is write a category eligibility rule —
 * see `support/fixtures.ts` for why that would have made the venue write fail
 * rather than pass. The venue step therefore assumes
 * `category_feature_eligibility` is in its shipped state (empty), which is what
 * makes every category venue-eligible. A database carrying rules for
 * `venue.book` would refuse the step, correctly; note that
 * `CategoryEligibilityService` caches the rule set in Redis under
 * `taxonomy:category_eligibility`, so a rule deleted by hand is still in force
 * until that key is dropped.
 */

import { expect, test } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiPublic,
  apiIsUp,
  bustMasonryOrder,
  claimAndApprove,
  cleanUp,
  databaseIsLocal,
  grantEntitlementOnDefaultPlan,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  setFlagState,
  ONE_PIXEL_PNG,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p33claim';

interface Fixtures {
  readonly owner: Account;
  readonly businessId: string;
  readonly categoryId: string;
  readonly businessName: string;
}

let fixtures: Fixtures | undefined;
let previousFlagState = 'disabled';

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  const unique = Date.now().toString(36);
  const businessName = `${PREFIX} Bakery ${unique}`;

  const [owner, operator, category] = await Promise.all([
    seedAccount(PREFIX),
    // `permission.business.verify` is what opens the §8 queue's decision.
    seedStaff(PREFIX, 'business_verification'),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);

  const business = await seedUnclaimedBusiness({
    name: businessName,
    slug: `${PREFIX}-bakery-${unique}`,
    categoryId: category.id,
  });

  await grantEntitlementOnDefaultPlan({
    audience: 'consumer',
    featureKey: 'venue.book',
    value: true,
    userId: owner.userId,
  });

  /*
   * `feature_flags` rows are seeded **off** so a new capability ships dark, and
   * the masonry is behind `masonry_home_v2` — `GET /feed/masonry` answers
   * `403 { reason: 'flag' }` until somebody turns it on. That is the pipeline
   * working; the criterion needs the feed reachable, so the fixture does what
   * the Super Admin console's toggle does, and `afterAll` puts it back.
   */
  // The state this suite found, so `afterAll` restores THAT and not the shipped
  // default — running against an environment where the rollout is complete must
  // not silently un-roll it out.
  previousFlagState = await setFlagState('masonry_home_v2', 'enabled');

  await claimAndApprove({ claimant: owner, operator, businessId: business.id });

  fixtures = { owner, businessId: business.id, categoryId: category.id, businessName };
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  // Back to what it was, so a later run starts where this one did.
  await setFlagState('masonry_home_v2', previousFlagState === 'enabled' ? 'enabled' : 'disabled');
  await cleanUp(PREFIX);
});

test.beforeEach(() => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
});

test('claim → add product → mark venue-capable → both are publicly visible', async ({ page }) => {
  /*
   * Six navigations, an upload, three writes and two polls. The default sixty
   * seconds is enough in Chromium and not in WebKit, where the same steps take
   * two to three times as long — and the failure that produces is the *poll*
   * timing out, which reads as "the product never reached the feed" and is not.
   */
  test.setTimeout(240_000);

  const seeded = fixtures;
  if (seeded === undefined) return;

  await signIn(page, seeded.owner);

  /*
   * One listing, so the picker redirects straight into it — which is itself
   * worth asserting: it is what an approved claim is *for*, and a picker that
   * still showed an empty state would mean the grant never landed.
   */
  await expect(page).toHaveURL(new RegExp(`/b/${seeded.businessId}$`, 'u'));
  await expect(page.getByRole('heading', { name: seeded.businessName })).toBeVisible();

  /* ---------------------------------------------------------------- product */

  const productName = `${PREFIX} Sourdough ${Date.now().toString(36)}`;

  await page.goto(`/b/${seeded.businessId}/products/new`);
  await page.getByLabel(/^name$/iu).fill(productName);
  await page.getByLabel(/^price$/iu).fill('4.50');
  await page.getByLabel(/^currency$/iu).fill('GBP');
  await page.getByRole('button', { name: /add a product/iu }).click();

  // The create redirects to the product, because a product's media is owned by
  // `(product, id)` and there is no id to own an image until the row exists.
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
  const productId = page.url().split('/').at(-1) ?? '';
  expect(productId).toHaveLength(36);

  /*
   * The photo goes through the dashboard's **own** uploader — a real
   * `<input type="file">` driven with `setInputFiles`, posting to
   * `/api/media`, which forwards to the pipeline that reads the magic bytes,
   * caps the pixel count, strips EXIF and re-encodes.
   *
   * A product needs one: the masonry query is `array_length(images, 1) >= 1`,
   * so a product with no photo is a product the feed never shows. Since
   * TASK-272 the photo panel saves the list the moment the upload answers —
   * on prod a photo that waited for the content form's Save was lost to a
   * Publish pressed first — so no Save is pressed here, on purpose.
   */
  /*
   * A hard navigation before the upload. `createProductAction` redirects with
   * `redirect()`, which is a *client-side* transition — the previous screen's
   * tree can still be mounted while the new one renders, and a locator that
   * matched "the file input" then matched two. Reloading the URL is both what a
   * person does and what makes the locator unambiguous.
   */
  await page.goto(`/b/${seeded.businessId}/products/${productId}`);

  await page.locator('input[type="file"]').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: ONE_PIXEL_PNG,
  });
  // The panel draws the photo and says it was saved, without any Save press.
  await expect(
    page.getByTestId('product-photos').filter({ visible: true }).locator('li'),
  ).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByText(/^photos saved\.$/iu)).toBeVisible({ timeout: 30_000 });
  // And it is on the product, not only on screen: a reload draws it from the row.
  await page.reload();
  await expect(
    page.getByTestId('product-photos').filter({ visible: true }).locator('li'),
  ).toHaveCount(1, { timeout: 30_000 });

  // Publish. `product.review_required` defaults to false, so this lands
  // `active` — and the screen renders whatever the API settled on rather than
  // what was asked for.
  await page.getByRole('button', { name: /publish/iu }).click();
  /*
   * The badge shows the status the API **settled on**, not the one asked for —
   * a publish under `product.review_required` lands at `pending`. On a default
   * installation that key is false, so this is "Live"; asserting the badge
   * rather than the button is what would make a review posture visible instead
   * of silently passing.
   */
  await expect(page.getByText(/^live$/iu).first()).toBeVisible({ timeout: 30_000 });

  /*
   * A photo chosen on the create screen (TASK-276): held in the browser until
   * the product exists, uploaded against it, saved as its photo, and the
   * product opens with it — no second screen needed to add it.
   */
  await page.goto(`/b/${seeded.businessId}/products/new`);
  await page.getByLabel(/^name$/iu).fill(`${productName} with a photo`);
  await page.getByTestId('staged-photos').locator('input[type="file"]').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: ONE_PIXEL_PNG,
  });
  await expect(page.getByTestId('staged-photos').locator('li')).toHaveCount(1);
  await page.getByRole('button', { name: /add a product/iu }).click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
  await page.reload();
  await expect(
    page.getByTestId('product-photos').filter({ visible: true }).locator('li'),
  ).toHaveCount(1, { timeout: 30_000 });

  /* ------------------------------------------------------------------ venue */

  await page.goto(`/b/${seeded.businessId}/venue`);
  await page.getByRole('switch', { name: /available as a venue/iu }).click();
  await page.getByLabel(/how many people fit/iu).fill('40');
  await page.getByRole('button', { name: /^save$/iu }).click();
  await expect(page.getByText(/^saved\.$/iu)).toBeVisible({ timeout: 30_000 });

  /* ------------------------------------------- the two public reads that count */

  await expect
    .poll(
      async () => {
        /*
         * Busted on EVERY attempt, not once before the poll.
         *
         * PDD §7: a masonry page is "a slice of a cached sequence", and the
         * slice lives for `feed.order_cache_seconds` — 300 by default, five
         * times this poll's own timeout. A single bust before the loop only
         * works if the very next request is the one that rebuilds it; anything
         * that repopulates the key first — the other browser project, a health
         * probe, a person with the page open — wins the race, and the poll then
         * spends sixty seconds reading a five-minute-old ordering and fails with
         * the previous catalogue in the received array and no indication why.
         *
         * That was invisible while the catalogue was empty, because there was
         * nothing for a stale ordering to contain. P41a's staging fixture gives
         * the region twelve published products, and the failure became "the feed
         * returns exactly the twelve seeded cards" on whichever browser project
         * happened to run second.
         */
        await bustMasonryOrder();

        const response = await apiPublic('/feed/masonry?limit=50');
        // The status on a refusal, so a failure says *why* rather than showing
        // an empty array — `403 { reason: 'flag' }` looks identical otherwise.
        if (!response.ok) return [`HTTP ${String(response.status)}: ${await response.text()}`];
        const payload = (await response.json()) as { items?: { productId: string }[] };
        return (payload.items ?? []).map((card) => card.productId);
      },
      {
        message: 'the published product should reach the public masonry feed',
        timeout: 60_000,
      },
    )
    .toContain(productId);

  await expect
    .poll(
      async () => {
        const response = await apiPublic('/businesses/venues?limit=50');
        if (!response.ok) return [`HTTP ${String(response.status)}: ${await response.text()}`];
        const payload = (await response.json()) as { items?: { id: string }[] };
        return (payload.items ?? []).map((item) => item.id);
      },
      {
        message: 'the venue-capable listing should reach the public venue search',
        timeout: 60_000,
      },
    )
    .toContain(seeded.businessId);
});

test('the business activity log records what the dashboard just did', async ({ page }) => {
  test.setTimeout(120_000);

  const seeded = fixtures;
  if (seeded === undefined) return;

  await signIn(page, seeded.owner);
  await page.goto(`/b/${seeded.businessId}/activity`);

  /*
   * `TASK-033` added owner-side audit records precisely so this is not empty.
   * Before it, a business's activity log would have shown a moderator's
   * decisions and none of the business's own work — which is the half somebody
   * actually goes looking for.
   */
  await expect(page.getByRole('heading', { name: /activity/iu, level: 1 })).toBeVisible();
  await expect(page.getByText('product.create').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('business.venue.set').first()).toBeVisible();
});
