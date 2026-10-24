/**
 * TASK-106p's web acceptance: following an affiliate link (`MON-4`; ADR-164
 * §3, PRD §12 q1109).
 *
 * - A **signed-out** visitor follows `/a/<code>`: the click is recorded with
 *   the contract's 30-day window, they land on the product's listing, and the
 *   click id waits in an `HttpOnly` cookie. Registering — the sign-in a new
 *   visitor makes — claims it for the new account, in the stored row, and the
 *   cookie is gone.
 * - A **signed-in** visitor's click is claimed in the same call.
 * - A disabled link and a code that is not one land on the same sentence, and
 *   record nothing.
 *
 * ## What is real and what is planted
 *
 * **Real:** the web route, the public `POST /affiliate-clicks` and the claim
 * on the running api-core, the registration form. **Planted:** the active
 * partner, its contract and its links — an administrator's and a partner's
 * acts, driven by the admin console (TASK-106l) and the business spec. The
 * partner is an individual on a made-up account, so nobody here is it.
 *
 * Needs api-core and its stores; skips with the commands otherwise.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  affiliateClicksOf,
  cleanUp,
  cleanUpAffiliates,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  plantAffiliate,
  seedListing,
  userIdByDisplayName,
  type PlantedAffiliate,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p106pweb';
const COOKIE = 'jg_aff';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let listing: SeededListing | undefined;
let planted: PlantedAffiliate | undefined;

/** WCAG 2.1 A and AA; `color-contrast` is `a11y.spec.ts`'s own tracked test. */
async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

async function keptCookie(context: BrowserContext) {
  return (await context.cookies()).find((cookie) => cookie.name === COOKIE);
}

test.describe('following an affiliate link (TASK-106p)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpAffiliates(PREFIX);
    await cleanUp(PREFIX);
    await enableFlag('affiliates');
    listing = await seedListing({ prefix: PREFIX, open: true });
    planted = await plantAffiliate({
      prefix: PREFIX,
      businessId: listing.businessId,
      productId: listing.productId,
    });
  });

  test.afterAll(async () => {
    await cleanUpAffiliates(PREFIX);
    await cleanUp(PREFIX);
    await disableFlag('affiliates');
  });

  function need(): { listing: SeededListing; planted: PlantedAffiliate } {
    test.skip(listing === undefined || planted === undefined, API_REQUIRED);
    return { listing: listing as SeededListing, planted: planted as PlantedAffiliate };
  }

  test('a signed-out visitor’s click is kept until they register, then claimed', async ({
    page,
    context,
    browserName,
  }) => {
    test.setTimeout(150_000);
    const { listing: seller, planted: affiliate } = need();

    // Typed the way somebody copies it off a flyer: lower case, with a dash.
    const code = affiliate.productLink.code;
    const landed = await page.goto(`/a/${code.slice(0, 5).toLowerCase()}-${code.slice(5)}`);
    // The attributes the server sent, from the raw header of the first hop.
    // `context.cookies()` cannot say: WebKit reports `sameSite: "None"` for a
    // `Lax` cookie (the `auth.spec.ts` precedent), and it exposes no headers
    // for a redirect hop, so the raw header is read where the engine reports
    // it and the route's unit test pins it for every engine.
    if (browserName === 'chromium') {
      let first = landed?.request() ?? null;
      for (
        let from = first?.redirectedFrom() ?? null;
        from !== null;
        from = from.redirectedFrom()
      ) {
        first = from;
      }
      expect(first?.url()).toContain('/a/');
      const setCookie = ((await (await first?.response())?.headersArray()) ?? [])
        .filter((header) => header.name.toLowerCase() === 'set-cookie')
        .map((header) => header.value)
        .find((value) => value.startsWith(`${COOKIE}=`));
      expect(setCookie).toMatch(/;\s*HttpOnly/iu);
      expect(setCookie).toMatch(/;\s*SameSite=Lax/iu);
    }
    // A product link lands on the product's page since TASK-132 (`HOME-8`).
    await page.waitForURL(`**/products/${seller.productId}**`);
    await expect(page.getByText(seller.productName).first()).toBeVisible();

    const [click] = await affiliateClicksOf(affiliate.productLink.id);
    expect(click).toMatchObject({ userId: null, surface: 'web', windowDays: 30 });
    const kept = await keptCookie(context);
    expect(kept?.httpOnly).toBe(true);
    expect(kept?.value).toContain(click!.id);
    // The cookie lives as long as the window it holds, and no longer.
    const days = ((kept?.expires ?? 0) * 1_000 - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThanOrEqual(30);

    const account = freshAccount();
    await registerThroughForm(page, account);
    const userId = await userIdByDisplayName(account.displayName);
    await expect
      .poll(async () => (await affiliateClicksOf(affiliate.productLink.id))[0]?.userId, {
        timeout: 15_000,
      })
      .toBe(userId);
    expect(await keptCookie(context)).toBeUndefined();
  });

  test('a signed-in visitor’s click is claimed as it is followed', async ({ page }) => {
    test.setTimeout(150_000);
    const { listing: seller, planted: affiliate } = need();
    const account = freshAccount();
    await registerThroughForm(page, account);
    const userId = await userIdByDisplayName(account.displayName);

    await page.goto(`/a/${affiliate.venueLink.code}`);
    await page.waitForURL(`**/biz/${seller.businessId}**`);
    const clicks = await affiliateClicksOf(affiliate.venueLink.id);
    expect(clicks).toHaveLength(1);
    expect(clicks[0]?.userId).toBe(userId);
  });

  test('a disabled link and a code that is not one land on a sentence and record nothing', async ({
    page,
    context,
  }) => {
    const { planted: affiliate } = need();
    await context.clearCookies();

    await page.goto(`/a/${affiliate.disabledLink.code}`);
    await page.waitForURL('**/a?link=unavailable');
    await expect(page.getByTestId('affiliate-link-unavailable')).toHaveText(
      'The link you followed is no longer active.',
    );
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('This link can’t be opened');
    expect(await affiliateClicksOf(affiliate.disabledLink.id)).toEqual([]);
    expect(await keptCookie(context)).toBeUndefined();
    await expectAccessible(page);

    await page.goto('/a/not-a-code');
    await page.waitForURL('**/a?link=unavailable');
    await expect(page.getByTestId('affiliate-link-unavailable')).toBeVisible();
  });
});
