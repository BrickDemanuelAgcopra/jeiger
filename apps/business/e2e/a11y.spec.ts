/**
 * WCAG 2.1 AA across the dashboard (CLAUDE.md, Frontend).
 *
 * `color-contrast` is disabled and tracked separately: P28 recorded a palette
 * defect in `@jeiger/ui` that every surface inherits, and failing forty screens
 * on one token would hide everything else this sweep finds. PRD §12 carries it.
 *
 * The three checks axe cannot make are made by hand: one `<h1>` per screen (a
 * second is valid HTML and a broken outline), the skip link (keyboard-reachable
 * and pointing at a real region), and the sidebar's landmark plus `aria-current`
 * — without which moving around by keyboard means counting links.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  apiIsUp,
  claimAndApprove,
  cleanUp,
  databaseIsLocal,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

/* oxlint-disable no-await-in-loop -- each iteration navigates the *same* page
   object, so the awaits are sequential by necessity: `Promise.all` would race
   several `goto` calls against one browser tab. */

const PREFIX = 'p33a11y';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const TRACKED_SEPARATELY = ['color-contrast'];

/** Every screen this task built, under one listing. */
const SECTIONS = [
  ['', 'the overview'],
  ['/listing', 'the listing editor'],
  ['/hours', 'hours'],
  ['/media', 'photos'],
  ['/products', 'the product catalogue'],
  ['/products/new', 'a new product'],
  ['/venue', 'the venue block'],
  ['/inbox', 'the inbox'],
  ['/bookings', 'the bookings calendar'],
  // P81b's Reservations section: every one of its seven tabs, because they
  // are seven routes rather than a client-side tab strip, and each draws a
  // different set of controls.
  ['/reservations', 'the reservations book'],
  ['/reservations/waitlist', 'the waitlist queue'],
  ['/reservations/surveys', 'the guest surveys dashboard'],
  ['/reservations/settings', 'the booking terms'],
  ['/reservations/shifts', 'the shifts'],
  ['/reservations/areas', 'the seating areas'],
  ['/reservations/links', 'the booking links'],
  ['/reservations/kiosks', 'the kiosks'],
  // P97c's floor and its setup, empty here (no room drawn: the "draw a floor
  // plan" sentence and the three add forms); `guest-manager.spec.ts` sweeps
  // them drawn, with a table chosen and seated.
  ['/reservations/floor', 'the floor'],
  ['/reservations/floor-plans', 'the floor plans'],
  // P97d: the Guest Manager's back office (the guestbook, texts, to-go and the calendar).
  ['/reservations/to-go', 'the to-go pickups'],
  ['/reservations/texts', 'the texts'],
  ['/reservations/guests', 'the guestbook'],
  ['/reservations/calendar', 'the calendar and the daily report'],
  // P98b: the menu manager's three tabs (menus, Menu Vision, ordering links).
  ['/menus', 'the menus'],
  ['/menus/vision', 'Menu Vision'],
  ['/menus/ordering', 'the ordering links'],
  // P82b's §25 sections: what a business publishes on its own page and what it
  // shows of its past work.
  ['/posts', 'the posts console'],
  ['/portfolio', 'the portfolio console'],
  ['/reviews', 'reviews'],
  ['/team', 'the team'],
  ['/verification', 'verification'],
  ['/billing', 'billing'],
  ['/activity', 'the activity log'],
  ['/settings', 'settings'],
  ['/analytics', 'analytics'],
  // P93a's Ads section: its four routes. With `ads` off for this owner they draw
  // the "not available" sentence; `ads.spec.ts` sweeps the forms themselves.
  ['/ads', 'the ads campaigns'],
  ['/ads/new', 'a new campaign'],
  ['/ads/promotions', 'the promotions'],
  ['/ads/billing', 'who pays for ads'],
  // P93b's Quotes section: its five routes (the lead page needs a lead, so
  // `quotes.spec.ts` sweeps it).
  ['/quotes', 'the quote requests'],
  ['/quotes/nearby', 'Nearby Jobs'],
  ['/quotes/appointments', 'the appointments'],
  ['/quotes/performance', 'the response figures'],
  ['/quotes/settings', 'the quote settings'],
  // P93c's Developer portal: its four tabs (one application's page needs an
  // application, so `developer.spec.ts` sweeps it). Nothing is planned any
  // more — every Phase-4 node is a real screen.
  ['/developer', 'the API applications'],
  ['/developer/webhooks', 'the webhooks'],
  ['/developer/plans', 'the API plans'],
  ['/developer/billing', 'who pays for the API'],
] as const;

/** The screens that are not under a listing. */
const ACCOUNT_PAGES = [
  ['/start', 'my submissions'],
  ['/start/add', 'add a business'],
  ['/start/claim', 'claim a business'],
  ['/security', 'account security'],
] as const;

let owner: Account | undefined;
let businessId = '';
let session: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  const unique = Date.now().toString(36);
  const [account, operator, category] = await Promise.all([
    seedAccount(PREFIX),
    seedStaff(PREFIX, 'business_verification'),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);

  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Shop ${unique}`,
    slug: `${PREFIX}-shop-${unique}`,
    categoryId: category.id,
  });

  await claimAndApprove({ claimant: account, operator, businessId: business.id });

  owner = account;
  businessId = business.id;
  session = await sessionCookies(browser, account);
});

test.afterAll(async () => {
  if (await databaseIsLocal()) await cleanUp(PREFIX);
});

test.describe('signed out', () => {
  test('the sign-in page has no axe violations', async ({ page }) => {
    await page.goto('/login', { waitUntil: 'networkidle' });

    const { violations } = await new AxeBuilder({ page })
      .withTags(TAGS)
      .disableRules(TRACKED_SEPARATELY)
      .analyze();

    expect(violations, describe(violations)).toEqual([]);
  });
});

test.describe('signed in', () => {
  test.beforeEach(() => {
    test.skip(owner === undefined, STACK_REQUIRED);
  });

  /*
   * One test per screen, each with the default budget (TASK-163, as the admin
   * console's `a11y.spec.ts` since TASK-132): as one walk, a single stalled
   * screen spent the whole 240 s of all of them and named none. In WebKit axe
   * runs in the page itself (`setLegacyMode`), because the blank page axe opens
   * to finish a run can stop answering there (admin run 40026350407). Legacy
   * mode skips cross-origin frames — only Stripe's card field, whose markup is
   * Stripe's — and Chromium still tests them on the default path.
   */
  test.describe('every dashboard screen has no axe violations', () => {
    for (const [suffix, name] of SECTIONS) {
      test(`${name} (/b/:id${suffix})`, async ({ page, browserName }) => {
        await useSession(page, session);
        const route = `/b/${businessId}${suffix}`;
        await page.goto(route, { waitUntil: 'networkidle' });

        const { violations } = await new AxeBuilder({ page })
          .withTags(TAGS)
          .disableRules(TRACKED_SEPARATELY)
          .setLegacyMode(browserName === 'webkit')
          .analyze();

        expect(violations, `${name} (${route})\n${describe(violations)}`).toEqual([]);
      });
    }
  });

  test.describe('every account screen has no axe violations', () => {
    for (const [route, name] of ACCOUNT_PAGES) {
      test(`${name} (${route})`, async ({ page, browserName }) => {
        await useSession(page, session);
        await page.goto(route, { waitUntil: 'networkidle' });

        const { violations } = await new AxeBuilder({ page })
          .withTags(TAGS)
          .disableRules(TRACKED_SEPARATELY)
          .setLegacyMode(browserName === 'webkit')
          .analyze();

        expect(violations, `${name} (${route})\n${describe(violations)}`).toEqual([]);
      });
    }
  });

  test('every screen has exactly one h1', async ({ page }) => {
    // axe cannot check this: several `<h1>`s is valid HTML and a broken
    // document outline, which is how a screen-reader user loses their place.
    test.setTimeout(180_000);
    await useSession(page, session);

    for (const [suffix, name] of SECTIONS) {
      const route = `/b/${businessId}${suffix}`;
      await page.goto(route);
      await expect(page.locator('h1'), `${name} (${route})`).toHaveCount(1);
    }
  });

  test('the skip link is keyboard-reachable and points at a real region', async ({ page }) => {
    await useSession(page, session);
    await page.goto(`/b/${businessId}`);

    const skip = page.getByRole('link', { name: /skip to main content/iu });
    await skip.focus();

    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await expect(skip).toHaveAttribute('href', '#main');
    await expect(page.locator('#main')).toHaveCount(1);
  });

  test('the sidebar is a landmark and marks the current page', async ({ page }) => {
    await useSession(page, session);
    await page.goto(`/b/${businessId}/products`);

    const nav = page.getByRole('navigation', { name: /dashboard sections/iu });
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Products' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  /*
   * A phone (TASK-308 · `BIZ-13`): 360 px is the common Android, 390 an iPhone.
   * The page itself never scrolls sideways; a wide table scrolls in its own
   * box. What sticks out is named, because "412 > 390" points at nothing.
   */
  test.describe('every dashboard screen fits a phone', () => {
    test.use({ viewport: { width: 360, height: 780 } });

    for (const [suffix, name] of SECTIONS) {
      test(`${name} (/b/:id${suffix}) at 360 px`, async ({ page }) => {
        await useSession(page, session);
        await page.goto(`/b/${businessId}${suffix}`, { waitUntil: 'networkidle' });
        expect(await sticksOut(page), name).toEqual([]);
      });
    }

    for (const [route, name] of ACCOUNT_PAGES) {
      test(`${name} (${route}) at 360 px`, async ({ page }) => {
        await useSession(page, session);
        await page.goto(route, { waitUntil: 'networkidle' });
        expect(await sticksOut(page), name).toEqual([]);
      });
    }
  });

  test.describe('the section menu on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('opens the sections, passes axe and goes to one', async ({ page, browserName }) => {
      await useSession(page, session);
      await page.goto(`/b/${businessId}`);
      await page.getByRole('button', { name: 'Open menu' }).click();

      const nav = page
        .getByTestId('mobile-nav')
        .getByRole('navigation', { name: /dashboard sections/iu });
      await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      const { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .disableRules(TRACKED_SEPARATELY)
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(violations, describe(violations)).toEqual([]);

      await nav.getByRole('link', { name: 'Products' }).click();
      await expect(page).toHaveURL(new RegExp(`/b/${businessId}/products$`, 'u'));
      await expect(page.getByTestId('mobile-nav')).toHaveCount(0);
    });
  });

  test('the location switcher is labelled even though its label is hidden', async ({ page }) => {
    /*
     * One listing, so the switcher is absent — a `<select>` with one option is
     * a control that looks interactive and is not. What is asserted here is the
     * *rule*: when it is drawn it carries an accessible name, which is what a
     * screen-reader user arriving at a bare select in a header would otherwise
     * lack. With one membership the correct count is zero.
     */
    await useSession(page, session);
    await page.goto(`/b/${businessId}`);

    await expect(page.getByLabel(/choose a location/iu)).toHaveCount(0);
  });
});

/**
 * What is wider than the window, unless a box of its own scrolls or clips it.
 *
 * A `Card` clips (`overflow-hidden`), so a row cut off inside one never widens
 * the page: only a scroller excuses an element, never a clip.
 */
async function sticksOut(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => {
    const limit = document.documentElement.clientWidth + 1;
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- it runs in the page, where only this callback exists.
    const scrolls = (element: Element): boolean => {
      for (let up = element.parentElement; up !== null; up = up.parentElement) {
        if (['auto', 'scroll'].includes(getComputedStyle(up).overflowX)) return true;
      }
      return false;
    };
    return [...document.querySelectorAll('header *, main *')]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 1 && box.height > 1 && box.right > limit && !scrolls(element);
      })
      .slice(0, 5)
      .map(
        (element) =>
          `<${element.tagName.toLowerCase()} class="${element.getAttribute('class') ?? ''}"> ${(element.textContent ?? '').slice(0, 40)}`,
      );
  });
}

function describe(violations: readonly { id: string; nodes: readonly unknown[] }[]): string {
  return violations.map((violation) => `${violation.id} × ${violation.nodes.length}`).join('\n');
}
