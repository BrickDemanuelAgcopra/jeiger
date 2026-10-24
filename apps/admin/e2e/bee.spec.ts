/**
 * Dating ▸ Bee/Experiments (TASK-105d · `DATE-7`; ADR-161 §4).
 *
 * 1. **The cohort manager writes `bee_pilot`'s targeting.** With the flag in
 *    `beta` and nobody invited, readiness names the invite list; inviting a
 *    consumer by id puts them in `targeting.cohort` and on the page, the
 *    countries land upper-cased and an empty box removes the restriction
 *    (said on the page), readiness then names the experiment, and taking the
 *    consumer off empties the list again.
 * 2. **The questionnaire CMS.** A draft written with a refused option first
 *    (nothing stored), published (`live`), an edit that drops an option
 *    refused by the service with its own sentence and the row unchanged, then
 *    retired — read-only from then on.
 * 3. **The Read-only Auditor** reads the console and the questionnaire and is
 *    offered no control.
 * 4. **axe** on the console, the questionnaire and a question's page.
 *
 * Needs api-core, its stores and `db:seed`; skips with the commands otherwise.
 * `bee_pilot`'s row is put back exactly as found, and the run's questions are
 * deleted.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  beeQuestionRowOf,
  cleanUpAccounts,
  databaseIsLocal,
  flagRowOf,
  otherLiveExperiments,
  relaxInternalMfa,
  removeBeeQuestions,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  STACK_REQUIRED,
  writeFlagRow,
  type FlagRow,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p105dbee';
const QUESTION = `${PREFIX}_weekend`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let consumer: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let beePilotBefore: FlagRow | undefined;
let beeExperimentLive: readonly string[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await removeBeeQuestions(PREFIX);
  beeExperimentLive = await otherLiveExperiments('bee_pilot', PREFIX);
  await relaxInternalMfa();
  beePilotBefore = await flagRowOf('bee_pilot');
  await writeFlagRow('bee_pilot', { state: 'beta', targeting: {} });
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);
  consumer = await seedConsumer(`${PREFIX}-dana`);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await removeBeeQuestions(PREFIX);
  if (beePilotBefore !== undefined) await writeFlagRow('bee_pilot', beePilotBefore);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

test('the cohort manager writes bee_pilot’s invite list and countries', async ({ page }) => {
  test.skip(admin === undefined || consumer === undefined, STACK_REQUIRED);
  test.setTimeout(120_000);
  const dana = consumer as StaffAccount;
  await useSession(page, adminSession);

  await page.goto('/dating/bee-experiments');
  await expect(page.getByRole('heading', { name: 'Bee/Experiments', level: 1 })).toBeVisible();
  await expect(page.getByTestId('bee-readiness')).toContainText('nobody is invited');

  const invite = page.getByRole('form', { name: 'Invite people' });
  await invite.getByLabel('Account ids', { exact: true }).fill(dana.userId);
  await invite.getByRole('button', { name: 'Invite' }).click();
  await expect(invite.getByText('Invited. 1 on the list now.')).toBeVisible();
  await expect
    .poll(async () => (await flagRowOf('bee_pilot')).targeting['cohort'])
    .toEqual([dana.userId]);
  // Registration gives the account its profile row (TASK-125, PRD §12 q678), so
  // the list names it by its display name rather than its id.
  await expect(page.getByRole('table', { name: /^Invited/u })).toContainText(dana.displayName);

  const countries = page.getByRole('form', { name: 'Pilot countries' });
  await countries.getByLabel('Countries', { exact: true }).fill('us, gb');
  await countries.getByRole('button', { name: 'Save countries' }).click();
  await expect(countries.getByText('Saved.')).toBeVisible();
  await expect
    .poll(async () => (await flagRowOf('bee_pilot')).targeting['countries'])
    .toEqual(['US', 'GB']);

  await countries.getByLabel('Countries', { exact: true }).fill('');
  await countries.getByRole('button', { name: 'Save countries' }).click();
  await expect
    .poll(async () => (await flagRowOf('bee_pilot')).targeting['countries'] ?? [])
    .toEqual([]);
  await expect(page.getByText('any (no restriction)').first()).toBeVisible();

  // Invited now, so readiness moves on to the experiment.
  if (beeExperimentLive.length === 0) {
    await expect(page.getByTestId('bee-readiness')).toContainText('no experiment is running');
  }

  await page.getByRole('button', { name: `Take ${dana.displayName} off the list` }).click();
  await expect(page.getByText('Nobody is invited.', { exact: true })).toBeVisible();
  await expect(page.getByTestId('bee-readiness')).toContainText('nobody is invited');
  await expect
    .poll(async () => (await flagRowOf('bee_pilot')).targeting['cohort'] ?? [])
    .toEqual([]);
});

test('a question is written, published, refused an option removal and retired', async ({
  page,
}) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  test.setTimeout(120_000);
  await useSession(page, adminSession);
  await page.goto('/dating/bee-experiments/questions');

  const draft = page.getByRole('form', { name: 'New question' });
  await draft.getByLabel('Key', { exact: true }).fill(QUESTION);
  await draft.getByLabel('Question (English)', { exact: true }).fill('Your ideal weekend?');
  await draft.getByLabel('Question (Spanish)', { exact: true }).fill('¿Tu fin de semana ideal?');
  // An option with no key on line 2 is named by its line, and nothing is stored.
  await draft
    .getByLabel('Options', { exact: true })
    .fill('outdoors | Outdoors | Al aire libre\n | At home');
  await draft.getByRole('button', { name: 'Save draft' }).click();
  await expect(draft.getByRole('alert').filter({ hasText: /^Line 2/u })).toBeVisible();
  expect(await beeQuestionRowOf(QUESTION)).toBeNull();

  await draft
    .getByLabel('Options', { exact: true })
    .fill('outdoors | Outdoors | Al aire libre\nhome | At home | En casa');
  await draft.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(new RegExp(`/questions/${QUESTION}\\?done=created`, 'u'));
  expect((await beeQuestionRowOf(QUESTION))?.state).toBe('draft');

  await page.getByRole('button', { name: 'Publish' }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/done=published/u);
  expect((await beeQuestionRowOf(QUESTION))?.state).toBe('live');

  // Live: the kind is fixed, and dropping an option somebody may have picked is refused.
  const edit = page.getByRole('form', { name: `Edit ${QUESTION}` }).filter({ visible: true });
  await expect(edit.getByLabel('Kind', { exact: true })).toHaveCount(0);
  // Still two options, so the schema passes and the service's own rule answers.
  await edit
    .getByLabel('Options', { exact: true })
    .fill(['outdoors | Outdoors | Al aire libre', 'museum | A museum'].join('\n'));
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(edit.getByText(/keeps every option/u)).toBeVisible();
  expect((await beeQuestionRowOf(QUESTION))?.options.map((option) => option.key)).toEqual([
    'outdoors',
    'home',
  ]);

  await page.getByRole('button', { name: 'Retire' }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/done=retired/u);
  expect((await beeQuestionRowOf(QUESTION))?.state).toBe('retired');
  await expect(
    page.getByText('A retired question is read-only.', { exact: false }).filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByRole('form', { name: `Edit ${QUESTION}` })).toHaveCount(0);
});

test('the Read-only Auditor reads Bee and is offered no control', async ({ page }) => {
  test.skip(auditor === undefined, STACK_REQUIRED);
  await useSession(page, auditorSession);
  await page.goto('/dating/bee-experiments');
  await expect(page.getByTestId('bee-readiness')).toBeVisible();
  await expect(page.getByText(/needs permission\.flag\.edit/u)).toBeVisible();
  await expect(page.getByRole('form', { name: 'Invite people' })).toHaveCount(0);

  await page.goto('/dating/bee-experiments/questions');
  await expect(page.getByRole('heading', { name: 'Questions' })).toBeVisible();
  await expect(page.getByText(/needs permission\.catalog\.edit/u)).toBeVisible();
  await expect(page.getByRole('form', { name: 'New question' })).toHaveCount(0);
});

/*
 * One test per screen, and WebKit runs axe in the page itself (`setLegacyMode`):
 * TASK-163, as `a11y.spec.ts` since TASK-132, which says why.
 */
test.describe('Bee’s console passes axe', () => {
  for (const path of [
    '/dating/bee-experiments',
    '/dating/bee-experiments/questions',
    `/dating/bee-experiments/questions/${QUESTION}`,
  ]) {
    test(path, async ({ page, browserName }) => {
      test.skip(admin === undefined, STACK_REQUIRED);
      await useSession(page, adminSession);
      await page.goto(path);
      const results = await new AxeBuilder({ page })
        .withTags(TAGS)
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(results.violations, path).toEqual([]);
    });
  }
});
