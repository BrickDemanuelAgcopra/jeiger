import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, hydrated, registerThroughForm } from './support/api';
import { DATABASE_REQUIRED, cleanUpAccounts, databaseIsLocal } from './support/fixtures';
/* oxlint-disable no-await-in-loop -- each theme is walked on the *same* page
   object, so the awaits are sequential by necessity. */

/**
 * TASK-117c · feature map §0, §5: **the consumer shell is the design's
 * `AppHeader`**, checked on `/` signed out and signed in, in both themes, with
 * axe, at a desktop width and at the design's mobile width (390).
 *
 * axe runs with the same WCAG A/AA tags as `a11y.spec.ts` and the same one rule
 * tracked there rather than here (`color-contrast`: the light theme's ember
 * pair, PRD §12). Each state is screenshotted into the test's output folder —
 * the proof the task's acceptance asks for.
 *
 * The theme is set the way a visitor sets it — a stored choice, which is what
 * the header's toggle writes and `ThemeScript` reads back before first paint.
 * The OS preference decides nothing since TASK-117s: a first visit is dark.
 */

const PREFIX = 'p117c';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const TRACKED_SEPARATELY = ['color-contrast'];

test.describe.configure({ timeout: 180_000 });

async function expectNoAxeViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(TRACKED_SEPARATELY)
    .analyze();
  expect(
    violations,
    violations
      .map(
        (violation) =>
          `${violation.id} (${violation.impact}): ${violation.help}\n` +
          violation.nodes.map((node) => `    ${node.html}`).join('\n'),
      )
      .join('\n'),
  ).toEqual([]);
}

/** What `ThemeScript` resolved: the stored choice, else dark (TASK-117s). */
async function resolvedTheme(page: Page): Promise<'dark' | 'light' | null> {
  return page.evaluate(() => {
    const chosen = document.documentElement.getAttribute('data-theme');
    return chosen === 'dark' || chosen === 'light' ? chosen : null;
  });
}

/** Store a theme the way the toggle does, then load `/` with it. */
async function openHomeIn(page: Page, scheme: 'dark' | 'light'): Promise<void> {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.evaluate((value) => localStorage.setItem('jg-theme', value), scheme);
  await page.goto('/', { waitUntil: 'networkidle' });
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test.describe('the consumer header, signed out', () => {
  for (const scheme of ['dark', 'light'] as const) {
    test(`on / in the ${scheme} theme: the AppHeader with no axe violations`, async ({ page }) => {
      await openHomeIn(page, scheme);

      const header = page.locator('header[data-slot="app-header"]');
      await expect(header).toBeVisible();
      await expect(header.getByRole('navigation', { name: 'Primary' })).toBeVisible();
      await expect(header.getByRole('searchbox', { name: 'Search' })).toBeVisible();
      await expect(header.getByRole('link', { name: 'Sign in' })).toBeVisible();
      await expect(header.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(await resolvedTheme(page)).toBe(scheme);

      await expectNoAxeViolations(page);
      await shoot(page, `signed-out-${scheme}`);
    });
  }

  test('a first visit is dark, whatever the OS prefers (TASK-117s)', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/', { waitUntil: 'networkidle' });
    expect(await resolvedTheme(page)).toBe('dark');
    await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
  });

  test('the theme toggle flips the page and the choice survives a reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await hydrated(page, 'header[data-slot="app-header"]');

    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await resolvedTheme(page)).toBe('light');
  });

  test('searching from the header lands on the search page with the words', async ({ page }) => {
    await page.goto('/');
    const field = page.getByRole('searchbox', { name: 'Search' });
    await field.fill('tea');
    await field.press('Enter');
    await expect(page).toHaveURL(/\/search\?q=tea/u);
  });

  test('at 390 wide: no sideways scroll, the nav wraps below, search is an icon', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/', { waitUntil: 'networkidle' });

    const header = page.locator('header[data-slot="app-header"]');
    await expect(header.getByRole('searchbox', { name: 'Search' })).toBeHidden();
    await expect(header.getByRole('link', { name: 'Search' })).toHaveAttribute('href', '/search');
    await expect(header.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);

    await expectNoAxeViolations(page);
    await shoot(page, 'signed-out-mobile');
  });
});

test.describe('the consumer header, signed in', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpAccounts(PREFIX);
  });

  test('on / in both themes: inboxes, no Date Mode, the account menu — and no axe violations', async ({
    page,
  }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX} ${Date.now().toString(36)}` };
    await registerThroughForm(page, account);

    for (const scheme of ['dark', 'light'] as const) {
      await openHomeIn(page, scheme);
      const header = page.locator('header[data-slot="app-header"]');

      // TASK-249: Events moved to the footer's Explore row; the header holds the catalogue.
      await expect(header.getByRole('link', { name: 'Events' })).toHaveCount(0);
      await expect(
        page.locator('[data-slot="footer-explore"]').getByRole('link', { name: 'Events' }),
      ).toHaveAttribute('href', '/events');
      await expect(header.getByRole('link', { name: 'Notifications' })).toHaveAttribute(
        'href',
        '/notifications',
      );
      await expect(header.getByRole('link', { name: 'Messages' })).toHaveAttribute(
        'href',
        '/messages',
      );
      // TASK-250 (q1477): no Date Mode switch or set-up link, and no Create event.
      await expect(header.getByRole('link', { name: 'Set up Date Mode' })).toHaveCount(0);
      await expect(header.getByRole('switch', { name: 'Date Mode' })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Create event', exact: true })).toHaveCount(0);
      expect(await resolvedTheme(page)).toBe(scheme);

      await expectNoAxeViolations(page);
      await shoot(page, `signed-in-${scheme}`);
    }

    // The account menu holds the personal pages and Sign out, and closes on Escape.
    await hydrated(page, '[data-testid="account-menu"]');
    await page.getByLabel('Account menu').click();
    const menu = page.getByTestId('account-menu');
    await expect(menu.getByRole('link', { name: 'Profile' })).toBeVisible();
    await expect(menu.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expectNoAxeViolations(page);
    await shoot(page, 'signed-in-account-menu');

    await page.keyboard.press('Escape');
    await expect(menu.getByRole('link', { name: 'Profile' })).toBeHidden();

    // A link inside it navigates, and the menu is closed on the next page.
    await page.getByLabel('Account menu').click();
    await menu.getByRole('link', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/settings$/u);
    await expect(menu.getByRole('link', { name: 'Profile' })).toBeHidden();
  });
});
