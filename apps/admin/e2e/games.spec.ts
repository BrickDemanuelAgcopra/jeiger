/**
 * §40's Games section — the smoke that proves the console is *there*
 * (`RPS-7`; P64 · TASK-064).
 *
 * What a smoke assertion must prove (the `community.spec.ts` rule): not that
 * a page rendered a title — the catch-all does that for a planned section —
 * but that each screen read its own API route and drew the empty state that
 * route's shape produces. No game is seeded: a fresh stack has no rooms, no
 * results, no board and no finding, and each of those is a sentence.
 *
 * The one write, the leaderboard rebuild, is exercised for a Super Admin (who
 * holds `permission.games.manage`) and shown withheld for a Trust & Safety
 * account, which holds `permission.games.read` alone — the P54 rule that a
 * viewer without the permission gets a sentence, not a control that 403s.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p64games';

let admin: StaffAccount | undefined;
let reader: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let readerSession: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  reader = await seedStaff({ prefix: PREFIX, role: 'trust_safety' });
  readerSession = await sessionCookies(browser, reader);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(admin === undefined, STACK_REQUIRED);
});

test('every Games screen reads its route and draws the empty state', async ({ page }) => {
  await useSession(page, adminSession);

  await page.goto('/games');
  await expect(page.getByRole('heading', { level: 1, name: 'Games' })).toBeVisible();
  await expect(page.getByText(/TASK-102/u)).toBeVisible();

  await page.goto('/games/rps-rooms');
  await expect(page.getByRole('heading', { level: 1, name: 'RPS Rooms' })).toBeVisible();
  await expect(page.getByText(/heartbeat/iu).first()).toBeVisible();
  await expect(page.getByText('No game is open right now.')).toBeVisible();

  await page.goto('/games/results-forfeits');
  await expect(page.getByRole('heading', { level: 1, name: 'Results & Forfeits' })).toBeVisible();
  await expect(page.getByText('No game has ended yet.')).toBeVisible();

  await page.goto('/games/results-forfeits?filter=forfeits');
  await expect(page.getByText('No game matched that filter.')).toBeVisible();

  await page.goto('/games/cheat-reports');
  await expect(page.getByRole('heading', { level: 1, name: 'Cheat Reports' })).toBeVisible();
  await expect(page.getByText('The scan has found nothing.')).toBeVisible();

  await page.goto('/games/rules');
  await expect(page.getByRole('heading', { level: 1, name: 'Rules' })).toBeVisible();
  // The `rps.` rows are the seeded catalogue, read through the one config editor.
  await expect(page.getByText('rps.best_of')).toBeVisible();
  await expect(page.getByText('rps.leaderboard')).toBeVisible();
  await expect(page.getByText('rps.cheat_rules')).toBeVisible();
});

test('a Super Admin can request a rebuild; Trust & Safety reads the sentence instead', async ({
  page,
}) => {
  await useSession(page, adminSession);
  await page.goto('/games/leaderboards');
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboards' })).toBeVisible();
  await page.getByRole('button', { name: 'Rebuild every board now' }).click();
  await expect(page.getByText(/Rebuild requested/u)).toBeVisible({ timeout: 30_000 });

  const audit = await page.context().newPage();
  await useSession(audit, adminSession);
  await audit.goto('/system/audit-logs');
  await expect(audit.getByText('games.leaderboards.rebuild').first()).toBeVisible();
  await audit.close();

  const other = await page.context().browser()?.newContext();
  test.skip(other === undefined, 'no browser');
  const readerPage = await (other as NonNullable<typeof other>).newPage();
  await useSession(readerPage, readerSession);
  await readerPage.goto('/games/leaderboards');
  await expect(readerPage.getByRole('heading', { level: 1, name: 'Leaderboards' })).toBeVisible();
  await expect(readerPage.getByRole('button', { name: 'Rebuild every board now' })).toHaveCount(0);
  await expect(readerPage.getByText('permission.games.manage')).toBeVisible();
  await (other as NonNullable<typeof other>).close();
});
