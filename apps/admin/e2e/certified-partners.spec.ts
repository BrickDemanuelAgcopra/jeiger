/**
 * Monetization ▸ Certified Partner Program (TASK-106f · `MON-3`; ADR-162,
 * ADR-163).
 *
 * 1. **The program builder, proved where it lands.** A Super Admin writes a
 *    draft for a fresh category — an inverted range refused on its line first,
 *    nothing stored, the boxes kept — edits its criteria, opens it, and then
 *    edits the badge of the open program: the stored criteria are unchanged
 *    (the console sends them back as stored) and the badge moved.
 * 2. **An application reviewed, audited and decided.** Review; a failing audit
 *    leaves no Certify button; a passing one does; certify; a suspension
 *    without a reason is refused on the box, with one it lands.
 * 3. **A disputed commission upheld**, on the stored rows: the value moved
 *    and a claw-back of exactly the difference was appended; the failed
 *    statement names why and links its line to the job.
 * 4. **The Read-only Auditor** reads every page and is offered no control.
 * 5. **axe** on every page of the console.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise. The
 * application, the referred job and the statement are **planted** (a business
 * applies from TASK-106g's dashboard, a job opens only from a won lead on
 * `api-worker`, a statement only on the hourly billing run) and say so in
 * `support/fixtures.ts`. Audits, commission entries and statement lines are
 * append-only, so a run's programs, applications and jobs stay in the local
 * database under its `p106fcpp` prefix, like `admin_audit` rows; categories are
 * per run.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  API_BASE_URL,
  accessTokenFor,
  apiIsUp,
  certificationRow,
  certifiedProgramRow,
  cleanUpAccounts,
  databaseIsLocal,
  plantCertification,
  plantDisputedJob,
  referralJobRow,
  relaxInternalMfa,
  restoreInternalMfa,
  seedCategory,
  seedStaff,
  STACK_REQUIRED,
  type PlantedDispute,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p106fcpp';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const BASE = '/monetization/certified-partner-program';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
/** The category test 1 builds a program for in the console. */
let builtCategory: { id: string; slug: string } | undefined;
/** An open program made through the API, for the tests that do not build one. */
let fixtureProgramId: string | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);

  // A fresh slug per beforeAll: with `workers: 1` a failure re-runs this hook.
  const stamp = `${RUN}-${Math.random().toString(36).slice(2, 6)}`;
  const built = `${stamp}-built`;
  builtCategory = { ...(await seedCategory(built)), slug: built };
  const fixtureCategory = await seedCategory(`${stamp}-fixture`);
  fixtureProgramId = await createOpenProgram(admin, fixtureCategory.id);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

/** An open program with two criteria, through the real admin routes. */
async function createOpenProgram(account: StaffAccount, categoryId: string): Promise<string> {
  const headers = {
    Authorization: `Bearer ${await accessTokenFor(account)}`,
    'Content-Type': 'application/json',
  };
  const created = await fetch(`${API_BASE_URL}/admin/certified-programs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      categoryId,
      name: `Fixture program ${RUN}`,
      description: null,
      badgeLabel: 'Certified',
      criteria: [
        { key: 'licensed', label: 'Holds a current licence' },
        { key: 'insured', label: 'Carries liability insurance' },
      ],
      estimates: [],
    }),
  });
  if (!created.ok) throw new Error(`Could not create a program: ${created.status}`);
  const { id } = (await created.json()) as { id: string };
  const opened = await fetch(`${API_BASE_URL}/admin/certified-programs/${id}/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'open' }),
  });
  if (!opened.ok) throw new Error(`Could not open the program: ${opened.status}`);
  return id;
}

function outcome(page: Page, text: string | RegExp) {
  return page.locator('output').filter({ hasText: text });
}

test('a program written, refused, edited, opened and edited again in the console', async ({
  page,
}) => {
  test.skip(admin === undefined || builtCategory === undefined, STACK_REQUIRED);
  test.setTimeout(180_000);
  const category = builtCategory as { id: string; slug: string };
  await useSession(page, adminSession);

  await page.goto(BASE);
  await expect(
    page.getByRole('heading', { name: 'Certified Partner Program', level: 1 }),
  ).toBeVisible();

  const draft = page.getByRole('form', { name: 'New program' });
  const categorySelect = draft.getByLabel('Category', { exact: true });
  const option = categorySelect.locator('option', { hasText: category.slug });
  await categorySelect.selectOption((await option.getAttribute('value')) ?? '');
  await draft.getByLabel('Name', { exact: true }).fill('Certified plumbing');
  await draft.getByLabel('Badge label', { exact: true }).fill('Certified plumber');
  await draft.getByLabel('Criteria', { exact: true }).fill('licensed | Holds a licence');
  // An inverted range is refused on its line, and nothing is stored.
  await draft
    .getByLabel('Fair-price ranges', { exact: true })
    .fill('drain | Clearing a drain | CA | CAD | 150.00 | 80.00');
  await draft.getByRole('button', { name: 'Create draft' }).click();
  await expect(
    draft.getByRole('alert').filter({ hasText: 'Line 1 (highMinor)' }).first(),
  ).toBeVisible();
  expect(await certifiedProgramRow(category.id)).toBeNull();
  // The boxes survived the refusal (P88e).
  await expect(draft.getByLabel('Name', { exact: true })).toHaveValue('Certified plumbing');

  await draft
    .getByLabel('Fair-price ranges', { exact: true })
    .fill('drain | Clearing a drain | CA | CAD | 80.00 | 150.00');
  await draft.getByRole('button', { name: 'Create draft' }).click();
  await expect(outcome(page, 'Created as a draft')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Certified plumbing', level: 1 })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Fair-price ranges' })).toContainText('CA$80.00');
  expect((await certifiedProgramRow(category.id))?.state).toBe('draft');

  // A draft's criteria can still change.
  const edit = page.getByRole('form', { name: 'Edit Certified plumbing' });
  await edit
    .getByLabel('Criteria', { exact: true })
    .fill('licensed | Holds a licence\ninsured | Carries insurance');
  await edit.getByRole('button', { name: 'Save program' }).click();
  await expect(edit.locator('output').filter({ hasText: 'Saved.' })).toBeVisible();
  await expect.poll(async () => (await certifiedProgramRow(category.id))?.criteria.length).toBe(2);

  await page.getByRole('button', { name: 'Open to applications' }).click();
  await expect(outcome(page, 'Opened.')).toBeVisible();
  expect((await certifiedProgramRow(category.id))?.state).toBe('open');

  // Open: the criteria are no longer a box, and a save sends them back as stored.
  const openEdit = page.getByRole('form', { name: 'Edit Certified plumbing' });
  await expect(openEdit.getByLabel('Criteria', { exact: true })).toHaveCount(0);
  await openEdit.getByLabel('Badge label', { exact: true }).fill('Certified pro');
  await openEdit.getByRole('button', { name: 'Save program' }).click();
  await expect(openEdit.locator('output').filter({ hasText: 'Saved.' })).toBeVisible();
  const stored = await certifiedProgramRow(category.id);
  expect(stored?.badgeLabel).toBe('Certified pro');
  expect(stored?.criteria).toEqual([
    { key: 'licensed', label: 'Holds a licence' },
    { key: 'insured', label: 'Carries insurance' },
  ]);
  await expect(page.getByRole('button', { name: 'Close' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open to applications' })).toHaveCount(0);
});

test('an application reviewed, audited and decided', async ({ page }) => {
  test.skip(admin === undefined || fixtureProgramId === undefined, STACK_REQUIRED);
  test.setTimeout(180_000);
  const { certificationId } = await plantCertification(fixtureProgramId as string);
  await useSession(page, adminSession);

  await page.goto(`${BASE}/applications?programId=${fixtureProgramId}&state=applied`);
  await page.getByRole('link', { name: new RegExp(`Application ${certificationId}`, 'u') }).click();
  await expect(
    page.getByRole('heading', { name: /Application to Fixture program/u }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Start review' }).click();
  await expect(outcome(page, 'Under review')).toBeVisible();

  // A failing audit: Certify is not offered, and a sentence says why.
  const audit = page.getByRole('form', { name: 'Record an audit' });
  await audit
    .getByRole('group', { name: /licensed/u })
    .getByLabel('Passed')
    .check();
  await audit
    .getByRole('group', { name: /insured/u })
    .getByLabel('Failed')
    .check();
  await audit.getByLabel('Note on insured', { exact: true }).fill('Expired policy');
  await audit.getByRole('button', { name: 'Record audit' }).click();
  await expect(outcome(page, 'The audit was recorded')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Certify' })).toHaveCount(0);
  await expect(page.getByText('Certify appears once the latest audit')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Audit 1 results' })).toContainText(
    'Expired policy',
  );

  const again = page.getByRole('form', { name: 'Record an audit' });
  await again
    .getByRole('group', { name: /licensed/u })
    .getByLabel('Passed')
    .check();
  await again
    .getByRole('group', { name: /insured/u })
    .getByLabel('Passed')
    .check();
  await again.getByRole('button', { name: 'Record audit' }).click();
  await expect(outcome(page, 'The audit was recorded')).toBeVisible();

  await page.getByRole('button', { name: 'Certify' }).click();
  await expect(outcome(page, 'Certified.')).toBeVisible();
  expect(await certificationRow(certificationId)).toEqual({
    state: 'certified',
    reason: null,
    audits: 2,
  });

  // Suspending needs a reason: refused on the box, nothing changes.
  const decision = page.getByRole('form', { name: 'Decision' });
  await decision.getByRole('button', { name: 'Suspend' }).click();
  await expect(
    decision
      .getByRole('alert')
      .filter({ hasText: /reason/iu })
      .first(),
  ).toBeVisible();
  expect((await certificationRow(certificationId)).state).toBe('certified');
  await decision.getByLabel('Reason', { exact: true }).fill('Three upheld complaints');
  await decision.getByRole('button', { name: 'Suspend' }).click();
  await expect(outcome(page, 'Suspended.')).toBeVisible();
  expect(await certificationRow(certificationId)).toEqual({
    state: 'suspended',
    reason: 'Three upheld complaints',
    audits: 2,
  });
  await expect(page.getByRole('button', { name: 'Reinstate' })).toBeVisible();
});

test('a disputed commission upheld, and the statement that carried it', async ({ page }) => {
  test.skip(admin === undefined || fixtureProgramId === undefined, STACK_REQUIRED);
  test.setTimeout(180_000);
  const { certificationId, businessId } = await plantCertification(fixtureProgramId as string);
  const planted: PlantedDispute = await plantDisputedJob({
    programId: fixtureProgramId as string,
    certificationId,
    businessId,
  });
  await useSession(page, adminSession);

  await page.goto(`${BASE}/referral-jobs?state=disputed`);
  await page.getByRole('link', { name: `Referred job ${planted.jobId}` }).click();
  await expect(page.getByRole('heading', { name: /Referred job/u, level: 1 })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Commission entries, oldest first' })).toContainText(
    'CA$50.00',
  );

  const answer = page.getByRole('form', { name: 'Answer the dispute' });
  // Uphold without a value: refused on the box, nothing changes.
  await answer.getByLabel('Note', { exact: true }).fill('Invoice shows CA$300.00');
  await answer.getByRole('button', { name: 'Uphold' }).click();
  await expect(
    answer
      .getByRole('alert')
      .filter({ hasText: /plain amount/u })
      .first(),
  ).toBeVisible();
  expect((await referralJobRow(planted.jobId)).state).toBe('disputed');

  await answer.getByLabel('Corrected value (CAD)', { exact: true }).fill('300.00');
  await answer.getByRole('button', { name: 'Uphold' }).click();
  await expect(outcome(page, 'Upheld.')).toBeVisible();
  expect(await referralJobRow(planted.jobId)).toEqual({
    state: 'reported',
    valueMinor: 30_000,
    entries: [
      { kind: 'charge', cause: 'reported', amountMinor: 5000 },
      { kind: 'clawback', cause: 'dispute_upheld', amountMinor: 2000 },
    ],
  });
  await expect(page.getByText('Net of the entries:')).toContainText('CA$30.00');
  await expect(page.getByRole('form', { name: 'Answer the dispute' })).toHaveCount(0);

  await page.goto(`${BASE}/statements?businessId=${businessId}`);
  await page.getByRole('link', { name: `Statement 2026-09 for business ${businessId}` }).click();
  await expect(page.getByText('The billing member has no saved card.')).toBeVisible();
  await page.getByRole('link', { name: `Referred job ${planted.jobId}` }).click();
  await expect(page).toHaveURL(new RegExp(`/referral-jobs/${planted.jobId}$`, 'u'));
});

test('the Read-only Auditor reads every page and is offered no control', async ({ page }) => {
  test.skip(auditor === undefined || fixtureProgramId === undefined, STACK_REQUIRED);
  test.setTimeout(120_000);
  const { certificationId, businessId } = await plantCertification(fixtureProgramId as string);
  const planted = await plantDisputedJob({
    programId: fixtureProgramId as string,
    certificationId,
    businessId,
  });
  await useSession(page, auditorSession);

  await page.goto(BASE);
  await expect(page.getByRole('table', { name: 'Certified programs, newest first' })).toBeVisible();
  await expect(page.getByText('permission.services.manage')).toBeVisible();
  await expect(page.getByRole('form', { name: 'New program' })).toHaveCount(0);

  await page.goto(`${BASE}/programs/${fixtureProgramId}`);
  await expect(page.getByRole('table', { name: 'Criteria' })).toContainText('licensed');
  await expect(page.getByRole('button', { name: 'Close' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: /^Edit /u })).toHaveCount(0);

  await page.goto(`${BASE}/applications/${certificationId}`);
  await expect(
    page.getByRole('heading', { name: /Application to Fixture program/u }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start review' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Decision' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Record an audit' })).toHaveCount(0);

  await page.goto(`${BASE}/referral-jobs/${planted.jobId}`);
  await expect(page.getByRole('form', { name: 'Answer the dispute' })).toHaveCount(0);
  await expect(page.getByText('permission.finance.manage')).toBeVisible();

  await page.goto(`${BASE}/statements/${planted.statementId}`);
  await expect(page.getByRole('table', { name: 'Commission lines' })).toBeVisible();
});

/*
 * One test per screen, and WebKit runs axe in the page itself (`setLegacyMode`):
 * TASK-163, as `a11y.spec.ts` since TASK-132, which says why. Each screen has
 * the default budget; the walk of all eight had 180 s. The rows the screens
 * draw are planted once, below.
 */
test.describe('every page of the console passes axe', () => {
  let planted:
    { programId: string; certificationId: string; jobId: string; statementId: string } | undefined;

  test.beforeAll(async () => {
    if (admin === undefined || fixtureProgramId === undefined) return;
    const programId = fixtureProgramId;
    const { certificationId, businessId } = await plantCertification(programId);
    const { jobId, statementId } = await plantDisputedJob({
      programId,
      certificationId,
      businessId,
    });
    planted = { programId, certificationId, jobId, statementId };
  });

  const screens: readonly (readonly [string, (rows: NonNullable<typeof planted>) => string])[] = [
    [BASE, () => BASE],
    [`${BASE}/programs/:id`, (rows) => `${BASE}/programs/${rows.programId}`],
    [`${BASE}/applications`, () => `${BASE}/applications`],
    [`${BASE}/applications/:id`, (rows) => `${BASE}/applications/${rows.certificationId}`],
    [`${BASE}/referral-jobs?state=disputed`, () => `${BASE}/referral-jobs?state=disputed`],
    [`${BASE}/referral-jobs/:id`, (rows) => `${BASE}/referral-jobs/${rows.jobId}`],
    [`${BASE}/statements`, () => `${BASE}/statements`],
    [`${BASE}/statements/:id`, (rows) => `${BASE}/statements/${rows.statementId}`],
  ];
  for (const [screen, pathOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(planted === undefined, STACK_REQUIRED);
      const path = pathOf(planted!);
      await useSession(page, adminSession);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      // `color-contrast` is the shell's (the brand button and the nav's task tags,
      // 4.15:1 and 3.97:1) and is tracked in `a11y.spec.ts`, as every console spec does.
      const results = await new AxeBuilder({ page })
        .withTags(TAGS)
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(results.violations, path).toEqual([]);
    });
  }
});
