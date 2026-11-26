/**
 * Events ▸ Tournament Rulesets and ▸ Tournaments (TASK-244f · `TRN-1`, `TRN-2`;
 * PDD §8.14, PRD §12 q1353).
 *
 * The acceptance: **an admin publishes ruleset v2 and an already-published
 * tournament keeps v1.**
 *
 * 1. **v1, drafted in the console from the preset.** A Super Admin opens the
 *    new-draft form (drawn from the pickleball schema, filled from the USAP
 *    2026 preset), is refused a key the API would refuse — named on its box,
 *    nothing stored —, creates a draft under a run-unique key and publishes it.
 *    The stored row is published with exactly the preset's settings.
 * 2. **A tournament published under v1**, through the organizer's real routes
 *    (`POST /tournaments` naming v1, a division, publish): its stored snapshot
 *    is v1's settings. v1 is then retired through the admin API, so the run's
 *    key is never the sport's newest published ruleset for longer than this.
 * 3. **v2, made and published in the console.** "New version" from v1 lands on
 *    a v2 draft; Points to win is changed to 15 and saved; v2 is published
 *    (stored: published, 15), then retired from the console. The tournament's
 *    stored snapshot still says 11 and still names v1, and its console page
 *    shows `<key> v1` and Points to win 11 under its frozen settings.
 * 4. **The Read-only Auditor** reads both pages and is offered no control.
 * 5. **axe** on the four pages.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise. The
 * organizer's flags (`tournaments`, `tournaments_pickleball`) and plan cells are
 * set for the run and put back as found. The run's rulesets (retired) and its
 * tournament stay in the local database under its prefix: a published ruleset
 * is frozen by trigger and `tournament_audit` is append-only (the TASK-106f
 * rule for append-only children).
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  API_BASE_URL,
  accessTokenFor,
  allowTournamentOrganizer,
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  restoreTournamentOrganizer,
  rulesetRowsByKey,
  seedConsumer,
  seedStaff,
  STACK_REQUIRED,
  tournamentSnapshotOf,
  type StaffAccount,
  type TournamentOrganizerRestore,
} from './support/fixtures';

const PREFIX = 'p244ftrn';
const RUN = Date.now().toString(36);
const KEY = `p244f_${RUN}`;
const NAME = `P244f rules ${RUN}`;
const TITLE = `${PREFIX} Open ${RUN}`;
const RULESETS = '/events/tournament-rulesets';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** The USA Pickleball 2026 preset, as `PICKLEBALL_USAP_2026_PRESET` states it. */
const PRESET = {
  sport: 'pickleball',
  scoring: 'side_out',
  gamesPerMatch: 3,
  finalGamesPerMatch: null,
  pointsToWin: 11,
  winBy: 2,
  pointCap: null,
  formats: ['round_robin', 'single_elimination', 'pools_knockout'],
  entryKinds: ['singles', 'doubles'],
  tiebreakOrder: ['matches_won', 'head_to_head', 'game_ratio', 'point_ratio', 'lot'],
  matchMinutes: 25,
};

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let organizer: StaffAccount | undefined;
let restore: TournamentOrganizerRestore | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let v1Id = '';
let v2Id = '';
let tournamentId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);
  // Promoted before its first sign-in: the audience is a claim on the access token.
  organizer = await seedConsumer(`${PREFIX}-organizer`);
  restore = await allowTournamentOrganizer(organizer.userId);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  // Never leave the run's key as a published pickleball ruleset another spec could be given.
  for (const row of await rulesetRowsByKey(KEY)) {
    // oxlint-disable-next-line no-await-in-loop -- a run's two versions, in order
    if (row.status === 'published') await adminPost(`/admin/tournament-rulesets/${row.id}/retire`);
  }
  if (restore !== undefined && organizer !== undefined) {
    await restoreTournamentOrganizer(restore, organizer.userId);
  }
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

async function post(path: string, token: string, body: unknown = {}): Promise<unknown> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  expect(response.ok, `${path} ${String(response.status)}`).toBe(true);
  return response.json();
}

async function adminPost(path: string): Promise<unknown> {
  if (admin === undefined) throw new Error('no admin');
  return post(path, await accessTokenFor(admin));
}

/** The closed-list outcome a redirect lands on — the full sentence, never a substring of another. */
function outcome(page: Page, sentence: string) {
  return page.locator('output').filter({ hasText: sentence }).filter({ visible: true });
}

/** Fill a box and read it back (WebKit can empty a box after `fill()`). */
async function type(page: Page, label: string, value: string): Promise<void> {
  const box = page.getByLabel(label, { exact: true }).filter({ visible: true });
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass();
}

async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    // The shell's tokens, tracked in `a11y.spec.ts`.
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

test('an admin drafts v1 from the preset in the console and publishes it', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  test.setTimeout(180_000);
  await useSession(page, adminSession);

  await page.goto(RULESETS);
  await expect(page.getByRole('heading', { name: 'Tournament rulesets', level: 1 })).toBeVisible();
  const form = page.getByRole('form', { name: 'New ruleset' });
  await expect(form.getByLabel('Points to win', { exact: true })).toHaveValue('11');

  await type(page, 'Key', 'Not A Key');
  await type(page, 'Name', NAME);
  await form.getByRole('button', { name: 'Create draft' }).click();
  await expect(
    form.getByText(
      'Lower-case letters, digits and underscores, 2 to 64 — e.g. pickleball_local_rally.',
      { exact: true },
    ),
  ).toBeVisible();
  expect(await rulesetRowsByKey('Not A Key')).toEqual([]);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue(NAME);

  await type(page, 'Key', KEY);
  await form.getByRole('button', { name: 'Create draft' }).click();
  await expect(outcome(page, 'Created as a draft. Edit it below, then publish it.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole('heading', { name: `${KEY} v1`, level: 1 })).toBeVisible();
  const [draft] = await rulesetRowsByKey(KEY);
  expect(draft).toMatchObject({ version: 1, status: 'draft', settings: PRESET });
  v1Id = draft!.id;

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(
    outcome(
      page,
      'Published. This version is now immutable; tournaments published from now on may take it.',
    ),
  ).toBeVisible({ timeout: 30_000 });
  expect(await rulesetRowsByKey(KEY)).toMatchObject([{ id: v1Id, status: 'published' }]);
  // A published version draws no editor and no Publish.
  await expect(page.getByRole('form', { name: `Edit ${KEY} v1` })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
});

test('a tournament published under v1 freezes v1’s settings', async () => {
  test.skip(admin === undefined || organizer === undefined, STACK_REQUIRED);
  expect(v1Id).not.toBe('');
  const token = await accessTokenFor(organizer!);
  const start = Date.now() + 5 * 86_400_000;
  const created = (await post('/tournaments', token, {
    sport: 'pickleball',
    title: TITLE,
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + 8 * 3_600_000).toISOString(),
    rulesetId: v1Id,
  })) as { id: string };
  tournamentId = created.id;
  await post(`/tournaments/${tournamentId}/divisions`, token, {
    name: 'Open doubles',
    entryKind: 'doubles',
    format: 'single_elimination',
    capacity: 8,
  });
  await post(`/tournaments/${tournamentId}/publish`, token);

  expect(await tournamentSnapshotOf(tournamentId)).toEqual({
    status: 'published',
    rulesetId: v1Id,
    snapshot: PRESET,
  });

  // The run's key leaves the pickleball pool at once; the tournament keeps its copy.
  await adminPost(`/admin/tournament-rulesets/${v1Id}/retire`);
  expect(await rulesetRowsByKey(KEY)).toMatchObject([{ id: v1Id, status: 'retired' }]);
});

test('an admin publishes v2 and the published tournament keeps v1', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  test.setTimeout(180_000);
  expect(tournamentId).not.toBe('');
  await useSession(page, adminSession);

  await page.goto(`${RULESETS}/${v1Id}`);
  await expect(page.getByRole('heading', { name: `${KEY} v1`, level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New version', exact: true }).click();
  await expect(
    outcome(page, 'A new draft version, copied from the one you came from.'),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: `${KEY} v2`, level: 1 })).toBeVisible();
  const rows = await rulesetRowsByKey(KEY);
  expect(rows).toMatchObject([
    { version: 1, status: 'retired' },
    { version: 2, status: 'draft', settings: PRESET },
  ]);
  v2Id = rows[1]!.id;

  const editor = page.getByRole('form', { name: `Edit ${KEY} v2` });
  const points = editor.getByLabel('Points to win', { exact: true });
  await expect(async () => {
    await points.fill('15');
    await expect(points).toHaveValue('15');
  }).toPass();
  await editor.getByRole('button', { name: 'Save draft' }).click();
  await expect
    .poll(async () => (await rulesetRowsByKey(KEY))[1]?.settings['pointsToWin'], {
      timeout: 30_000,
    })
    .toBe(15);

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(
    outcome(
      page,
      'Published. This version is now immutable; tournaments published from now on may take it.',
    ),
  ).toBeVisible({ timeout: 30_000 });
  expect((await rulesetRowsByKey(KEY))[1]).toMatchObject({
    id: v2Id,
    status: 'published',
    settings: { ...PRESET, pointsToWin: 15 },
  });

  // The acceptance: the tournament published under v1 still holds v1, as stored…
  expect(await tournamentSnapshotOf(tournamentId)).toEqual({
    status: 'published',
    rulesetId: v1Id,
    snapshot: PRESET,
  });

  // …and as its console page shows it.
  await page.goto(`/events/tournaments/${tournamentId}`);
  await expect(page.getByRole('heading', { name: TITLE, level: 1 })).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Ruleset version' })
      .getByRole('link', { name: `${KEY} v1`, exact: true }),
  ).toBeVisible();
  const frozen = page.getByRole('region', { name: 'Frozen settings' });
  await expect(
    frozen
      .locator('div.contents')
      .filter({ has: page.locator('dt', { hasText: /^Points to win$/u }) })
      .locator('dd'),
  ).toHaveText('11');

  // v2 leaves the pool too: retired from the console.
  await page.goto(`${RULESETS}/${v2Id}`);
  await page.getByRole('button', { name: 'Retire', exact: true }).click();
  await expect(
    outcome(
      page,
      'Retired. No new tournament may take this version; tournaments that took it keep it.',
    ),
  ).toBeVisible({ timeout: 30_000 });
  expect((await rulesetRowsByKey(KEY))[1]).toMatchObject({ id: v2Id, status: 'retired' });

  // The list finds the tournament under its status.
  await page.goto('/events/tournaments?status=published');
  await expect(page.getByRole('link', { name: TITLE, exact: true })).toBeVisible();
});

test('the Read-only Auditor reads both consoles and is offered no control', async ({ page }) => {
  test.skip(auditor === undefined || v1Id === '', STACK_REQUIRED);
  await useSession(page, auditorSession);

  await page.goto(RULESETS);
  await expect(page.getByRole('link', { name: `${KEY} version 1`, exact: true })).toBeVisible();
  await expect(page.getByRole('form', { name: 'New ruleset' })).toHaveCount(0);
  await expect(
    page.getByText(/^Writing a ruleset needs permission\.tournament\.rulesets/u),
  ).toBeVisible();

  await page.goto(`${RULESETS}/${v1Id}`);
  await expect(page.getByRole('heading', { name: `${KEY} v1`, level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New version', exact: true })).toHaveCount(0);

  await page.goto(`/events/tournaments/${tournamentId}`);
  await expect(page.getByRole('heading', { name: TITLE, level: 1 })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Waive the fee bill' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Cancel the tournament' })).toHaveCount(0);
});

test('the tournament consoles pass axe', async ({ page }) => {
  test.skip(admin === undefined || v1Id === '', STACK_REQUIRED);
  test.setTimeout(120_000);
  await useSession(page, adminSession);
  for (const path of [
    RULESETS,
    `${RULESETS}/${v1Id}`,
    '/events/tournaments',
    `/events/tournaments/${tournamentId}`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await page.goto(path);
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await expectAccessible(page);
  }
});

test('an admin cancels the tournament with a reason (PRD §12 q1371)', async ({ page }) => {
  test.skip(admin === undefined || tournamentId === '', STACK_REQUIRED);
  await useSession(page, adminSession);
  await page.goto(`/events/tournaments/${tournamentId}`);
  const form = page.getByRole('form', { name: 'Cancel the tournament' });

  // No reason: refused on the box, nothing stored.
  await form.getByRole('button', { name: 'Cancel the tournament', exact: true }).click();
  await expect(form.getByText('To cancel a tournament, say why.')).toBeVisible();
  expect((await tournamentSnapshotOf(tournamentId))?.status).toBe('published');

  await expect(async () => {
    await form.getByLabel('Why it is cancelled', { exact: true }).fill('Venue closed by the city');
    await expect(form.getByLabel('Why it is cancelled', { exact: true })).toHaveValue(
      'Venue closed by the city',
    );
  }).toPass();
  await form.getByRole('button', { name: 'Cancel the tournament', exact: true }).click();
  await expect(
    outcome(page, 'Cancelled. Every paid entry is being refunded, and the players are told.'),
  ).toBeVisible({ timeout: 30_000 });
  expect((await tournamentSnapshotOf(tournamentId))?.status).toBe('cancelled');
  // A cancelled tournament offers no second cancel.
  await expect(
    page.getByRole('form', { name: 'Cancel the tournament' }).filter({ visible: true }),
  ).toHaveCount(0);
});
