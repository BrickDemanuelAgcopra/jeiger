/**
 * P31's third acceptance criterion.
 *
 * > Read-only Auditor sees read-only UI.
 *
 * The console asks for a **permission** and never for a role, and `rbac.ts`
 * derives the Read-only Auditor as every internal permission whose `mutating`
 * flag is false. So this is true by construction — `test/unit/operator.test.ts`
 * asserts the derivation over the whole catalogue — and this spec asserts the
 * consequence in a real browser: the values render, the editors do not, and the
 * API refuses the write if one is forced anyway.
 *
 * That last test is the one worth having. "The button is not drawn" is a claim
 * about a screen; "and the request behind it is refused" is a claim about the
 * system, and it is the claim that matters.
 */

import { expect, test } from '@playwright/test';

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

const PREFIX = 'p31ro';

let auditor: StaffAccount | undefined;
/** One sign-in per file — see `support/console.ts`. */
let session: readonly import('@playwright/test').Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  /*
   * Registration and sign-in each cost an Argon2id hash, which is deliberately
   * expensive — the security control, not a slow implementation. Two of them
   * plus a first console render is comfortably past Playwright's 30-second
   * default for a hook, and a timeout here reads as "the console is broken"
   * rather than "the hash took eight seconds".
   */
  test.setTimeout(180_000);

  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  session = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (auditor === undefined) return;
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(auditor === undefined, STACK_REQUIRED);
});

test('the auditor reaches the console and sees the flag rules', async ({ page }) => {
  await useSession(page, session);

  await page.goto('/system/feature-flags');
  await expect(page.getByRole('heading', { name: 'Feature Flags', level: 1 })).toBeVisible();

  // Reading is the half that must work. A console that showed an auditor
  // nothing would not be read-only; it would be empty.
  await expect(page.getByRole('heading', { name: 'masonry_home_v2' })).toBeVisible();
});

test('no flag editor is drawn, and the reason is named', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/feature-flags');

  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(page.getByLabel('State')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove the row' })).toHaveCount(0);

  // Named rather than silently absent: "why can't I edit this?" should be
  // answerable from the screen, with the permission somebody asks for.
  await expect(page.getByText('permission.flag.edit')).toBeVisible();
});

test('no configuration editor is drawn either', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/global-settings');

  await expect(page.getByRole('heading', { name: 'Global Settings', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'rps.best_of' })).toBeVisible();

  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  // Not even closed: the editor is a disclosure (TASK-161), and none is offered.
  await expect(page.getByRole('button', { name: /^Edit /u })).toHaveCount(0);
  await expect(page.getByText('permission.config.edit')).toBeVisible();
});

test('the auditor may read the audit log, which is what the role is for', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/audit-logs');

  await expect(page.getByRole('heading', { name: 'Audit Logs', level: 1 })).toBeVisible();
  // Not the "you do not hold the permission" copy.
  await expect(page.getByText(/do not hold the permission this section reads with/u)).toHaveCount(
    0,
  );
});

test('a forced write is refused by the API, not only by the missing button', async ({ page }) => {
  await useSession(page, session);

  /*
   * A Server Action is a public POST endpoint, and the fact that its only
   * caller sits on a gated page protects nothing. `authorise` re-reads the
   * session and re-checks the permission inside the action, and the API checks
   * again behind `@AdminOnly()` and `@RequiresPermission()`.
   *
   * Driving that from a browser without a form means calling the BFF-shaped
   * route the console does not have — so instead this asserts the layer under
   * it directly: the API refuses the same write with this account's own token.
   */
  const base = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: auditor!.email, password: auditor!.password }),
    signal: AbortSignal.timeout(60_000),
  });
  expect(login.ok).toBe(true);

  const issued = (await login.json()) as { tokens?: { accessToken?: string } };
  const token = issued.tokens?.accessToken;
  expect(token, 'the auditor should sign in without a second factor for this run').toBeDefined();

  const write = await fetch(`${base}/api/v1/admin/flags/masonry_home_v2`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token ?? ''}` },
    body: JSON.stringify({ state: 'enabled', rolloutPct: 0, targeting: {} }),
    signal: AbortSignal.timeout(15_000),
  });

  expect(write.status, 'permission.flag.edit is mutating, so the auditor never holds it').toBe(403);

  // And the read it *does* hold still works, so the 403 above is about the
  // permission rather than about the account being broken.
  const read = await fetch(`${base}/api/v1/admin/flags`, {
    headers: { Authorization: `Bearer ${token ?? ''}` },
    signal: AbortSignal.timeout(15_000),
  });
  expect(read.status).toBe(200);
});
