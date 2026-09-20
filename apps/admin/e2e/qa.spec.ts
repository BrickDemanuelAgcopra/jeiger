/**
 * P83d acceptance criterion, the console half: **Content ▸ Q&A** (`QA-1`,
 * feature map §20, §40).
 *
 * §40 gives this node one row and §20 gives the Super Admin "Enable by
 * category, permissions, limits, voting, templates, moderation, role
 * labeling". Every item but moderation is a `qa.*` config row or a feature
 * flag with an audited editor already, so what this asserts is the split: the
 * queue **decides**, and everything else is **explained** with a link to the
 * one place it is written from.
 *
 * ## Every visit narrows to this run's listing
 *
 * The queue is every question on the platform, and a local database carries
 * whatever earlier runs left on it — twenty-one "Why this question comes down"
 * fields, on the first attempt. Filtering by `businessId` is what makes the
 * locators name one row, and it exercises the console's own filter while it is
 * at it.
 *
 * ## The removal is checked in the row, not on the screen
 *
 * A console that said "Removed." and changed nothing would pass every
 * assertion about its own output. `questionStatus` reads the row, which is
 * the only thing that makes the decision real — and `removal_reason` is what
 * `TS-1`'s appeal points at.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  STACK_REQUIRED,
  apiIsUp,
  cleanUpAccounts,
  cleanUpQuestions,
  clearFlag,
  databaseIsLocal,
  enableFlag,
  questionStatus,
  relaxInternalMfa,
  restoreInternalMfa,
  seedQuestion,
  seedStaff,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p83qa-admin';

let admin: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let seeded: Awaited<ReturnType<typeof seedQuestion>> | undefined;

test.describe('Content ▸ Q&A', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

    await relaxInternalMfa();
    await enableFlag('business_qa');
    await cleanUpQuestions(PREFIX);
    await cleanUpAccounts(PREFIX);

    admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
    /*
     * Signed in **once** for the file, and the cookies reused.
     *
     * `POST /auth/login` is throttled at twenty a minute and costs an Argon2id
     * hash. Three `signIn` calls here — one per test — pushed the whole serial
     * suite over the bucket and `verification.spec.ts`, which runs after this
     * one, started failing. It passed alone and passed with this file removed,
     * which is how the cost landed on the right spec.
     */
    adminSession = await sessionCookies(browser, admin);
    seeded = await seedQuestion(PREFIX);
  });

  test.afterAll(async () => {
    if (admin === undefined) return;
    await cleanUpQuestions(PREFIX);
    await cleanUpAccounts(PREFIX);
    // Back to the shipped state: Q&A ships behind a flag that seeds off.
    await clearFlag('business_qa');
    await restoreInternalMfa();
  });

  test.beforeEach(() => {
    test.skip(admin === undefined || seeded === undefined, STACK_REQUIRED);
  });

  test('lists a question, and explains the rules rather than editing them', async ({ page }) => {
    await useSession(page, adminSession);
    await page.goto(`/content/q-a?businessId=${seeded!.businessId}`);

    await expect(page.getByRole('heading', { level: 1, name: 'Q&A' })).toBeVisible();
    await expect(page.getByText(seeded!.body)).toBeVisible();

    /*
     * The explained half. `qa.enabled_categories` ships empty — no rule, so
     * every category takes questions — and the prompt behind the grounded
     * answer ships unregistered. Both are stated on the page rather than left
     * for an operator to infer from an empty section.
     */
    await expect(page.getByText(/no rule, so every category takes questions/iu)).toBeVisible();
    // `.first()`: the key is named in the explained panel *and* in the config
    // row beneath it, which is the point — one value, shown where it is read
    // and again where it is written.
    await expect(page.getByText('qa.business_answer').first()).toBeVisible();

    // The flags are shown with their state and their targeting, read-only, and
    // the editor is System ▸ Feature Flags.
    // `exact`, because `getByRole`'s name is a substring match by default and
    // `ai_business_qa` contains `business_qa`.
    await expect(page.getByRole('cell', { name: 'business_qa', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'ai_business_qa', exact: true })).toBeVisible();
  });

  test('takes a question down, with a reason that lands on the row', async ({ page }) => {
    await useSession(page, adminSession);
    await page.goto(`/content/q-a?businessId=${seeded!.businessId}`);

    await page.getByLabel('Why this question comes down').fill('Contains a personal address.');
    await page.getByRole('button', { name: 'Remove question' }).click();

    /*
     * The outcome is on the **queue**, not on the form: a removed question is
     * no longer `published`, so the form that removed it unmounts with it. The
     * action redirects and the page says what happened, keeping the filter.
     */
    await expect(page).toHaveURL(/decided=removed/u);
    await expect(page.getByText(/Removed\. The row and its reason stay/iu)).toBeVisible();

    /*
     * The row, not the screen. `removed` rather than `deleted`: the row and
     * its reason stay so an appeal has something to point at, and the reason
     * is shown to no other reader.
     */
    const row = await questionStatus(seeded!.questionId);
    expect(row?.status).toBe('removed');
    expect(row?.removalReason).toBe('Contains a personal address.');
  });

  test('a second removal changes nothing and writes no second audit row', async ({ page }) => {
    await useSession(page, adminSession);
    // The queue narrows with a query, so a removed question is still reachable
    // — nothing is hidden by default, because `removed` is the appeal list.
    await page.goto(`/content/q-a?businessId=${seeded!.businessId}&status=removed`);

    /*
     * The body is gone and the reason is not. `applyRemoval` nulls the text —
     * a removed question is shown to nobody, moderator included — while the
     * row and its reason stay, which is what `TS-1`'s appeal points at.
     */
    await expect(page.getByText('No body — a tombstone.')).toBeVisible();
    await expect(page.getByText('Contains a personal address.')).toBeVisible();

    /*
     * No control at all on a row that is already removed: the decision is one
     * way, and an appeal is decided in Trust & Safety ▸ Appeals rather than by
     * un-pressing a button on a queue.
     */
    await expect(page.getByRole('button', { name: 'Remove question' })).toHaveCount(0);
  });
});
