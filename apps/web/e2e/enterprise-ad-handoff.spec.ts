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
 * 2. Following the card lands on the product's page carrying the unit's id
 *    (`?jeiger_unit=`; TASK-132 · `HOME-8`), whose link to the shop carries it
 *    on to the location's listing, and the API kept the click's conversion memo
 *    (`ads:cv:<id>`) — the record the Conversion API credits a report against.
 * 3. The listing's **Website** links (the header's and the action row's) carry
 *    the same id to the brand's own site, and still do on another tab of the
 *    listing, whose link dropped the query.
 * 4. The pages pass axe (WCAG 2.1 AA).
 * 5. TASK-101o (q998) · an approved co-branded variant names a partner listing
 *    whose owner's plan carries `branding`: its card says "With <partner>"
 *    beside the partner's logo — the listing's own logo, as one signed small
 *    rendition — and with `branding` taken away, the name alone.
 * 6. TASK-101p (q987) · the listing a sponsored press opened shows a **counter
 *    code** on request; a till account at that location redeems it through
 *    the API and the unit is credited once as `counter`. **Visit** on the
 *    sponsored card reports its click (the API keeps the memo) and opens the
 *    product's site carrying the unit's id.
 *
 * Everything paid for is **planted** (`plantOrganizationSpotlight`): the
 * business console's flow and review are TASK-101i/101j's specs. The masonry
 * never shows a sponsored product that is already on the visitor's organic
 * page, and a local database has a dozen products, so `feed.page_size` is set
 * to 2 for the run and the card is looked for over fresh visits.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { AD_PLACEMENTS, configKey } from '@jeiger/contracts';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import { apiLogin } from './support/cms';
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
  globalConfigValue,
  flagStateOf,
  grantListingRole,
  offlineConversionSources,
  plantCoBrandedVariant,
  plantOrganizationSpotlight,
  seedListing,
  restoreFlagState,
  setBusinessPlanCell,
  setConfig,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

/**
 * Wait until a click on a unit drawn at `shownAt` would count.
 *
 * `ads.invalid_click_rules.minMsAfterServe` refuses a click sooner than that
 * after the serve as `too_fast` — it keeps the counter and drops the unit's
 * memo, rightly. A unit is served before its card is visible, so waiting that
 * long from `shownAt` always clears it. The first test happened to (an axe scan
 * sits between); the Visit test clicked at once and failed when the runner was
 * quick (`too_fast` in api-core's log, TASK-108h).
 */
async function clickable(page: Page, shownAt: number): Promise<void> {
  type Rules = { readonly minMsAfterServe?: number } | undefined;
  const stored = (await globalConfigValue('ads.invalid_click_rules')) as Rules;
  const shipped = configKey('ads.invalid_click_rules')?.default as Rules;
  const minimum = stored?.minMsAfterServe ?? shipped?.minMsAfterServe ?? 0;
  const left = shownAt + minimum + 250 - Date.now();
  if (left > 0) await page.waitForTimeout(left);
}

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
  let pageUpgradesWas = '';
  /** TASK-101p · Customer Service at the brand's location: the till. */
  let till = freshAccount();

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

    const tillPage = await (await browser.newContext()).newPage();
    till = freshAccount();
    till.displayName = `${PREFIX} till ${till.displayName}`;
    await registerThroughForm(tillPage, till);
    await grantListingRole(
      await userIdByDisplayName(till.displayName),
      brand.businessId,
      'business.customer_service',
    );
    await tillPage.context().close();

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
    await enableFlag('ads_offline_attribution');
    // `branding` sits behind it: off, as a fresh database has it, every
    // partner is drawn by name alone (TASK-108g).
    pageUpgradesWas = await flagStateOf('page_upgrades');
    await enableFlag('page_upgrades');
    await clearFeedOrderCache();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await disableFlag('ads');
    await disableFlag('enterprise_ads');
    await disableFlag('masonry_home_v2');
    await disableFlag('ads_creative_engine');
    await disableFlag('ads_offline_attribution');
    if (pageUpgradesWas !== '') await restoreFlagState('page_upgrades', pageUpgradesWas);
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
    const shownAt = Date.now();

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

    await clickable(page, shownAt);
    await title.click();
    // TASK-132 · the card opens the product's page; its shop link hands the id on.
    await page.waitForURL(new RegExp(`/products/[0-9a-f-]{36}\\?.*jeiger_unit=${unit}`, 'u'));
    await expect.poll(() => conversionMemoExists(unit), { timeout: 10_000 }).toBe(true);
    await page.locator('a[data-slot="product-shop"]').filter({ visible: true }).click();
    await page.waitForURL(new RegExp(`/biz/${brand.slug}\\?.*jeiger_unit=${unit}`, 'u'));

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
    // The visible tab: Next keeps the route it left mounted and hidden, and on
    // WebKit `.first()` was that copy, waited on until the test ran out (TASK-108g).
    await page
      .getByRole('link', { name: 'Reviews', exact: true })
      .filter({ visible: true })
      .first()
      .click();
    await page.waitForURL(new RegExp(`/biz/${brand.slug}/reviews`, 'u'));
    expect(page.url()).not.toContain('jeiger_unit');
    const later = page.locator('a[data-ad-handoff]').filter({ visible: true }).first();
    await expect(later).toHaveAttribute('href', new RegExp(`jeiger_unit=${unit}$`, 'u'));

    // TASK-101p · the counter code: minted on press, shown grouped for a till.
    const panel = page.getByTestId('counter-code');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Buying in store?');
    await panel.getByRole('button', { name: 'Show my code' }).click();
    const shown = page.getByTestId('counter-code-value');
    await expect(shown).toHaveText(/^[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/u, {
      timeout: 15_000,
    });
    await axe(page);
    const code = (await shown.textContent()) ?? '';
    await page.context().close();

    // The till at the brand's location redeems it — once — and the unit is credited as `counter`.
    const token = await apiLogin(till.email, till.password);
    const redeem = async (): Promise<{ status: number; body: unknown }> => {
      const response = await fetch(
        `${process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001'}/api/v1/businesses/${brand.businessId}/ads/counter-codes/redeem`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: code.toLowerCase() }),
        },
      );
      return { status: response.status, body: await response.json() };
    };
    expect(await redeem()).toEqual({ status: 200, body: { status: 'attributed' } });
    expect(await offlineConversionSources(unit)).toEqual(['counter']);
    expect(await redeem()).toMatchObject({
      status: 422,
      body: { details: { reason: 'unknown_code' } },
    });
    expect(await offlineConversionSources(unit)).toEqual(['counter']);
  });

  test('Visit on the sponsored card reports its click and hands the id to the product’s site (TASK-101p)', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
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
    const shownAt = Date.now();
    // The listing's own site, `https://example.test`, is not on the network: answer it here.
    await page.context().route(
      (url) => url.hostname === 'example.test',
      (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Brand</title>' }),
    );

    const card = page
      .getByRole('article')
      .filter({ hasText: brand.productName })
      .filter({ hasText: HEADLINE })
      .first();
    const href =
      (await card.getByRole('link', { name: brand.productName }).getAttribute('href')) ?? '';
    const unit = new URL(href, 'http://x').searchParams.get('jeiger_unit') ?? '';
    expect(unit).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    // A fresh visitor's fresh impression: nothing has clicked it yet.
    expect(await conversionMemoExists(unit)).toBe(false);

    await card.hover();
    await clickable(page, shownAt);
    const opened = page.context().waitForEvent('page');
    await card.getByRole('button', { name: `Visit ${brand.name}'s site` }).click();
    const site = await opened;
    await site.waitForLoadState();
    const visited = new URL(site.url());
    expect(visited.hostname).toBe('example.test');
    expect(visited.searchParams.get('jeiger_unit')).toBe(unit);
    // The Visit was the advertiser's click: the API kept the unit's memo.
    await expect.poll(() => conversionMemoExists(unit), { timeout: 10_000 }).toBe(true);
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
