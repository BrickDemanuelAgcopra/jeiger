/**
 * System ▸ Experiments (TASK-105d · `FLAG-1`; ADR-160).
 *
 * 1. **The lifecycle through the console, proved where it lands.** A Super
 *    Admin writes a draft on `liked_you_layout` (a refused split first —
 *    nothing stored), starts it, and a consumer's own
 *    `GET /experiments/assignments` then answers the arm; the who-is-in lookup
 *    says the same; the traffic edited to 0 empties the arm (lookup: the
 *    traffic gate); pause and conclude-with-a-winner land on the stored row.
 * 2. **A draft is deleted**, and the row is gone.
 * 3. **The Read-only Auditor** reads every panel and is offered no control.
 * 4. **axe** on the list and an experiment's page.
 *
 * Needs api-core, its stores and `db:seed`; skips with the commands otherwise.
 * `liked_you` is set enabled for the run and put back as found; the run's
 * experiments are deleted (their audit rows stay — `admin_audit` is
 * append-only).
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  API_BASE_URL,
  accessTokenFor,
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  experimentRowOf,
  flagRowOf,
  otherLiveExperiments,
  relaxInternalMfa,
  removeExperiments,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  STACK_REQUIRED,
  writeFlagRow,
  type FlagRow,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p105dexp';
const KEY = `${PREFIX}_layout`;
const SCRAP = `${PREFIX}_scrap`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let consumer: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let likedYouBefore: FlagRow | undefined;
let surfaceTaken: readonly string[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await removeExperiments(PREFIX);
  surfaceTaken = await otherLiveExperiments('liked_you_layout', PREFIX);
  await relaxInternalMfa();
  likedYouBefore = await flagRowOf('liked_you');
  await writeFlagRow('liked_you', { state: 'enabled', targeting: {} });
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);
  consumer = await seedConsumer(`${PREFIX}-cara`);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await removeExperiments(PREFIX);
  if (likedYouBefore !== undefined) await writeFlagRow('liked_you', likedYouBefore);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

/** The consumer's own answer from the public route the apps read. */
async function armOf(account: StaffAccount): Promise<string | null | undefined> {
  const response = await fetch(`${API_BASE_URL}/experiments/assignments?platform=web`, {
    headers: { Authorization: `Bearer ${await accessTokenFor(account)}` },
  });
  const body = (await response.json()) as { assignments?: Record<string, string | null> };
  return body.assignments?.['liked_you_layout'];
}

test('an experiment written, started, narrowed, paused and concluded in the console', async ({
  page,
}) => {
  test.skip(admin === undefined || consumer === undefined, STACK_REQUIRED);
  test.skip(
    surfaceTaken.length > 0,
    `liked_you_layout is held locally by ${surfaceTaken.join(', ')}; conclude it first.`,
  );
  test.setTimeout(180_000);
  const cara = consumer as StaffAccount;
  await useSession(page, adminSession);

  await page.goto('/system/experiments');
  await expect(page.getByRole('heading', { name: 'Experiments', level: 1 })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Experiment surfaces' })).toContainText(
    'liked_you_layout',
  );

  const draft = page.getByRole('form', { name: 'New experiment' });
  await draft.getByLabel('Key', { exact: true }).fill(KEY);
  await draft.getByLabel('Surface', { exact: true }).selectOption('liked_you_layout');
  await draft.getByLabel('Name', { exact: true }).fill('Liked You as a list');
  // A split that does not add up is refused on the arms, and nothing is stored.
  await draft.getByLabel('grid (control)', { exact: true }).fill('40');
  await draft.getByLabel('list', { exact: true }).fill('40');
  await draft.getByRole('button', { name: 'Create draft' }).click();
  await expect(draft.getByRole('alert').filter({ hasText: /100%/u }).first()).toBeVisible();
  expect(await experimentRowOf(KEY)).toBeNull();
  // The boxes survived the refusal (P88e).
  await expect(draft.getByLabel('Key', { exact: true })).toHaveValue(KEY);

  await draft.getByLabel('grid (control)', { exact: true }).fill('0');
  await draft.getByLabel('list', { exact: true }).fill('100');
  await draft.getByRole('button', { name: 'Create draft' }).click();
  await expect(page).toHaveURL(new RegExp(`/system/experiments/${KEY}\\?done=created`, 'u'));
  await expect(page.getByText('Created as a draft.').filter({ visible: true })).toBeVisible();
  expect((await experimentRowOf(KEY))?.state).toBe('draft');
  expect(await armOf(cara)).toBeNull();

  await page.getByRole('button', { name: 'Start', exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/done=started/u);
  expect((await experimentRowOf(KEY))?.state).toBe('running');
  await expect.poll(async () => armOf(cara), { timeout: 30_000 }).toBe('list');

  const lookup = page.getByRole('form', { name: 'Who is in' }).filter({ visible: true });
  await lookup.getByLabel('Account id', { exact: true }).fill(cara.userId);
  await lookup.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByTestId('assignment-answer').filter({ visible: true })).toContainText(
    'In the list arm.',
  );

  // Traffic 0: nobody is in, and the lookup names the gate.
  const edit = page.getByRole('form', { name: `Edit ${KEY}` }).filter({ visible: true });
  await expect(edit.locator('input[name^="weight."][type="number"]')).toHaveCount(0);
  await edit.getByLabel('Traffic (%)', { exact: true }).fill('0');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(edit.getByText('Saved.')).toBeVisible();
  expect((await experimentRowOf(KEY))?.trafficPct).toBe(0);
  await expect(page.getByTestId('assignment-answer').filter({ visible: true })).toContainText(
    'outside the traffic share',
  );
  await expect.poll(async () => armOf(cara), { timeout: 30_000 }).toBeNull();

  await page.getByRole('button', { name: 'Pause', exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/done=paused/u);
  expect((await experimentRowOf(KEY))?.state).toBe('paused');

  await page.getByLabel('Winner', { exact: true }).filter({ visible: true }).selectOption('list');
  await page
    .getByRole('button', { name: 'Conclude', exact: true })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveURL(/done=concluded/u);
  const concluded = await experimentRowOf(KEY);
  expect(concluded).toEqual(expect.objectContaining({ state: 'concluded', winner: 'list' }));
  await expect(
    page.getByText('A concluded experiment is a record').filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByRole('form', { name: `Edit ${KEY}` })).toHaveCount(0);
});

test('a draft is deleted, and its row with it', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);
  await page.goto('/system/experiments');

  const draft = page.getByRole('form', { name: 'New experiment' });
  await draft.getByLabel('Key', { exact: true }).fill(SCRAP);
  await draft.getByLabel('Surface', { exact: true }).selectOption('suggest_a_date');
  await draft.getByLabel('Name', { exact: true }).fill('Scrap');
  await draft.getByRole('button', { name: 'Create draft' }).click();
  await expect(page).toHaveURL(new RegExp(`/system/experiments/${SCRAP}\\?done=created`, 'u'));
  expect(await experimentRowOf(SCRAP)).toEqual(
    expect.objectContaining({
      state: 'draft',
      variants: [
        { key: 'shown', weightBps: 5000 },
        { key: 'hidden', weightBps: 5000 },
      ],
    }),
  );

  await page.getByRole('button', { name: 'Delete draft' }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/system\/experiments\?done=deleted/u);
  await expect(page.getByText('The draft was deleted.').filter({ visible: true })).toBeVisible();
  expect(await experimentRowOf(SCRAP)).toBeNull();
});

test('the Read-only Auditor reads the manager and is offered no control', async ({ page }) => {
  test.skip(auditor === undefined, STACK_REQUIRED);
  await useSession(page, auditorSession);
  await page.goto('/system/experiments');
  await expect(page.getByRole('table', { name: 'Experiment surfaces' })).toBeVisible();
  await expect(page.getByText(/needs permission\.flag\.edit/u).first()).toBeVisible();
  await expect(page.getByRole('form', { name: 'New experiment' })).toHaveCount(0);
});

/*
 * One test per screen, and WebKit runs axe in the page itself (`setLegacyMode`):
 * TASK-163, as `a11y.spec.ts` since TASK-132, which says why.
 */
test.describe('the manager passes axe', () => {
  for (const path of ['/system/experiments', `/system/experiments/${KEY}`]) {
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
