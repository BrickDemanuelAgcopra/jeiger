/**
 * §40's Dating consoles (P74 · TASK-074; `DATE-1`–`DATE-7`, `GEO-3`).
 *
 * 1. **Smoke** — every Dating screen reads its own route and draws what that
 *    route's shape produces (the `community.spec.ts` rule: not merely a title,
 *    which the catch-all draws for a planned node too).
 * 2. **Acceptance: a rule change affects match expiry.** The operator edits
 *    `match.default_expiry_hours` on Matching Rules through the console's
 *    config editor; two daters then like each other through the real API, the
 *    listener makes the match, and `expires_at − created_at` is the new value.
 *    The rule is read when a match is created, so this is exactly the claim the
 *    page makes ("a change applies to the next match").
 * 3. **Decisions and who may take them** — the Travel Mode catalogue (offer,
 *    pause, remove) for a Super Admin, and the Share Date manager's revoke
 *    withheld from Customer Support, which reads Dating but holds neither
 *    `permission.dating.manage` nor `permission.location.edit`.
 *
 * Needs api-core, its stores and `db:seed`; skips with the commands otherwise.
 * Every config row it writes is put back as it found it.
 */

/* oxlint-disable no-await-in-loop -- the smoke walks pages in order. */

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  accessTokenFor,
  apiIsUp,
  cleanUpAccounts,
  cleanUpDating,
  databaseIsLocal,
  globalConfigValue,
  matchBetween,
  relaxInternalMfa,
  restoreGlobalConfig,
  restoreInternalMfa,
  seedCity,
  seedConsumer,
  seedDaters,
  seedStaff,
  STACK_REQUIRED,
  writeConfigEverywhere,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p74dating';
const API = `${process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001'}/api/v1`;
const EXPIRY_KEY = 'match.default_expiry_hours';
const QUOTA_KEY = 'dating.daily_like_quota';

let admin: StaffAccount | undefined;
let support: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let supportSession: readonly Cookie[] = [];
let expiryBefore: { value: unknown } | undefined;
let quotaBefore: { value: unknown } | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  expiryBefore = await globalConfigValue(EXPIRY_KEY);
  quotaBefore = await globalConfigValue(QUOTA_KEY);
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  support = await seedStaff({ prefix: PREFIX, role: 'customer_support' });
  supportSession = await sessionCookies(browser, support);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await restoreGlobalConfig(EXPIRY_KEY, expiryBefore);
  await restoreGlobalConfig(QUOTA_KEY, quotaBefore);
  await cleanUpDating(PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

test.beforeEach(() => {
  test.skip(admin === undefined, STACK_REQUIRED);
});

/** The `<dd>` beside a `<dt>` — a fact the page resolved. */
function fact(page: Page, term: string) {
  return page.locator('dt', { hasText: term }).first().locator('xpath=following-sibling::dd[1]');
}

/** One config key's editor, found by the key's own heading. */
function setting(page: Page, key: string) {
  return page
    .locator('article')
    .filter({ has: page.getByRole('heading', { name: key, exact: true }) });
}

test('every Dating screen reads its route and draws what the route answered', async ({ page }) => {
  await useSession(page, adminSession);

  await page.goto('/dating');
  await expect(page.getByRole('heading', { level: 1, name: 'Dating' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'People Feed' }).first()).toBeVisible();

  const screens: readonly (readonly [string, string, string, string])[] = [
    ['/dating/people-feed', 'People Feed', 'Resets at midnight in', 'dating.daily_like_quota'],
    ['/dating/discover', 'Discover', 'Recommended per day', 'discover.recommended_count'],
    [
      '/dating/matching-rules',
      'Matching Rules',
      'A new match expires after (hours)',
      // P95 moved the chat rows to Social ▸ Messages (PRD §12 q446).
      'match.default_expiry_hours',
    ],
    [
      '/dating/notes-superswipes-spotlights',
      'Notes/SuperSwipes/Spotlights',
      'A Note holds at most (characters)',
      'dating.spotlight_minutes',
    ],
    [
      '/dating/share-date',
      'Share Date',
      'Trusted contacts per link',
      'share_date.expiry_hours_after_end',
    ],
  ];
  for (const [path, title, term, key] of screens) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    // A figure the route resolved, and a key through the one config editor.
    await expect(fact(page, term)).not.toBeEmpty();
    await expect(page.getByRole('heading', { name: key, exact: true })).toBeVisible();
  }

  await page.goto('/dating/liked-you');
  await expect(page.getByRole('heading', { level: 1, name: 'Liked You' })).toBeVisible();
  await expect(page.getByText(/blurred shape/u)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'liked_you', exact: true })).toBeVisible();

  await page.goto('/dating/travel-snooze-incognito');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Travel/Snooze/Incognito' }),
  ).toBeVisible();
  await expect(
    page
      .getByRole('table', { name: 'Travel Mode destinations' })
      .or(page.getByText(/No city is offered/u))
      .first(),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'snooze.durations', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'snooze_mode', exact: true })).toBeVisible();

  await page.goto('/dating/share-date');
  await expect(
    page
      .getByRole('table', { name: /Share Date links/u })
      .or(page.getByText('Nobody has shared a date yet.'))
      .first(),
  ).toBeVisible();

  // Bee and the experiments it runs under (P105d): the console reads its own route.
  await page.goto('/dating/bee-experiments');
  await expect(page.getByTestId('bee-readiness')).toBeVisible();
});

test('a rule changed on Matching Rules is the expiry of the next match', async ({ page }) => {
  test.setTimeout(180_000);
  await useSession(page, adminSession);
  await page.goto('/dating/matching-rules');
  const current = Number(await fact(page, 'A new match expires after (hours)').innerText());
  const hours = current === 30 ? 31 : 30;

  // The operator's edit, through the console's one config editor.
  const editor = setting(page, EXPIRY_KEY);
  await editor.getByRole('button', { name: `Edit ${EXPIRY_KEY}`, exact: true }).click();
  await editor.getByLabel('Scope', { exact: true }).fill('global');
  await editor.getByLabel('Value', { exact: true }).fill(String(hours));
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByText(/Saved, and recorded/u)).toBeVisible({ timeout: 30_000 });

  // The explained view reads it back through `ConfigStore`, as the matcher will.
  await page.reload();
  await expect(fact(page, 'A new match expires after (hours)')).toHaveText(String(hours));

  // Two daters like each other through the real API.
  const alice = await seedConsumer(`${PREFIX}-alice`);
  const ben = await seedConsumer(`${PREFIX}-ben`);
  await seedDaters(PREFIX, [
    { userId: alice.userId, gender: 'woman' },
    { userId: ben.userId, gender: 'man' },
  ]);
  // A like is refused until the quota has a row (P66, q378).
  await writeConfigEverywhere(QUOTA_KEY, 25);

  const like = async (from: StaffAccount, to: StaffAccount): Promise<void> => {
    const response = await fetch(`${API}/me/dating/swipes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${await accessTokenFor(from)}`,
      },
      body: JSON.stringify({ targetId: to.userId, action: 'like' }),
      signal: AbortSignal.timeout(30_000),
    });
    expect(response.ok, `like ${response.status}: ${await response.text()}`).toBe(true);
  };
  await like(alice, ben);
  await like(ben, alice);

  // `MatchCreatedListener` makes the match from the domain event.
  await expect
    .poll(async () => (await matchBetween(alice.userId, ben.userId)) !== undefined, {
      timeout: 90_000,
    })
    .toBe(true);
  const match = await matchBetween(alice.userId, ben.userId);
  const lifetimeHours =
    ((match?.expiresAt.getTime() ?? 0) - (match?.createdAt.getTime() ?? 0)) / 3_600_000;
  expect(lifetimeHours).toBe(hours);
});

test('a Super Admin offers, pauses and removes a Travel Mode destination', async ({ page }) => {
  await useSession(page, adminSession);
  const city = await seedCity(PREFIX);

  await page.goto(`/dating/travel-snooze-incognito?city=${encodeURIComponent(city.name)}`);
  await page.getByLabel('City to offer').selectOption(city.id);
  await page.getByRole('button', { name: 'Offer as a destination' }).click();
  await expect(page.getByText(/Offered\. Daters can travel there now\./u)).toBeVisible({
    timeout: 30_000,
  });

  const table = page.getByRole('table', { name: 'Travel Mode destinations' });
  const row = table.getByRole('row').filter({ hasText: city.name });
  await page.reload();
  await expect(row).toContainText('yes');

  await row.getByRole('button', { name: `Pause ${city.name}` }).click();
  await expect(row).toContainText('paused', { timeout: 30_000 });

  await row.getByRole('button', { name: new RegExp(`^Remove ${city.name}`, 'u') }).click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
});

test('Customer Support reads Dating and is offered no decision it cannot take', async ({
  page,
}) => {
  await useSession(page, supportSession);

  await page.goto('/dating/share-date');
  await expect(page.getByRole('heading', { level: 1, name: 'Share Date' })).toBeVisible();
  await expect(fact(page, 'Links live')).not.toBeEmpty();
  await expect(page.getByText(/Turning a link off needs/u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Turn off' })).toHaveCount(0);

  await page.goto('/dating/travel-snooze-incognito');
  await expect(page.getByText(/Offering, pausing and removing a destination needs/u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Offer as a destination' })).toHaveCount(0);
});
