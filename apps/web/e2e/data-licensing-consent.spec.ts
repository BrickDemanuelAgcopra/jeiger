import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  DATABASE_REQUIRED,
  cleanUpAccounts,
  cleanUpDataLicensingConsents,
  clearConfig,
  dataLicensingConsentOf,
  databaseIsLocal,
  forgetDataLicensingConsent,
  globalConfigValue,
  setConfig,
} from './support/fixtures';

/**
 * TASK-106r's consent switch (`MON-3`; PRD §12 q1117), end to end: on
 * `/settings/privacy`, a person who never answered is drawn as the rule says
 * — not counted under `opt_in`, counted under `opt_out` — and turning the
 * switch stores **their own answer** through `PUT /me/data-licensing/consent`,
 * asserted in the stored row. A "no" stays a no when the basis changes.
 *
 * Planted: only the basis (`data_licensing.consent_basis`, an administrator's
 * config row, restored to exactly what was found) and, once, forgetting the
 * answer to reach the never-answered state again. The `data_licensing` flag
 * is left as found: the answer is never gated (the business spec proves a
 * release counts it).
 */

const PREFIX = 'P106R ';
const BASIS = 'data_licensing.consent_basis';

test.describe.configure({ timeout: 180_000, mode: 'serial' });

let basis: unknown;

test.beforeAll(async () => {
  test.skip(!(await apiIsUp()), API_REQUIRED);
  test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  basis = await globalConfigValue(BASIS);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  if (basis === undefined) await clearConfig(BASIS);
  else await setConfig(BASIS, basis);
  await cleanUpDataLicensingConsents(PREFIX);
  await cleanUpAccounts(PREFIX);
});

async function axe(page: Page): Promise<void> {
  // `color-contrast` is P28's palette question, tracked in `a11y.spec.ts`.
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(result.violations).toEqual([]);
}

function consentSwitch(page: Page) {
  return page.getByRole('switch', { name: 'Count my activity in anonymised datasets' });
}

function state(page: Page) {
  return page.getByTestId('data-licensing-consent-state');
}

test('the switch stores the person’s own answer, under either basis', async ({ page }) => {
  await setConfig(BASIS, 'opt_in');
  const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}` };
  await registerThroughForm(page, account);

  await page.goto('/settings');
  await expect(page.getByText('choose whether anonymised counts include you')).toBeVisible();

  // Never answered, under opt_in: not counted, and the page says that is the rule.
  await page.goto('/settings/privacy');
  await expect(
    page.getByRole('heading', { level: 2, name: 'Anonymised data licensing' }),
  ).toBeVisible();
  await expect(consentSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await expect(state(page)).toHaveAttribute('data-state', 'silent_opt_in');
  expect(await dataLicensingConsentOf(account.displayName)).toBeNull();
  await axe(page);

  // Turning it on stores a yes.
  await consentSwitch(page).click();
  await expect(state(page)).toHaveAttribute('data-state', 'said_yes', { timeout: 30_000 });
  await expect(consentSwitch(page)).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => dataLicensingConsentOf(account.displayName)).toEqual({ granted: true });

  // Off again stores a no, and it survives a reload.
  await consentSwitch(page).click();
  await expect(state(page)).toHaveAttribute('data-state', 'said_no', { timeout: 30_000 });
  await expect.poll(() => dataLicensingConsentOf(account.displayName)).toEqual({ granted: false });
  await page.reload();
  await expect(consentSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await expect(state(page)).toHaveAttribute('data-state', 'said_no');

  // Under opt_out a no is still a no…
  await setConfig(BASIS, 'opt_out');
  await page.reload();
  await expect(consentSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await expect(state(page)).toHaveAttribute('data-state', 'said_no');

  // …and somebody who never answered is counted, and told so.
  await forgetDataLicensingConsent(account.displayName);
  await page.reload();
  await expect(consentSwitch(page)).toHaveAttribute('aria-checked', 'true');
  await expect(state(page)).toHaveAttribute('data-state', 'silent_opt_out');
  await axe(page);

  // Turning it off from there is an answer of its own.
  await consentSwitch(page).click();
  await expect(state(page)).toHaveAttribute('data-state', 'said_no', { timeout: 30_000 });
  await expect.poll(() => dataLicensingConsentOf(account.displayName)).toEqual({ granted: false });
});
