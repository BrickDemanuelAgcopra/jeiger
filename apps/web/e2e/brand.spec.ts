/**
 * TASK-107g's acceptance: brand-aware rendering (`MON-4`; ADR-011 §2, ADR-170
 * §2).
 *
 * The same build answers on three kinds of hostname, and each draws its own
 * storefront from `GET /brand`:
 *
 * - a brand's **verified** domain — its name in the title and the link home,
 *   its logo and favicon (on the CDN origin), its colours as the `--jeiger-*`
 *   layer the design tokens read first;
 * - a brand without a logo the page may draw — its name in the wordmark;
 * - `localhost` — the core, exactly as before.
 *
 * And the host reaches the API on per-request reads, not only on the cached
 * look: a core account's session cookie, carried to a brand's domain, is
 * refused there by the API's session binding (`/settings` sends to sign-in)
 * while it still works on the core. With `white_label` off a brand's domain is
 * the core.
 *
 * ## Hostnames
 *
 * `*.localhost` resolves to the loopback address in the browser, so the
 * standalone server on :3000 is reached under each brand's name with no hosts
 * file. **Planted:** the brands, their verified domains (a `.localhost` name
 * can publish no TXT challenge) and their theme rows — the consoles' acts
 * (TASK-107e/f). **Real:** the web's forwarding, `GET /brand`, the API's
 * directory and session binding.
 *
 * Needs api-core and its stores; skips with the commands otherwise.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUpAccounts,
  DATABASE_REQUIRED,
  databaseIsLocal,
  flagStateOf,
  plantStorefront,
  restoreFlagState,
  retireStorefronts,
} from './support/fixtures';

const PREFIX = 'p107g';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const PORT = Number(process.env['WEB_E2E_PORT'] ?? 3000);
const CDN = 'http://127.0.0.1:9000/media-public';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** One slug per engine and run, so a cached look from an earlier run is never what is seen. */
function slugFor(project: string, which: 'logo' | 'plain'): string {
  return `${RUN}-${project}-${which}`;
}

function origin(hostname: string): string {
  return `http://${hostname}:${PORT}`;
}

const NORTHWIND = {
  name: 'Northwind Market',
  logo: (slug: string) => `${CDN}/brands/${slug}/logo.svg`,
  favicon: (slug: string) => `${CDN}/brands/${slug}/favicon.png`,
  colours: { brand: '#0b6e4f', 'brand-foreground': '#ffffff' },
};

let previousFlag: string | undefined;

/** WCAG 2.1 A and AA; `color-contrast` is `a11y.spec.ts`'s own tracked test. */
async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

test.describe('brand-aware rendering (TASK-107g)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    const project = test.info().project.name;
    const logo = slugFor(project, 'logo');
    const plain = slugFor(project, 'plain');
    await plantStorefront({
      slug: logo,
      name: 'Northwind',
      hostnames: [`${logo}.localhost`, `${logo}-off.localhost`],
      settings: {
        'site.name': NORTHWIND.name,
        'site.logo_url': NORTHWIND.logo(logo),
        'site.favicon_url': NORTHWIND.favicon(logo),
        'site.brand_colors': NORTHWIND.colours,
      },
    });
    await plantStorefront({
      slug: plain,
      name: 'Harbour',
      hostnames: [`${plain}.localhost`],
      // A logo off the CDN origin: the browser's `img-src` would block it.
      settings: { 'site.name': 'Harbour Club', 'site.logo_url': 'https://elsewhere.invalid/l.svg' },
    });
    previousFlag = await flagStateOf('white_label');
    await restoreFlagState('white_label', 'enabled');
  });

  test.afterAll(async () => {
    if (previousFlag !== undefined) await restoreFlagState('white_label', previousFlag);
    await retireStorefronts(RUN);
    await cleanUpAccounts(PREFIX);
  });

  test("a brand's domain draws its name, logo, favicon and colours", async ({ page }, testInfo) => {
    const slug = slugFor(testInfo.project.name, 'logo');
    await page.goto(`${origin(`${slug}.localhost`)}/login`);

    const home = page.getByRole('link', { name: `${NORTHWIND.name} home` });
    await expect(home).toBeVisible();
    await expect(home.getByTestId('brand-logo')).toHaveAttribute('src', NORTHWIND.logo(slug));
    await expect(home).not.toContainText('JEIGER');
    await expect(page).toHaveTitle(new RegExp(`${NORTHWIND.name}$`, 'u'));
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', NORTHWIND.favicon(slug));

    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-brand', slug);
    // The override layer reaches the Tailwind token a primary button paints with.
    const painted = await page
      .getByRole('button', { name: /^sign in$/iu })
      .evaluate((button) => getComputedStyle(button).backgroundColor);
    expect(painted).toBe('rgb(11, 110, 79)');

    await expectAccessible(page);

    // The consumer shell too, signed out.
    await page.goto(`${origin(`${slug}.localhost`)}/`);
    await expect(page.getByRole('link', { name: `${NORTHWIND.name} home` })).toBeVisible();
    await expectAccessible(page);
  });

  test('a brand without a drawable logo is its name in the wordmark', async ({
    page,
  }, testInfo) => {
    const slug = slugFor(testInfo.project.name, 'plain');
    await page.goto(`${origin(`${slug}.localhost`)}/login`);

    const home = page.getByRole('link', { name: 'Harbour Club home' });
    await expect(home).toContainText('Harbour Club');
    await expect(home.getByTestId('brand-logo')).toHaveCount(0);
    await expect(page).toHaveTitle(/Harbour Club$/u);
    // No colours set: no override, the design system's own brand colour.
    await expect(page.locator('html')).not.toHaveAttribute('style', /--jeiger-/u);
    // No favicon of its own: the core's J mark (TASK-231), never a brand asset.
    const icons = page.locator('link[rel="icon"]');
    await expect(icons).toHaveCount(2);
    await expect(icons.nth(0)).toHaveAttribute('href', /^\/favicon\.ico(?:\?|$)/u);
    await expect(icons.nth(1)).toHaveAttribute('href', /^\/icon\.svg(?:\?|$)/u);
  });

  test('localhost is the core, as before', async ({ page }) => {
    await page.goto('/login');
    const home = page.getByRole('link', { name: 'JEIGER home' });
    await expect(home).toContainText('JEIGER');
    await expect(page.locator('html')).not.toHaveAttribute('data-brand');
    await expect(page.locator('html')).not.toHaveAttribute('style', /--jeiger-/u);
    await expect(page).toHaveTitle(/JEIGER$/u);
  });

  test("a core account's session is refused on a brand's domain, and kept on the core", async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(120_000);
    const slug = slugFor(testInfo.project.name, 'logo');
    const account = { ...freshAccount(), displayName: `${PREFIX} ${Date.now().toString(36)}` };
    await registerThroughForm(page, account);

    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    // The same cookies under the brand's name: what a person who copied them
    // across, or a token replayed against another storefront, would hold.
    const cookies = await context.cookies(origin('localhost'));
    await context.addCookies(
      cookies.map(({ name, value, httpOnly, sameSite }) => ({
        name,
        value,
        httpOnly,
        sameSite,
        url: origin(`${slug}.localhost`),
      })),
    );
    // Refused by the API, `/settings` sends to sign-in; the proxy, which checks
    // only that a cookie is present, then sends `/login` home.
    await page.goto(`${origin(`${slug}.localhost`)}/settings`);
    await page.waitForURL((url) => url.pathname === '/');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: `${NORTHWIND.name} home` })).toBeVisible();

    // And still the core's on the core.
    await page.goto(`${origin('localhost')}/settings`);
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  });

  test("with white_label off a brand's domain is the core", async ({ page }, testInfo) => {
    const slug = slugFor(testInfo.project.name, 'logo');
    await restoreFlagState('white_label', 'disabled');
    try {
      // A hostname this run never drew, so no cached look answers for it.
      await page.goto(`${origin(`${slug}-off.localhost`)}/login`);
      await expect(page.getByRole('link', { name: 'JEIGER home' })).toBeVisible();
      await expect(page.locator('html')).not.toHaveAttribute('data-brand');
    } finally {
      await restoreFlagState('white_label', 'enabled');
    }
  });
});
