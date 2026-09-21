/**
 * P84e, the dashboard half: **the AI lead summary in the unified inbox**
 * (`AI-1`, `INB-1`; feature map §24's "AI lead summary", §33).
 *
 * `conversations.ai_summary` has existed since P84b and nothing rendered it.
 * What this asserts is the read, which is all a surface owes: a stored summary
 * appears, it says a machine wrote it and what it summarises, and **each of
 * the two switches withdraws it** — `ai_lead_summaries`, and `ai.enabled`,
 * which is feature map §33's "disable AI globally".
 *
 * ## Planted, not generated
 *
 * This repository has no vendor credential, so no model can be asked and
 * `LeadSummaryService` would answer `unavailable` (`apps/admin`'s `ai.spec.ts`
 * records the same constraint). The writer is P84b's and is tested there; the
 * thread is planted too, because the only other one this suite makes comes out
 * of the whole venue-booking journey and an assertion about one column should
 * not fail for that journey's reasons.
 *
 * ## The subject is Customer Service
 *
 * `permission.inbox.manage` is what the two routes behind this screen ask for,
 * and `business.customer_service` is the narrowest role that holds it — "the
 * inbox and the booking book". A summary is written for exactly that person:
 * the one deciding whether to answer.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  STACK_REQUIRED,
  apiIsUp,
  cleanUp,
  cleanUpInboxThreads,
  databaseIsLocal,
  grantBusinessRole,
  plantInboxThread,
  restoreGlobalConfig,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setFlagState,
  setGlobalConfig,
  type Account,
} from './support/fixtures';

/** Its own prefix: every fixture here derives its rows from it. */
const PREFIX = 'p84aibiz';

const SUMMARY =
  'Wants a quote for a two-day kitchen refit, budget around £4,000, work to start next month.';

let staff: Account | undefined;
let session: readonly Cookie[] = [];
let businessId = '';
let conversationId = '';
/** Whatever `ai_lead_summaries` was, so `afterAll` restores *that* (P41b). */
let flagWas = 'disabled';

test.describe('the AI lead summary', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

    await cleanUp(PREFIX);

    const category = await seedCategory(`${PREFIX}-joinery`);
    const seeded = await seedUnclaimedBusiness({
      name: `${PREFIX} Joinery`,
      slug: `${PREFIX}-joinery`,
      categoryId: category.id,
    });
    businessId = seeded.id;

    staff = await seedAccount(PREFIX);
    await grantBusinessRole({
      userId: staff.userId,
      businessId,
      role: 'business.customer_service',
    });

    conversationId = await plantInboxThread({
      businessId,
      createdBy: staff.userId,
      title: `${PREFIX} kitchen refit`,
      aiSummary: SUMMARY,
    });

    session = await sessionCookies(browser, staff);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await setFlagState('ai_lead_summaries', flagWas === 'enabled' ? 'enabled' : 'disabled');
    await cleanUpInboxThreads(businessId);
    await cleanUp(PREFIX);
  });

  test.beforeEach(() => {
    test.skip(staff === undefined, STACK_REQUIRED);
  });

  test('is hidden until the flag is on, attributed when it is, and withdrawn by the kill switch', async ({
    page,
  }) => {
    await useSession(page, session);
    const thread = `/b/${businessId}/inbox/${conversationId}`;

    /* --- Off, which is how every deployment starts ------------------------- */
    // The column holds the text; the API refuses to send it, so the panel is
    // not there at all — not there and empty.
    await page.goto(thread);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`${PREFIX} kitchen refit`);
    await expect(page.getByTestId('lead-ai-summary')).toHaveCount(0);

    /* --- On ---------------------------------------------------------------- */
    flagWas = await setFlagState('ai_lead_summaries', 'enabled');
    await page.goto(thread);
    await expect(page.getByTestId('lead-ai-summary')).toHaveText(SUMMARY);
    await expect(page.getByRole('heading', { name: 'What they asked for' })).toBeVisible();
    // It says a machine wrote it, and that the messages below are the record.
    await expect(page.getByText('Summarised by AI')).toBeVisible();

    /* --- The kill switch (feature map §33, ADR-097 §5) --------------------- */
    const aiWas = await setGlobalConfig('ai.enabled', false);
    await page.goto(thread);
    await expect(page.getByTestId('lead-ai-summary')).toHaveCount(0);
    // The thread itself is untouched: a kill switch stops the machine's text,
    // not the inbox.
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`${PREFIX} kitchen refit`);

    await restoreGlobalConfig('ai.enabled', aiWas);
    await page.goto(thread);
    await expect(page.getByTestId('lead-ai-summary')).toHaveText(SUMMARY);
  });
});
