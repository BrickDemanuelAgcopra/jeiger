/**
 * TASK-101n · an organization's sponsored card on the consumer web, and the
 * unit id it hands to the brand (q987, q996 · `ADS-3`; ADR-144 §5, ADR-145 §3).
 *
 * What is asserted is what the server served or stored, never only the text:
 *
 * 1. A visitor's home masonry draws the organization's **Spotlight** with its
 *    creative's own words under the product and a **Call** button dialling the
 *    campaign's call-tracking number (`tel:` — the number planted for the
 *    location, never the listing's own phone).
 * 2. Following the card lands on the location's products tab carrying the
 *    unit's id (`?jeiger_unit=`), and the API kept the click's conversion memo
 *    (`ads:cv:<id>`) — the record the Conversion API credits a report against.
 * 3. The listing's **Website** links (the header's and the action row's) carry
 *    the same id to the brand's own site, and still do on another tab of the
 *    listing, whose link dropped the query.
 * 4. The pages pass axe (WCAG 2.1 AA).
 * 5. TASK-101o (q998) · an approved co-branded variant names a partner listing
 *    whose owner's plan carries `branding`: its card says "With <partner>"
 *    beside the partner's logo — the listing's own logo, as one signed small
 *    rendition — and with `branding` taken away, the name alone.
 *
 * Everything paid for is **planted** (`plantOrganizationSpotlight`): the
 * business console's flow and review are TASK-101i/101j's specs. The masonry
 * never shows a sponsored product that is already on the visitor's organic
 * page, and a local database has a dozen products, so `feed.page_size` is set
 * to 2 for the run and the card is looked for over fresh visits.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { AD_PLACEMENTS } from '@jeiger/contracts';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUp,
  cleanUpAccounts,
  cleanUpOrganizationSpotlights,
  clearConfig,
  clearFeedOrderCache,
  conversionMemoExists,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  businessPlanCellOf,
  plantCoBrandedVariant,
  plantOrganizationSpotlight,
  seedListing,
  setBusinessPlanCell,
  setConfig,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p101n';
const HEADLINE = 'p101n Fresh at the corner';
const CO_BRANDED = 'p101o Better together';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** The home masonry open, one slot, no frequency cap. */
const INVENTORY = Object.fromEntries(
  AD_PLACEMENTS.map((placement) => [
    placement,
    {
      enabled: placement === 'home_masonry',
      slots: placement === 'home_masonry' ? 1 : 0,
      frequencyCapPerDay: null,
      bidModels: ['cpc'],
    },
  ]),
);

/** See `ads-and-plans.spec.ts`: `color-contrast` is `a11y.spec.ts`'s tracked test. */
async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(violations, JSON.stringify(violations.map((v) => [v.id, v.nodes.length]))).toEqual([]);
}

test.describe('ADS-3 — an organization’s card, and the unit id it hands on (P101n)', () => {
  test.describe.configure({ mode: 'serial' });

  let host: SeededListing;
  let brand: SeededListing;
  let founderId = '';
  let trackingPhone = '';
  let logoMediaId = '';
  let brandingBefore: unknown = null;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpOrganizationSpotlights(PREFIX);
    // Listings first: a planted partner listing names an account as its owner.
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);

    host = await seedListing({ prefix: `${PREFIX}host`, open: true });
    brand = await seedListing({ prefix: `${PREFIX}brand`, open: true });

    const page = await (await browser.newContext()).newPage();
    const founder = freshAccount();
    founder.displayName = `${PREFIX} ${founder.displayName}`;
    await registerThroughForm(page, founder);
    founderId = await userIdByDisplayName(founder.displayName);
    await page.context().close();

    const spotlight = await plantOrganizationSpotlight({
      prefix: PREFIX,
      ownerId: founderId,
      businessId: brand.businessId,
      productId: brand.productId,
      headline: HEADLINE,
    });
    trackingPhone = spotlight.trackingPhone;
    ({ logoMediaId } = await plantCoBrandedVariant({
      organizationId: spotlight.organizationId,
      campaignId: spotlight.campaignId,
      partnerBusinessId: host.businessId,
      ownerId: founderId,
      headline: CO_BRANDED,
    }));
    await setBusinessPlanCell('enterprise.ads', true, [founderId]);
    // The shared default business plan: whatever was there goes back in `afterAll`.
    brandingBefore = await businessPlanCellOf('branding');
    await setBusinessPlanCell('branding', true, [founderId]);

    await setConfig('ads.inventory', INVENTORY);
    await setConfig('ads.cache_seconds', 1);
    await setConfig('feed.page_size', 2);
    await enableFlag('ads');
    await enableFlag('enterprise_ads');
    await enableFlag('masonry_home_v2');
    await enableFlag('ads_creative_engine');
    await clearFeedOrderCache();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await disableFlag('ads');
    await disableFlag('enterprise_ads');
    await disableFlag('masonry_home_v2');
    await disableFlag('ads_creative_engine');
    await clearConfig('ads.inventory');
    await clearConfig('ads.cache_seconds');
    await clearConfig('feed.page_size');
    await setBusinessPlanCell('enterprise.ads', null, [founderId]);
    await setBusinessPlanCell('branding', brandingBefore, [founderId]);
    await cleanUpOrganizationSpotlights(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    await clearFeedOrderCache();
  });

  test('the card draws the creative and dials the tracking number, and its click hands the id on', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    // A fresh visitor each try: the masonry's order is seeded per visitor, and
    // the Spotlight is shown only to one whose organic page does not hold it.
    let page: Page | undefined;
    await expect(async () => {
      await page?.context().close();
      page = await (await browser.newContext()).newPage();
      await page.goto('/');
      await expect(
        page
          .getByRole('article')
          .filter({ hasText: brand.productName })
          .filter({ hasText: HEADLINE })
          .first(),
      ).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 90_000 });
    if (page === undefined) throw new Error('No page');

    const card = page
      .getByRole('article')
      .filter({ hasText: brand.productName })
      .filter({ hasText: HEADLINE })
      // At a page size of 2 the scroller loads page after page, and each page
      // serves its own sponsored card: the first is the one under test.
      .first();
    await expect(card.getByText('Sponsored', { exact: true })).toBeVisible();
    // q987 · the campaign's number, not the listing's own +442079460000.
    await card.hover();
    await expect(card.getByRole('link', { name: `Call ${brand.name}` })).toHaveAttribute(
      'href',
      `tel:${trackingPhone}`,
    );
    await axe(page);

    const title = card.getByRole('link', { name: brand.productName });
    const href = (await title.getAttribute('href')) ?? '';
    const unit = new URL(href, 'http://x').searchParams.get('jeiger_unit') ?? '';
    expect(unit).toMatch(/^[A-Za-z0-9_-]{22}$/u);

    await title.click();
    await page.waitForURL(new RegExp(`/biz/${brand.slug}/products\\?.*jeiger_unit=${unit}`, 'u'));
    await expect.poll(() => conversionMemoExists(unit), { timeout: 10_000 }).toBe(true);

    // q987 · both Website links carry the id to the brand's own site.
    const website = page.locator('a[data-ad-handoff]').filter({ visible: true });
    await expect(website.first()).toBeVisible();
    await Promise.all(
      (await website.all()).map((link) =>
        expect(link).toHaveAttribute('href', new RegExp(`jeiger_unit=${unit}$`, 'u')),
      ),
    );
    await axe(page);

    // Another tab of the listing: its link dropped the query, the id is remembered.
    await page.getByRole('link', { name: 'Reviews', exact: true }).first().click();
    await page.waitForURL(new RegExp(`/biz/${brand.slug}/reviews`, 'u'));
    expect(page.url()).not.toContain('jeiger_unit');
    const later = page.locator('a[data-ad-handoff]').filter({ visible: true }).first();
    await expect(later).toHaveAttribute('href', new RegExp(`jeiger_unit=${unit}$`, 'u'));
    await page.context().close();
  });

  test('a co-branded card draws its partner’s logo while the partner’s plan carries branding (q998)', async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    /** A fresh visitor's home feed until the co-branded creative is drawn (the serve rotates it). */
    const coBrandedCard = async (): Promise<Page> => {
      let page: Page | undefined;
      await expect(async () => {
        await page?.context().close();
        page = await (await browser.newContext()).newPage();
        await page.goto('/');
        await expect(page.getByRole('article').filter({ hasText: CO_BRANDED }).first()).toBeVisible(
          { timeout: 3_000 },
        );
      }).toPass({ timeout: 60_000 });
      if (page === undefined) throw new Error('No page');
      return page;
    };

    const page = await coBrandedCard();
    const card = page.getByRole('article').filter({ hasText: CO_BRANDED }).first();
    await expect(card).toContainText(`With ${host.name}`);
    const logo = card.locator('[data-slot="product-co-brand-logo"]');
    await expect(logo).toHaveAttribute('alt', '');
    // The partner's own logo — its cover photo, planted as the logo — as the small rendition.
    await expect(logo).toHaveAttribute('src', /p101nhost-cover-thumb\.webp/u);
    expect(logoMediaId).not.toBe('');
    await axe(page);
    await page.context().close();

    // Without `branding` on the partner's plan its page shows no logo, and neither does the card.
    await setBusinessPlanCell('branding', null, [founderId]);
    const plain = await coBrandedCard();
    const plainCard = plain.getByRole('article').filter({ hasText: CO_BRANDED }).first();
    await expect(plainCard).toContainText(`With ${host.name}`);
    await expect(plainCard.locator('[data-slot="product-co-brand-logo"]')).toHaveCount(0);
    await plain.context().close();
    await setBusinessPlanCell('branding', true, [founderId]);
  });

  test('a listing reached without a sponsored click hands nothing on', async ({ page }) => {
    await page.goto(`/biz/${host.slug}`);
    const website = page.locator('a[data-ad-handoff]').filter({ visible: true }).first();
    await expect(website).toBeVisible();
    await expect(website).not.toHaveAttribute('href', /jeiger_unit/u);
  });
});
