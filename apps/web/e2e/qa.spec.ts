/**
 * P83d acceptance criterion: **the listing's Q&A, end to end** (`QA-1`,
 * feature map §20).
 *
 * The property being tested is not "a question can be written" — `apps/api`'s
 * own suite proves the rules against a real database. It is that **the two
 * halves agree**: what somebody asks appears where the deep link in the
 * new-answer notice points, the answer carries the owner indicator §20 asks
 * for, and every control the page draws is one the API would accept.
 *
 * That last part is what a screenshot cannot show. `QaQuestion` carries four
 * `can*` booleans so a client renders buttons it can press, and a page that
 * ignored one looks identical until somebody presses it.
 *
 * ## The flag is on for the run and off afterwards
 *
 * `business_qa` seeds **off**, which is the shipped state and is also why the
 * tab is not offered by default. The spec turns it on, and the first
 * assertion is the one that would have caught the opposite mistake: with the
 * flag off there is no tab at all.
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUp,
  cleanUpAccounts,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p83qa';

let listing: SeededListing;
let ready = false;

/** A question nobody else's run could have asked. */
const QUESTION = `Is there parking nearby ${PREFIX}?`;
const ANSWER = `Twelve spaces behind the building ${PREFIX}.`;

test.describe('business Q&A', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    ready = true;
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    // Back where the seeder left it: every other spec runs against a database
    // where Q&A is off, which is the shipped state.
    await disableFlag('business_qa');
    await cleanUpAccounts(PREFIX);
    await cleanUp(PREFIX);
  });

  test('offers no Q&A tab while the flag is off', async ({ page }) => {
    test.skip(!ready, API_REQUIRED);
    await disableFlag('business_qa');

    await page.goto(`/biz/${listing.slug}`);

    // Not a cosmetic choice: with `business_qa` off every Q&A route answers
    // 503, so a tab would lead to "there is no questions section" on every
    // listing of every deployment that has not turned it on.
    await expect(page.getByRole('link', { name: 'Questions' })).toHaveCount(0);
  });

  test('a visitor reads the questions and is told to sign in to ask', async ({ page }) => {
    test.skip(!ready, API_REQUIRED);
    await enableFlag('business_qa');

    await page.goto(`/biz/${listing.slug}/qa`);

    await expect(page.getByTestId('qa-sign-in')).toBeVisible();
    // The AI panel costs a model call and needs a session; a signed-out reader
    // gets the human questions, which is the indexable part.
    await expect(page.getByTestId('qa-ai')).toHaveCount(0);
  });

  test('somebody asks, somebody else answers, and the page says who', async ({ browser }) => {
    test.skip(!ready, API_REQUIRED);
    test.setTimeout(240_000);
    await enableFlag('business_qa');

    const asker = freshAccount();
    const answerer = freshAccount();

    // Two browser contexts: the two halves of this criterion are two people,
    // and `canVote` is false on your own answer — one context could not prove
    // the vote at all.
    const askerContext = await browser.newContext();
    const answererContext = await browser.newContext();

    try {
      const askerPage = await askerContext.newPage();
      await registerThroughForm(askerPage, asker);

      await askerPage.goto(`/biz/${listing.slug}/qa`);
      const askForm = askerPage.getByRole('form', { name: 'Ask this listing a question' });
      await askForm.getByLabel('Your question').fill(QUESTION);
      await askForm.getByRole('button', { name: 'Ask' }).click();

      await expect(askerPage.getByText(QUESTION).filter({ visible: true })).toBeVisible();
      // The asker follows their own question, so the control is already pressed.
      await expect(
        askerPage.getByRole('button', { name: 'Following' }).filter({ visible: true }),
      ).toHaveAttribute('aria-pressed', 'true');

      const answererPage = await answererContext.newPage();
      await registerThroughForm(answererPage, answerer);

      await answererPage.goto(`/biz/${listing.slug}/qa`);
      /*
       * `exact: true`, and that is not pedantry.
       *
       * `getByRole`'s `name` is a **substring** match by default, so
       * `{ name: 'Answer' }` also matches the AI panel's "Get an answer" —
       * which sits above this on the page, so `.first()` pressed that one and
       * the composer never opened. The failure looked like "the answer form
       * does not render".
       */
      await answererPage.getByRole('button', { name: 'Answer', exact: true }).first().click();
      const answerForm = answererPage.getByRole('form', { name: 'Answer this question' });
      await answerForm.getByLabel('Your answer').fill(ANSWER);
      await answerForm.getByRole('button', { name: 'Post answer' }).click();

      /*
       * The answer **card**, not the text.
       *
       * `getByText(ANSWER)` matched the composer's own textarea, so it passed
       * while the page still said "No answers yet" — the whole re-render was
       * missing and every assertion short of this one was blind to it.
       */
      const answerCard = answererPage.getByTestId('qa-answer').filter({ hasText: ANSWER });
      await expect(answerCard).toHaveCount(1);
      await expect(answererPage.getByTestId('qa-unanswered')).toHaveCount(0);

      /*
       * Neither of them is the business, so neither answer carries the owner
       * badge. Asserted rather than assumed: a card that rendered the badge
       * unconditionally would look right in a screenshot of a shop answering
       * its own question and would be a lie about every other answer.
       */
      await expect(answererPage.getByTestId('qa-owner-badge')).toHaveCount(0);

      // Your own answer offers no vote — a count you can move yourself is not
      // a signal, and the API refuses it.
      await expect(answerCard.getByRole('button', { name: /helpful/iu })).toHaveCount(0);
      // …and the count is still shown, because a number is information.
      await expect(answerCard.getByText(/found this helpful|helpful vote/iu)).toBeVisible();

      // The asker can, and the count comes back from the server.
      await askerPage.reload();
      const vote = askerPage.getByRole('button', { name: /helpful/iu }).filter({ visible: true });
      await expect(vote).toBeVisible();
      await vote.first().click();
      await expect(askerPage.getByRole('button', { name: /Helpful · 1/iu })).toBeVisible();
    } finally {
      await askerContext.close();
      await answererContext.close();
    }
  });

  test('the question has its own page, at the path the notice deep-links to', async ({
    browser,
  }) => {
    test.skip(!ready, API_REQUIRED);
    test.setTimeout(180_000);
    await enableFlag('business_qa');

    const account = freshAccount();
    const context = await browser.newContext();

    try {
      const page = await context.newPage();
      await registerThroughForm(page, account);

      await page.goto(`/biz/${listing.slug}/qa`);
      const askForm = page.getByRole('form', { name: 'Ask this listing a question' });
      await askForm.getByLabel('Your question').fill(`${QUESTION} (thread)`);
      await askForm.getByRole('button', { name: 'Ask' }).click();

      const link = page.getByRole('link', { name: `${QUESTION} (thread)` });
      await expect(link).toBeVisible();

      /*
       * `businessQuestionPath` and the seeded template's `deep_link_tpl` are
       * the same path (`/biz/{{businessSlug}}/qa/{{questionId}}`), so this
       * asserts the shape the notification will send people to — the thing
       * PRD §12 q541 found sixty-eight seeded rows getting wrong.
       */
      await expect(link).toHaveAttribute(
        'href',
        new RegExp(`^/biz/${listing.slug}/qa/[0-9a-f-]{36}$`, 'u'),
      );

      await link.click();
      await expect(
        page.getByRole('link', { name: 'All questions about this listing' }),
      ).toBeVisible();
      await expect(page.getByText(`${QUESTION} (thread)`).filter({ visible: true })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('the AI answer says it has none rather than an error', async ({ browser }) => {
    test.skip(!ready, API_REQUIRED);
    test.setTimeout(180_000);
    await enableFlag('business_qa');

    const account = freshAccount();
    const context = await browser.newContext();

    try {
      const page = await context.newPage();
      await registerThroughForm(page, account);
      await page.goto(`/biz/${listing.slug}/qa`);

      await expect(page.getByTestId('qa-ai')).toBeVisible();
      await page
        .getByTestId('qa-ai')
        .getByLabel('What do you want to know?')
        .fill('Do they take walk-ins?');
      await page.getByTestId('qa-ai').getByRole('button', { name: 'Get an answer' }).click();

      /*
       * `ai_business_qa` is off and `qa.rag_prompt_key` ships unregistered, so
       * `available: false` is the shipped answer — which is the point. Six
       * different causes collapse into one because no reader could act on the
       * difference, and the panel says so and points at the human questions
       * instead of rendering an error the reader cannot fix.
       */
      await expect(page.getByTestId('qa-ai-unavailable')).toBeVisible();
      await expect(page.getByTestId('qa-ai-answer')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
