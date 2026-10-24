/**
 * TASK-132c · a Trust & Safety `comment` case about a **product** comment
 * (PRD §12 q1235; `HOME-9`).
 *
 * A report on a product comment files a case naming `comment` and the id — the
 * type event comments use — and the case page drew only "comment <uuid>". Now a
 * moderator (`permission.case.read`) sees, from the content module's narrow
 * admin read:
 *
 * 1. the comment's words, the product it is on, and its standing;
 * 2. for a `comment` case whose id is no product comment (an event comment's,
 *    or one that no longer exists), a sentence saying so — never an error.
 *
 * The comment and both cases are planted as a report leaves them
 * (`plantProductCommentCases`); filing one through the route is the web spec's.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpProductCommentCases,
  databaseIsLocal,
  plantProductCommentCases,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  type PlantedCommentCases,
} from './support/fixtures';

const PREFIX = 'p132ccase';
const WORDS = `${PREFIX} buy cheap followers at example dot test`;

let planted: PlantedCommentCases | undefined;
let moderatorSession: readonly Cookie[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  await cleanUpAccounts(PREFIX);
  const moderator = await seedStaff({ prefix: `${PREFIX}ts`, role: 'trust_safety' });
  const author = await seedConsumer(`${PREFIX}author`);
  const reporter = await seedConsumer(`${PREFIX}reporter`);
  planted = await plantProductCommentCases(author.userId, reporter.userId, WORDS);
  moderatorSession = await sessionCookies(browser, moderator);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  if (planted !== undefined) await cleanUpProductCommentCases(planted);
  await restoreInternalMfa();
});

test('the case shows the product comment’s words, its product and its standing', async ({
  page,
}) => {
  test.skip(planted === undefined, 'needs the local API and database');
  if (planted === undefined) return;
  await useSession(page, moderatorSession);

  await page.goto(`/trust-safety/moderation-queue/${planted.caseId}`);
  const comment = page.locator('[data-slot="case-comment"]');
  await expect(comment).toHaveText(WORDS);
  await expect(page.getByText(`/products/${planted.productId} on the consumer site`)).toBeVisible();
  await expect(page.getByText('published, top-level')).toBeVisible();

  // WCAG 2.1 AA, as `calls.spec.ts` asks: the case page's panel headings skip a
  // level (axe's best-practice `heading-order`), as they did before this task.
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
});

test('a comment case naming no product comment says so', async ({ page }) => {
  test.skip(planted === undefined, 'needs the local API and database');
  if (planted === undefined) return;
  await useSession(page, moderatorSession);

  await page.goto(`/trust-safety/moderation-queue/${planted.strangerCaseId}`);
  await expect(page.locator('[data-slot="case-comment"]')).toHaveText(
    'Not a product comment: an event comment, or one that no longer exists.',
  );
});
