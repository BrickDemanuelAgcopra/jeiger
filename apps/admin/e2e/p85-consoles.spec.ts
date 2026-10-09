/**
 * The P85 consoles, driven (`TS-3`, `MED-1`, `REV-2`, `REV-3`; feature map §16,
 * §17, §31, §40 · P85e · TASK-085e).
 *
 * Five surfaces, and the claim under test is the same for each: **the screen
 * says what the database says**, not what the screen's own copy says. Every
 * assertion that could be satisfied by a page rendering its own optimism reads
 * the row instead — P83d's rule, learned when a console said "not written"
 * while looking at the wrong table.
 *
 * ## Why a detection is planted rather than produced
 *
 * The detectors only run behind three switches that ship closed, and turning
 * them on would send somebody's words to a vendor this suite has no credential
 * for. So `plantDetection` stands in for the nightly scan the way
 * `plantInvitationLink` stands in for the mailbox — and the console's whole job
 * is to read rows it did not produce, which is exactly what is being tested.
 *
 * ## The one thing this cannot prove, said plainly
 *
 * That a threshold written at Trust & Safety ▸ Rules causes a real detection.
 * That needs a model, and the point of the shipped state is that there is not
 * one. What it does prove is the loop an operator actually works: a finding
 * arrives, they judge it, and the rate that makes the *next* threshold
 * defensible moves — which is the argument for the console existing at all.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  STACK_REQUIRED,
  activeDetectionModel,
  apiIsUp,
  cleanUpAccounts,
  cleanUpBadges,
  cleanUpDetectionModels,
  cleanUpDetections,
  databaseIsLocal,
  detectionModelVersions,
  detectionVerdict,
  globalConfigValue,
  plantBadge,
  plantDetection,
  relaxInternalMfa,
  restoreGlobalConfig,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  writeConfigEverywhere,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p85e-admin';

/** `DECEPTION_MODEL_KEY`. The one detector whose parameters are a table. */
const MODEL_KEY = 'deception';

/** The threshold map the console reads to decide whether anything is detecting. */
const THRESHOLDS = 'trust.detector_thresholds';

let admin: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let subject: StaffAccount | undefined;
let thresholdsBefore: { value: unknown } | undefined;

test.describe('the P85 consoles', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

    await relaxInternalMfa();
    await cleanUpAccounts(PREFIX);
    await cleanUpDetectionModels(MODEL_KEY);

    admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
    subject = await seedConsumer(PREFIX);
    thresholdsBefore = await globalConfigValue(THRESHOLDS);

    // Signed in once for the file: `/auth/login` is throttled at twenty a
    // minute, and a suite at the ceiling breaks a *different* spec with a 429
    // that reads as a navigation timeout.
    adminSession = await sessionCookies(browser, admin);
  });

  test.afterAll(async () => {
    if (admin === undefined) return;
    if (subject !== undefined) {
      await cleanUpDetections(subject.userId);
      await cleanUpBadges(subject.userId);
    }
    await cleanUpDetectionModels(MODEL_KEY);
    await restoreGlobalConfig(THRESHOLDS, thresholdsBefore);
    await cleanUpAccounts(PREFIX);
    await restoreInternalMfa();
  });

  test.beforeEach(() => {
    test.skip(admin === undefined || subject === undefined, STACK_REQUIRED);
  });

  /* ------------------------------------- T&S ▸ Spam/Fraud/Deception */

  test('a finding is judged, and the rate that makes a threshold defensible moves', async ({
    page,
  }) => {
    const userId = subject?.userId ?? '';
    await cleanUpDetections(userId);
    await restoreGlobalConfig(THRESHOLDS, undefined);
    await useSession(page, adminSession);

    /* --------------------- before: nothing is configured, and it says so */

    await page.goto('/trust-safety/spam-fraud-deception');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Spam/Fraud/Deception' }),
    ).toBeVisible();

    // The shipped state is not "the platform is quiet" — it is "nothing is
    // being asked", and the difference is the one an operator needs before
    // they conclude the detectors are broken.
    await expect(
      page.getByRole('heading', { name: 'Nothing is being detected yet' }),
    ).toBeVisible();

    /* --------------------- a threshold is written, and a finding arrives */

    await writeConfigEverywhere(THRESHOLDS, { spam: 0.8 });
    const detectionId = await plantDetection({
      detector: 'spam',
      entityType: 'user',
      entityId: userId,
      score: 0.91,
      threshold: 0.8,
      detail: 'Nine identical messages to nine businesses in four minutes.',
    });

    await page.goto('/trust-safety/spam-fraud-deception');
    await expect(page.getByRole('heading', { name: 'Nothing is being detected yet' })).toBeHidden();

    // The threshold in force sits beside the count it produced, which is the
    // whole reason the dashboard resolves the config row.
    const detectors = page.getByRole('table', {
      name: 'Each detector, its findings, and how often a person agreed',
    });
    const spam = detectors.getByRole('row').filter({ hasText: 'Spam' }).first();
    await expect(spam).toContainText('0.80');

    // Nobody has judged anything, so the rate is blank rather than a
    // reassuring zero. This is the single most misleading thing the screen
    // could say, so it is asserted as words rather than as an absence.
    await expect(spam).toContainText('not judged');
    await expect(spam).not.toContainText('0%');

    /* ------------------------------------------- the finding is judged */

    const findings = page.getByRole('table', { name: 'Automated detections, newest first' });
    const row = findings.getByRole('row').filter({ hasText: '0.91' }).first();

    // `case_id IS NULL` is not an error: it is either a score that reached only
    // the flag threshold, or a filing that failed and left a row saying so.
    await expect(row).toContainText('Recorded, not filed');

    await row.getByRole('button', { name: 'Wrong' }).click();

    // Assert the row, not the screen. A console that recorded nothing and
    // re-rendered its own optimism would pass every assertion about itself.
    await expect
      .poll(async () => (await detectionVerdict(detectionId))?.verdict, { timeout: 15_000 })
      .toBe('false_positive');

    const recorded = await detectionVerdict(detectionId);
    // `moderator`, not `case_decision`: a person said so here, rather than it
    // being derived from a case somebody dismissed for another reason.
    expect(recorded?.source).toBe('moderator');

    /* ---------------- and the measurement the whole console exists for */

    await expect(
      page.getByRole('table', {
        name: 'Each detector, its findings, and how often a person agreed',
      }),
    ).toBeVisible();
    const judged = page
      .getByRole('table', {
        name: 'Each detector, its findings, and how often a person agreed',
      })
      .getByRole('row')
      .filter({ hasText: 'Spam' })
      .first();
    await expect(judged).toContainText('100%');
    await expect(judged).not.toContainText('not judged');
  });

  test('the console offers no way to act on the person it is about', async ({ page }) => {
    /*
     * The claim `detectors-never-enforce.test.ts` makes about the module, made
     * about the screen. A second door into enforcement with a different guard
     * is precisely what the single case queue exists to prevent, so the console
     * links to that queue and draws none of its verbs.
     */
    const userId = subject?.userId ?? '';
    await plantDetection({
      detector: 'scam',
      entityType: 'user',
      entityId: userId,
      score: 0.95,
      threshold: 0.9,
      detail: 'Asked four people to move the conversation to a payment app.',
    });
    await useSession(page, adminSession);
    await page.goto('/trust-safety/spam-fraud-deception');

    await Promise.all(
      ['Suspend', 'Ban', 'Restrict', 'Warn', 'Remove'].map(async (verb) =>
        expect(page.getByRole('button', { name: verb, exact: true })).toHaveCount(0),
      ),
    );
    await expect(
      page.getByRole('link', { name: 'Trust & Safety ▸ Moderation Queue' }),
    ).toBeVisible();
  });

  test('a deception model version is written and then activated, in two steps', async ({
    page,
  }) => {
    await cleanUpDetectionModels(MODEL_KEY);
    await useSession(page, adminSession);
    await page.goto('/trust-safety/spam-fraud-deception');

    // With nothing written, the catalogued weights are what scores — a working
    // state rather than an empty one, because the deciding number is the
    // threshold and not these.
    expect(await activeDetectionModel(MODEL_KEY)).toBeUndefined();

    const params = page.getByLabel(/Parameters/u);
    await expect(params).toBeVisible();

    // The form starts from the parameters in force, so an operator edits a
    // number rather than composing an object from memory.
    const seeded = await params.inputValue();
    expect(seeded).toContain('weights');

    // WebKit can drop a `fill()` on this textarea; read it back before writing.
    const widened = JSON.stringify({ ...JSON.parse(seeded), newAccountHours: 96 });
    await expect(async () => {
      await params.fill(widened);
      await expect(params).toHaveValue(widened, { timeout: 1_000 });
    }).toPass();
    await page.getByLabel('Notes').fill('Widened the new-account window for the pilot market.');
    await page.getByRole('button', { name: 'Write version' }).click();

    await expect.poll(async () => detectionModelVersions(MODEL_KEY), { timeout: 15_000 }).toBe(1);

    // Writing does not activate: a version is immutable once written, and a
    // form that started scoring people on save would give nobody a chance to
    // read back what they had typed.
    expect(await activeDetectionModel(MODEL_KEY)).toBeUndefined();

    await page.getByRole('button', { name: 'Activate' }).click();
    await expect
      .poll(async () => (await activeDetectionModel(MODEL_KEY))?.version, { timeout: 15_000 })
      .toBe(1);

    const active = await activeDetectionModel(MODEL_KEY);
    expect((active?.params as { newAccountHours?: number } | undefined)?.newAccountHours).toBe(96);
  });

  test('a body that is not JSON is refused, and writes no version', async ({ page }) => {
    await cleanUpDetectionModels(MODEL_KEY);
    await useSession(page, adminSession);
    await page.goto('/trust-safety/spam-fraud-deception');

    const params = page.getByLabel(/Parameters/u);
    await expect(async () => {
      await params.fill('{ not json');
      await expect(params).toHaveValue('{ not json', { timeout: 1_000 });
    }).toPass();
    await page.getByRole('button', { name: 'Write version' }).click();

    await expect(page.getByText('That is not valid JSON.').first()).toBeVisible();
    expect(await detectionModelVersions(MODEL_KEY)).toBe(0);
  });

  /* ------------------------------------------------ AI ▸ Safety Models */

  test('Safety Models names all three detector families and links the findings', async ({
    page,
  }) => {
    await useSession(page, adminSession);
    await page.goto('/ai/safety-models');

    await expect(page.getByRole('heading', { name: 'Review Before Send' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'The media detectors' })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'The text detectors and the Deception Detector' }),
    ).toBeVisible();

    // P84d's placeholder named TASK-085 and this is what replaced it, so the
    // assertion is that the promise is gone as well as that the panels arrived.
    await expect(page.getByText('Not built yet — TASK-085.')).toHaveCount(0);

    // The media detectors' two thresholds are edited here; the text detectors'
    // are explained here and edited under one prefix at T&S ▸ Rules, because a
    // prefix cannot be half-owned.
    await expect(page.getByText('moderation.blur_thresholds').first()).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Rules this screen does not edit' }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: '/trust-safety/rules', exact: true }).first(),
    ).toBeVisible();

    await expect(
      page.getByRole('link', { name: 'Trust & Safety ▸ Spam/Fraud/Deception' }),
    ).toBeVisible();
  });

  /* ------------------------------------------------------ AI ▸ Vision */

  test('Vision draws Menu Vision as a caller, and names no task for it', async ({ page }) => {
    await useSession(page, adminSession);
    await page.goto('/ai/vision');

    // P84d filed Menu Vision under TASK-085, P85e under TASK-098; P98c built it,
    // so no panel promises it any more — it is the third caller, with its rows
    // one link away.
    await expect(page.getByText('Not built yet — TASK-098c.')).toHaveCount(0);
    await expect(page.getByText('Not built yet — TASK-085.')).toHaveCount(0);

    // Photo recognition stopped being a promise and became a caller.
    await expect(page.getByRole('heading', { name: 'The three callers' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'AI ▸ Safety Models' })).toBeVisible();
    await page.getByRole('link', { name: 'Restaurants ▸ Menus/Ordering' }).click();
    await expect(page.getByRole('heading', { name: 'Menus/Ordering', level: 1 })).toBeVisible();
    await page.goBack();

    // Response-quality badges belong to no task, so the panel names the open
    // question instead of sending an operator to read a task that does not own
    // it.
    await expect(page.getByText('Not built yet — PRD §12 q526.').first()).toBeVisible();
  });

  /* --------------------------------------------- Restaurants ▸ Surveys */

  test('Surveys explains the rules it does not own, and offers no queue', async ({ page }) => {
    await useSession(page, adminSession);
    await page.goto('/restaurants/surveys');

    await expect(page.getByRole('heading', { level: 1, name: 'Surveys' })).toBeVisible();

    // §16 row 8's Business column is "View dashboard" and nothing else, so
    // there is no per-business template editor and no custom question.
    await expect(page.getByRole('heading', { name: 'What the survey asks' })).toBeVisible();
    await expect(page.getByText('No custom question is configured')).toBeVisible();

    await expect(
      page.getByRole('heading', { name: 'What this console deliberately does not have' }),
    ).toBeVisible();

    // The nine rows are edited through the one config editor, here.
    await expect(page.getByText('survey.summary_min_responses').first()).toBeVisible();
  });

  /* ----------------------------------------- Users ▸ Elite/Recognitions */

  test('a recognition lists its holders, and says which of them a machine decided', async ({
    page,
  }) => {
    const userId = subject?.userId ?? '';
    await cleanUpBadges(userId);
    await useSession(page, adminSession);

    /* ------------------- before: a catalogued badge nobody holds is a zero */

    await page.goto('/users/elite-recognitions');
    await expect(page.getByRole('heading', { level: 1, name: 'Elite/Recognitions' })).toBeVisible();

    const catalogue = page.getByRole('table', { name: 'Catalogued badges and their holders' });
    await expect(catalogue.getByRole('row').filter({ hasText: 'Elite Black' })).toBeVisible();

    /* ------------------------------------------- an engine grants one */

    // `granted_by` null is a rule engine's grant, and that is the whole of how
    // "an administrator outranks the engine" is told apart on the screen.
    await plantBadge({
      userId,
      badgeKey: 'elite_gold',
      reason: 'Nightly recognition pass: 24 reviews in the window.',
      grantedBy: null,
    });

    await page.goto('/users/elite-recognitions?badge=elite_gold');
    const holders = page.getByRole('table', { name: 'Accounts holding this recognition' });
    const holder = holders.getByRole('row').filter({ hasText: userId }).first();
    await expect(holder).toContainText('a rule engine');
    await expect(holder).toContainText('active');

    /* -------------------------------------- and a person revokes it */

    await plantBadge({
      userId,
      badgeKey: 'elite_gold',
      reason: 'Appeal 8871 — the cohort was corrected by hand.',
      grantedBy: admin?.userId ?? null,
      revoked: true,
    });

    await page.goto('/users/elite-recognitions?badge=elite_gold');
    const afterwards = page
      .getByRole('table', { name: 'Accounts holding this recognition' })
      .getByRole('row')
      .filter({ hasText: userId })
      .first();

    // The row is kept, because "did this account ever hold Elite?" is what an
    // appeal asks — so the unnarrowed list still shows it.
    await expect(afterwards).toContainText('revoked');
    await expect(afterwards).toContainText(admin?.userId ?? '');
  });

  test('a badge key the catalogue does not know shows the tally rather than an error', async ({
    page,
  }) => {
    /*
     * The console's posture everywhere: a hand-edited query narrows to "no
     * filter" rather than reaching the API to be refused. A console is a place
     * people paste URLs to each other.
     */
    await useSession(page, adminSession);
    await page.goto('/users/elite-recognitions?badge=not_a_badge');

    await expect(page.getByRole('heading', { level: 1, name: 'Elite/Recognitions' })).toBeVisible();
    await expect(page.getByText('Choose a recognition above')).toBeVisible();
  });
});
