/**
 * TASK-106o's acceptance: the Certified Partner badge and the fair-price
 * estimate on the consumer web (`MON-3`; feature map §39; PRD §12 q1101).
 *
 * ## What is real and what is planted
 *
 * **Real:** `GET /businesses/:slug` naming the programs behind the badge and
 * the listing's region, the public `GET /certified-programs/:id/estimates`
 * the page reads for that region, and the search card decorated at query time
 * through `CERTIFIED_BUSINESSES` — each answered by the running api-core.
 *
 * **Planted, and why:** the open program with its ranges and the listing's
 * certification — an administrator's builder, audit and decision, which
 * TASK-106f's admin spec drives. No audit is planted, so the run leaves
 * nothing append-only behind; the suspension is a row update for the same
 * reason (the decision itself is 106f's).
 *
 * The listing is in London (`seedListing`), so its region is `GB`: the GBP
 * range is drawn and the US one is not. Search is narrowed to listings: the
 * listing's two products are cards that carry its name too.
 *
 * Needs api-core and its stores; skips with the commands otherwise.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp } from './support/api';
import {
  cleanUp,
  cleanUpCertifiedPrograms,
  DATABASE_REQUIRED,
  databaseIsLocal,
  plantCertifiedListing,
  reindexBusinesses,
  seedListing,
  setCertificationState,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p106o';
const LABEL = 'Certified Plumber';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let listing: SeededListing | undefined;
let certificationId = '';

/** WCAG 2.1 A and AA; `color-contrast` is `a11y.spec.ts`'s own tracked test. */
async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

test.describe('the Certified Partner badge and fair-price estimate (TASK-106o)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpCertifiedPrograms(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    ({ certificationId } = await plantCertifiedListing({
      prefix: PREFIX,
      businessId: listing.businessId,
      categoryId: listing.categoryId,
      badgeLabel: LABEL,
      estimates: [
        {
          key: 'drain',
          label: 'Unclog a drain',
          region: 'GB',
          currency: 'GBP',
          lowMinor: 12_000,
          highMinor: 25_000,
        },
        {
          key: 'callout',
          label: 'Call-out visit',
          region: 'GB',
          currency: 'GBP',
          lowMinor: 8_000,
          highMinor: 8_000,
        },
        {
          key: 'drain',
          label: 'Unclog a drain',
          region: 'US',
          currency: 'USD',
          lowMinor: 15_000,
          highMinor: 30_000,
        },
      ],
    }));
    // The card is decorated at query time; the listing only has to be indexed.
    reindexBusinesses();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpCertifiedPrograms(PREFIX);
    await cleanUp(PREFIX);
  });

  function need(): SeededListing {
    test.skip(listing === undefined, API_REQUIRED);
    return listing as SeededListing;
  }

  test('the listing shows the program’s label and its ranges for the listing’s country', async ({
    page,
  }) => {
    const seeded = need();
    await page.goto(`/biz/${seeded.slug}`);

    const header = page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) });
    await expect(header.getByText(LABEL, { exact: true })).toBeVisible();
    // The program's own words replace the generic one.
    await expect(header.getByText('Certified partner', { exact: true })).toHaveCount(0);

    const estimate = page.getByRole('region', { name: 'Fair-price estimate' });
    await expect(estimate.getByRole('heading', { name: `${PREFIX} Plumbing` })).toBeVisible();
    await expect(estimate).toContainText('Unclog a drain');
    await expect(estimate).toContainText('£120.00 – £250.00');
    // One figure where the ends agree.
    await expect(estimate).toContainText('Call-out visit');
    await expect(estimate).toContainText('£80.00');
    // The US range is the program's, but not for a London listing.
    await expect(estimate).not.toContainText('$150.00');
    await expect(estimate).toContainText('not a quote');

    await expectAccessible(page);
  });

  test('the search card carries the label, decorated at query time', async ({ page }) => {
    const seeded = need();
    await page.goto(`/search?q=${encodeURIComponent(seeded.name)}&types=business`);
    const card = page.locator('[data-slot="business-card"]').filter({ hasText: seeded.name });
    await expect(card).toContainText(LABEL);
    await expectAccessible(page);
  });

  test('a suspension takes the badge and the estimate off the next read', async ({ page }) => {
    const seeded = need();
    await setCertificationState(certificationId, 'suspended');
    try {
      await page.goto(`/biz/${seeded.slug}`);
      await expect(page.getByRole('heading', { level: 1, name: seeded.name })).toBeVisible();
      await expect(page.getByText(LABEL, { exact: true })).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Fair-price estimate' })).toHaveCount(0);

      // The search document was not touched, and the card still drops it.
      await page.goto(`/search?q=${encodeURIComponent(seeded.name)}&types=business`);
      const card = page.locator('[data-slot="business-card"]').filter({ hasText: seeded.name });
      await expect(card).toBeVisible();
      await expect(card).not.toContainText(LABEL);
    } finally {
      await setCertificationState(certificationId, 'certified');
    }
  });
});
