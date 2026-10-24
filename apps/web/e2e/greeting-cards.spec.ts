/**
 * Greeting cards, end to end (TASK-176 · `EVT-17`; PRD §12 q1285).
 *
 *  1. Somebody makes a card on `/cards` — an artwork, a colour, a font, an
 *     effect, a message with names — and lands on its page as a draft.
 *  2. They share it and get a link; a visitor with no account opens it and
 *     sees the card, on a page that is `noindex`, sends no referrer and
 *     declares no link preview.
 *  3. Editing the shared card to carry a prohibited term (set for the run) is
 *     refused, and the link still shows what was shared.
 *  4. They end the link; the visitor's page says the card is not available.
 *
 * axe on the composer and the shared page. Fixtures: `greeting_cards`, the
 * `greeting_card.create` cell and `moderation.prohibited_terms`, each restored.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, hydrated, registerThroughForm } from './support/api';
import {
  cleanUpAccounts,
  clearConfig,
  configValue,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  grantConsumerCapability,
  restoreFlagState,
  revokeConsumerCapability,
  setConfig,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p176gc';
const BANNED = `${PREFIX}banned`;
const TERMS = 'moderation.prohibited_terms';

let flagFound = '';
let termsFound: unknown;

test.describe('Greeting cards (TASK-176)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    flagFound = await flagStateOf('greeting_cards');
    await enableFlag('greeting_cards');
    termsFound = await configValue(TERMS);
    await setConfig(TERMS, [BANNED]);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await restoreFlagState('greeting_cards', flagFound);
    if (termsFound === undefined) await clearConfig(TERMS);
    else await setConfig(TERMS, termsFound);
    await revokeConsumerCapability('greeting_card.create');
    await cleanUpAccounts(PREFIX);
  });

  test('make, share, screen an edit, end the link', async ({ browser, page }) => {
    test.setTimeout(240_000);
    const account = freshAccount();
    account.displayName = `${PREFIX} Ben ${account.displayName}`;
    await registerThroughForm(page, account);
    await grantConsumerCapability(
      'greeting_card.create',
      true,
      await userIdByDisplayName(account.displayName),
    );

    /* --- Make a card ------------------------------------------------------ */
    await page.goto('/cards');
    await hydrated(page, 'form[aria-label="Greeting card"]');
    const composer = page.getByRole('form', { name: 'Greeting card' });
    await composer
      .locator('label')
      .filter({ hasText: /^Rocket$/u })
      .click();
    await expect(composer.getByRole('radio', { name: 'Rocket' })).toBeChecked();
    await composer
      .locator('label')
      .filter({ hasText: /^Midnight$/u })
      .click();
    await expect(composer.getByRole('radio', { name: 'Midnight' })).toBeChecked();
    await composer
      .locator('label')
      .filter({ hasText: /^Script$/u })
      .click();
    await expect(composer.getByRole('radio', { name: 'Script' })).toBeChecked();
    await composer
      .locator('label')
      .filter({ hasText: /^Sparkles$/u })
      .click();
    await expect(composer.getByRole('radio', { name: 'Sparkles' })).toBeChecked();
    await composer.getByLabel('To (optional)').fill('Ana');
    await composer.getByLabel('Your message').fill('Happy birthday! See you at the picnic.');
    await composer.getByLabel('From (optional)').fill('Ben');
    await expect(page.getByTestId('greeting-card')).toContainText('Dear Ana,');

    const axeComposer = await new AxeBuilder({ page })
      .include('form[aria-label="Greeting card"]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axeComposer.violations.map((violation) => violation.id)).toEqual([]);

    await composer.getByRole('button', { name: 'Make the card' }).click();
    await page.waitForURL(/\/cards\/[0-9a-f-]{36}$/u);
    await hydrated(page, '[data-testid="greeting-card-share"] button');
    await expect(page.getByText('Only you can see this card until you share it.')).toBeVisible();

    /* --- Share it, and open the link with no account ------------------------- */
    await page.getByRole('button', { name: 'Share — get a link' }).click();
    const link = page.getByRole('textbox', { name: /the card’s link/iu });
    await expect(link).toHaveValue(/\/c\?t=[A-Za-z0-9_-]{43}$/u);
    const shared = new URL(await link.inputValue());
    const path = `${shared.pathname}${shared.search}`;

    const visitorContext = await browser.newContext();
    const visitor = await visitorContext.newPage();
    await visitor.goto(path);
    const card = visitor.getByTestId('greeting-card');
    await expect(card).toContainText('Dear Ana,');
    await expect(card).toContainText('Happy birthday! See you at the picnic.');
    await expect(card).toContainText('— Ben');
    await expect(visitor.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/u);
    await expect(visitor.locator('meta[name="referrer"]')).toHaveAttribute(
      'content',
      'no-referrer',
    );
    await expect(visitor.locator('meta[property^="og:"]')).toHaveCount(0);
    const axeShared = await new AxeBuilder({ page: visitor })
      .include('article')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axeShared.violations.map((violation) => violation.id)).toEqual([]);

    /* --- A shared card is screened again on edit ----------------------------- */
    await page.reload();
    await hydrated(page, 'form[aria-label="Greeting card"]');
    const edit = page.getByRole('form', { name: 'Greeting card' });
    await edit.getByLabel('Your message').fill(`Happy birthday ${BANNED}`);
    await edit.getByRole('button', { name: 'Save the card' }).click();
    await expect(
      edit.getByText('This card can’t be shared as written. Reword it and try again.').first(),
    ).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByTestId('greeting-card')).toContainText(
      'Happy birthday! See you at the picnic.',
    );

    /* --- End the link ------------------------------------------------------- */
    await page.reload();
    await hydrated(page, '[data-testid="greeting-card-share"] button');
    await page.getByRole('button', { name: 'End the link' }).click();
    await expect(
      page.getByText('The link no longer works. Share again for a new one.'),
    ).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByTestId('greeting-card-gone')).toBeVisible();

    await visitorContext.close();
  });
});
