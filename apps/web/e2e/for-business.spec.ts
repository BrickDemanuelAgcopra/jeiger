import { expect, test } from '@playwright/test';

/**
 * TASK-252 · PRD §12 q1480 (`AUTH-1`, `BIZ-2`): a merchant reaches business
 * sign-up from the consumer site, signed out, at a desktop width and at a
 * phone's. Before it, nothing on jeiger.com linked to the dashboard's sign-up,
 * to `/biz/add` or to `/biz/claim`.
 *
 * The dashboard's origin is `BUSINESS_SITE_URL`, which `playwright.config.ts`
 * gives the web server (`http://localhost:3002` unless the run sets it), so the
 * two dashboard links are asserted against that value.
 */

/** A box's vertical centre, or NaN when it was not laid out. */
function centre(box: { y: number; height: number } | null): number {
  return box === null ? Number.NaN : box.y + box.height / 2;
}

const BUSINESS = (process.env['BUSINESS_SITE_URL'] ?? 'http://localhost:3002').replace(/\/+$/u, '');

for (const viewport of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'small phone', width: 360, height: 780 },
] as const) {
  test.describe(`a merchant's way in, signed out, at a ${viewport.name} width`, () => {
    // A phone width is emulated as a phone (overlay scrollbars, touch), as the
    // devices a person would use at that width; a desktop scrollbar takes ~15 px.
    test.use({
      viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.width < 640,
      hasTouch: viewport.width < 640,
    });

    test('the home page header has List your business beside Sign in (TASK-252b)', async ({
      page,
    }) => {
      await page.goto('/');
      const header = page.locator('header[data-slot="app-header"]');
      const list = header.getByRole('link', { name: 'List your business', exact: true });
      await expect(list).toBeVisible();
      await expect(header.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
      // One row at a phone's width too: the two buttons share a vertical centre,
      // and the brand's, so neither wrapped onto a second row.
      const [listBox, signInBox, brandBox] = await Promise.all([
        list.boundingBox(),
        header.getByRole('link', { name: 'Sign in', exact: true }).boundingBox(),
        header.getByTestId('brand-home').boundingBox(),
      ]);
      expect(Math.abs(centre(listBox) - centre(signInBox))).toBeLessThan(3);
      expect(Math.abs(centre(listBox) - centre(brandBox))).toBeLessThan(6);
      await list.click();
      await expect(page).toHaveURL(/\/for-business$/u);
    });

    test('the footer links JEIGER for Business and Add a business', async ({ page }) => {
      await page.goto('/support');
      const footer = page.locator('[data-slot="footer-business"]');
      await expect(footer.getByRole('heading', { name: 'For businesses' })).toBeVisible();
      await expect(footer.getByRole('link', { name: 'JEIGER for Business' })).toHaveAttribute(
        'href',
        '/for-business',
      );
      await expect(footer.getByRole('link', { name: 'Add a business' })).toHaveAttribute(
        'href',
        '/biz/add',
      );
    });

    test('/for-business is public and links the dashboard sign-up and sign-in', async ({
      page,
    }) => {
      const response = await page.goto('/for-business');
      expect(response?.status()).toBe(200);
      // Not bounced to sign-in: the page itself rendered.
      await expect(page).toHaveURL(/\/for-business$/u);

      const article = page.locator('[data-slot="for-business-page"]');
      await expect(article.getByRole('heading', { level: 1 })).toHaveText('JEIGER for Business');
      await expect(
        article.getByRole('link', { name: 'Create a business account' }),
      ).toHaveAttribute('href', `${BUSINESS}/signup`);
      await expect(article.getByRole('link', { name: 'Sign in to the dashboard' })).toHaveAttribute(
        'href',
        `${BUSINESS}/login`,
      );
      await expect(article.getByRole('link', { name: 'Add a business' })).toHaveAttribute(
        'href',
        '/biz/add',
      );
    });

    test('/register points a business to /for-business', async ({ page }) => {
      await page.goto('/register');
      await expect(
        page.locator('[data-slot="register-business"]').getByRole('link', {
          name: 'JEIGER for Business',
        }),
      ).toHaveAttribute('href', '/for-business');
    });
  });
}
