/**
 * TASK-094a · a sponsored slot on a page, its click, the "Remove ads" prompt and
 * the plan screen it leads to (`ADS-1`, `ADS-2`, `PLAN-1`; feature map §26,
 * §29, §39).
 *
 * What is asserted is what the server stored or served, never only the text:
 *
 * 1. A visitor on a listing's products tab (`product_feed`) is served another
 *    listing's promoted product, drawn with the **Sponsored** label leading the
 *    link's name; following it lands on the promoted listing's products tab
 *    (through `/products/:id`, the path `adDestinationOf` names), and the API
 *    recorded the click (`ads:ic:<impressionId>` — `ClickService`'s first-click
 *    marker).
 * 2. A signed-in viewer is also offered **Remove ads**; the link carries the
 *    serve's `promptId` into `/plans`, whose checkout form carries it as
 *    `adPromptId` beside a planted, priced plan.
 * 3. A viewer whose plan grants `ads.free` is told the page is ad-free, and is
 *    served nothing.
 * 4. The plan screen and the page with the slot pass axe (WCAG 2.1 AA).
 *
 * The promotion is **planted** (active, approved, in its window) rather than
 * bought: buying ends in a Stripe webhook and a review decision, which P93a's
 * spec walks. `ads.cache_seconds` is set to its minimum so the ad server's
 * in-process candidate cache picks the planted row up within a second.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { AD_PLACEMENTS } from '@jeiger/contracts';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  adClickRecorded,
  cleanUp,
  cleanUpAccounts,
  cleanUpAdPackages,
  cleanUpPlans,
  clearConfig,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  grantConsumerCapability,
  plantAdPackage,
  plantConsumerPlan,
  plantLivePromotion,
  revokeConsumerCapability,
  seedListing,
  setConfig,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p94a';
const HEADLINE = 'p94a Half-price pastries';
const PLAN_SLUG = 'p94a_plus';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** The inventory with only the product feed open, one slot, no frequency cap. */
const INVENTORY = Object.fromEntries(
  AD_PLACEMENTS.map((placement) => [
    placement,
    {
      enabled: placement === 'product_feed',
      slots: placement === 'product_feed' ? 1 : 0,
      frequencyCapPerDay: null,
      bidModels: ['cpc'],
    },
  ]),
);

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function signUp(browser: Browser): Promise<{ page: Page; userId: string }> {
  const page = await (await browser.newContext()).newPage();
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  return { page, userId: await userIdByDisplayName(account.displayName) };
}

/**
 * WCAG 2.1 A and AA, with `color-contrast` left to `a11y.spec.ts`'s own tracked
 * test: the failure is the palette's ember-600 (`brand`/`link`) on every page,
 * a design decision recorded there, not something this spec's pages introduce.
 */
async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(violations, JSON.stringify(violations.map((v) => [v.id, v.nodes.length]))).toEqual([]);
}

test.describe('ADS-1 / PLAN-1 — a sponsored slot and the plan screen (P94a)', () => {
  test.describe.configure({ mode: 'serial' });

  let host: SeededListing;
  let advertiser: SeededListing;
  let planId = '';

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpAdPackages(PREFIX);
    await cleanUpPlans(PREFIX);
    await cleanUpAccounts(PREFIX);
    await cleanUp(PREFIX);

    host = await seedListing({ prefix: `${PREFIX}host`, open: true });
    advertiser = await seedListing({ prefix: `${PREFIX}adv`, open: true });
    const packageId = await plantAdPackage({
      code: `${PREFIX}-featured`,
      kind: 'featured_masonry',
    });
    await plantLivePromotion({
      packageId,
      businessId: advertiser.businessId,
      productId: advertiser.productId,
      placements: ['product_feed'],
      headline: HEADLINE,
    });
    planId = await plantConsumerPlan({ slug: PLAN_SLUG, name: 'p94a Plus', amountMinor: 499 });

    await setConfig('ads.inventory', INVENTORY);
    await setConfig('ads.cache_seconds', 1);
    await enableFlag('ads');
    await enableFlag('ads_free_upsell');
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await disableFlag('ads');
    await disableFlag('ads_free_upsell');
    await clearConfig('ads.inventory');
    await clearConfig('ads.cache_seconds');
    await revokeConsumerCapability('ads.free');
    await cleanUpAdPackages(PREFIX);
    await cleanUpPlans(PREFIX);
    await cleanUpAccounts(PREFIX);
    await cleanUp(PREFIX);
  });

  test('a visitor is served a labelled unit, and following it records the click', async ({
    page,
  }) => {
    await expect(async () => {
      await page.goto(`/biz/${host.slug}/products`);
      await expect(shown(page, 'ad-slot')).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    const unit = shown(page, 'ad-unit');
    const link = unit.getByRole('link', { name: `Sponsored: ${HEADLINE}` });
    await expect(link).toBeVisible();
    await expect(unit.getByText('Sponsored', { exact: true })).toBeVisible();
    // A visitor is never offered an upgrade: there is nobody to attribute it to.
    await expect(shown(page, 'remove-ads')).toHaveCount(0);
    await axe(page);

    const impressionId = (await unit.getAttribute('data-impression-id')) ?? '';
    expect(impressionId).toMatch(/^[A-Za-z0-9_-]{22}$/u);

    await link.click();
    // `/products/:id` → the promoted listing's products tab, anchored at the product.
    await page.waitForURL(new RegExp(`/biz/${advertiser.businessId}/products`, 'u'));
    await expect.poll(() => adClickRecorded(impressionId), { timeout: 10_000 }).toBe(true);
  });

  test('a signed-in viewer is offered Remove ads, and the prompt reaches the checkout', async ({
    browser,
  }) => {
    const { page } = await signUp(browser);

    await expect(async () => {
      await page.goto(`/biz/${host.slug}/products`);
      await expect(shown(page, 'remove-ads')).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    const href = (await shown(page, 'remove-ads').getAttribute('href')) ?? '';
    const promptId = new URL(href, 'http://x').searchParams.get('promptId') ?? '';
    expect(promptId).toMatch(/^[A-Za-z0-9_-]{22}$/u);

    await shown(page, 'remove-ads').click();
    await page.waitForURL(/\/plans\?promptId=/u);
    await expect(shown(page, 'plan-ad-note')).toBeVisible();

    const card = page.locator(`[data-testid="plan-card"][data-plan-id="${planId}"]`);
    await expect(card.getByTestId('plan-price')).toHaveText(/4\.99/u);
    await expect(card.getByTestId('plan-ad-prompt')).toHaveValue(promptId);
    await expect(card.getByTestId('plan-subscribe')).toBeVisible();
    await axe(page);

    /*
     * The press reaches the API. What it answers depends on the deployment's
     * billing, so the assertion is that the answer is one of the three the
     * screen is built for — never a validation refusal of the body it sent:
     * no card yet (the card step, or "payments are not available" without a
     * publishable key), or billing not configured at all (a 503, worded as
     * "nothing was charged" — what this machine answers).
     */
    await card.getByTestId('plan-subscribe').click();
    await expect(
      card
        .getByTestId('plan-add-card')
        .or(card.getByTestId('plan-no-stripe'))
        .or(card.getByRole('alert').filter({ hasText: 'nothing was charged' })),
    ).toBeVisible();
  });

  test('a viewer whose plan grants ads.free is told so, and served nothing', async ({
    browser,
  }) => {
    const { page, userId } = await signUp(browser);
    await grantConsumerCapability('ads.free', true, userId);

    await page.goto(`/biz/${host.slug}/products`);
    await expect(shown(page, 'ad-free-note')).toBeVisible();
    await expect(shown(page, 'ad-slot')).toHaveCount(0);
  });

  test('the plan screen is public, and a visitor is asked to sign in to choose', async ({
    page,
  }) => {
    await page.goto('/plans');
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible();
    const card = page.locator(`[data-testid="plan-card"][data-plan-id="${planId}"]`);
    await expect(card.getByTestId('plan-sign-in')).toHaveAttribute('href', /\/login\?next=/u);
    await axe(page);
  });
});
