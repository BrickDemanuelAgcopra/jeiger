/**
 * TASK-099d · §40 AI ▸ Receptionist/Host (`AIP-1`, `AI-1`) — "Playwright; a11y".
 *
 * The console explains the receptionist's rows and edits them through the one
 * config editor. What this proves is the second half: **a row written in that
 * editor changes what the page resolves** — a language added to
 * `receptionist.languages` that no voice speaks is named as unchoosable, and
 * is shown falling back to English, because the tables are the call's own
 * resolutions rather than a copy of the row. The row is read back from
 * `config` and restored exactly as it was found.
 *
 * The telephony table is asserted against the environment this run's api-core
 * was given: with `RECEPTIONIST_E2E_WEBHOOK_BASE` exported (P99c's dedicated
 * api-core — a made-up SID and an `.invalid` base, never a real credential),
 * the provider is deployed and a number would be bought from it; without it,
 * the page must say no provider can sell one. Both are real answers.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  globalConfigValue,
  receptionistFacts,
  relaxInternalMfa,
  restoreGlobalConfig,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p99dreception';
const PATH = '/ai/receptionist-host';
const WEBHOOK_BASE = process.env['RECEPTIONIST_E2E_WEBHOOK_BASE'];

/* oxlint-disable no-await-in-loop -- one page: each assertion waits on the
   same tab in turn. */

let admin: StaffAccount | undefined;
let session: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  await cleanUpAccounts(PREFIX);
  admin = await seedStaff({ prefix: `${PREFIX}sa`, role: 'super_admin' });
  session = await sessionCookies(browser, admin);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

/** The one config editor, scoped to a key's article. */
async function saveGlobal(page: Page, key: string, value: string): Promise<void> {
  const editor = page
    .locator('article')
    .filter({ has: page.getByRole('heading', { name: key, exact: true }) });
  // The editor is drawn on request (TASK-161).
  await editor.getByRole('button', { name: `Edit ${key}`, exact: true }).click();
  await editor.getByLabel('Scope', { exact: true }).fill('global');
  await editor.getByLabel('Value', { exact: true }).fill(value);
  await expect(editor.getByLabel('Value', { exact: true })).toHaveValue(value);
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByText(/Saved, and recorded/u)).toBeVisible({ timeout: 30_000 });
}

test('explains who can have it, the provider, the catalogue and the model — and names no business', async ({
  page,
}) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  await useSession(page, session);
  await page.goto(PATH);

  await expect(page.getByRole('heading', { level: 1, name: 'Receptionist/Host' })).toBeVisible();
  // P84d's placeholder is gone.
  await expect(page.getByText('Planned in TASK-099')).toHaveCount(0);

  /* ---------------------------------------------------- who can have it */
  const facts = await receptionistFacts();
  const plans = page.getByTestId('receptionist-plans');
  if (facts.grantingPlans.length === 0) {
    await expect(plans).toContainText('No business plan grants it');
  } else {
    for (const name of facts.grantingPlans) await expect(plans).toContainText(name);
  }
  await expect(page.getByTestId('receptionist-switched-on')).toContainText(
    `${facts.switchedOn.toLocaleString('en')} ${facts.switchedOn === 1 ? 'business has' : 'businesses have'}`,
  );

  /* -------------------------------------------------- telephony provider */
  const providers = page.getByTestId('receptionist-providers');
  const twilio = providers
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'twilio' }) });
  await expect(twilio).toHaveCount(1);
  if (WEBHOOK_BASE === undefined) {
    await expect(page.getByTestId('receptionist-preferred')).toContainText(
      'No provider can sell a number here',
    );
  } else {
    await expect(twilio).toContainText(`${WEBHOOK_BASE}/incoming`);
    await expect(page.getByTestId('receptionist-preferred')).toContainText(
      'A new number is bought from twilio',
    );
  }

  /* ------------------------------------------------- voices and phrases */
  const voices = page.getByTestId('receptionist-voices');
  await expect(voices.getByRole('rowheader', { name: 'Warm (warm)' })).toBeVisible();
  await expect(voices.getByText('Polly.Joanna-Neural')).toBeVisible();
  const phrases = page.getByTestId('receptionist-phrases');
  await expect(
    phrases.getByRole('row').filter({ hasText: 'es-US' }).getByRole('cell').first(),
  ).toHaveText('es');

  /* ------------------------------------------------ the model's two prompts */
  await expect(page.getByTestId('prompt-status-receptionist.turn_prompt_key')).toContainText(
    'receptionist.turn',
  );
  await expect(page.getByTestId('prompt-status-receptionist.summary_prompt_key')).toBeVisible();

  /* -------------------------------------------- every row, in the one editor */
  for (const key of [
    'receptionist.telephony_providers',
    'receptionist.languages',
    'receptionist.voices',
    'receptionist.turn_prompt_key',
    'receptionist.phrases',
    'receptionist.host_phrases',
    'receptionist.retention',
    'receptionist.spam',
    'receptionist.call_limits',
  ]) {
    await expect(page.getByRole('heading', { name: key, exact: true }), key).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: 'Calls, every business summed' })).toBeVisible();

  /* ------------------------------------------------------- axe, this page */
  // `color-contrast` is `a11y.spec.ts`' tracked palette row (PRD §12, ADR-035):
  // the one node it fires on here is the shared sidebar's task tag.
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
});

test('a language written in the config editor that no voice speaks is named, and falls back to English', async ({
  page,
}) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  test.setTimeout(120_000);
  await useSession(page, session);

  const key = 'receptionist.languages';
  const before = await globalConfigValue(key);
  const written = JSON.stringify([
    { locale: 'en-US', label: 'English' },
    { locale: 'es-US', label: 'Español' },
    { locale: 'fr-CA', label: 'Français' },
  ]);

  try {
    await page.goto(PATH);
    await expect(page.getByTestId('receptionist-unvoiced')).toHaveCount(0);
    await saveGlobal(page, key, written);
    // The stored row, not the success line.
    expect((await globalConfigValue(key))?.value).toEqual(JSON.parse(written));

    await page.goto(PATH);
    await expect(page.getByTestId('receptionist-unvoiced')).toContainText('No voice speaks fr-CA');
    const french = page
      .getByTestId('receptionist-phrases')
      .getByRole('row')
      .filter({ hasText: 'fr-CA' });
    await expect(french.getByRole('cell').first()).toHaveText('falls back to en');
    await expect(
      page
        .getByTestId('receptionist-voices')
        .getByRole('columnheader', { name: 'Français (fr-CA)' }),
    ).toBeVisible();
  } finally {
    await restoreGlobalConfig(key, before);
  }

  expect(await globalConfigValue(key)).toEqual(before);
  await page.goto(PATH);
  await expect(page.getByTestId('receptionist-unvoiced')).toHaveCount(0);
});
