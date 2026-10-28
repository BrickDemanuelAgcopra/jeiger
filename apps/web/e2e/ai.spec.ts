/**
 * P84e acceptance: **the consumer site's five AI surfaces, in a browser**
 * (`AI-1`, `EVT-3`, `BIZ-6`, `PROF-4`, `HOME-5`; feature map §33).
 *
 * ## What can be proved here, and what cannot
 *
 * This repository has no vendor credential, so **no model can be asked**:
 * every feature that generates text answers its "nothing to show" branch, and
 * `apps/admin`'s `ai.spec.ts` says the same thing about `POST
 * /events/ai-generate`, which refuses identically (503 `ai_unavailable`)
 * whether the prompt is missing or the provider is unconfigured.
 *
 * So the surfaces split in two, and each half is proved the way it can be:
 *
 * - **Stored text** — the listing digest — is *planted*, the way
 *   `api-worker`'s nightly job leaves it, and the spec asserts that it
 *   renders, that it says a machine wrote it, and that **`ai.enabled = false`
 *   withdraws it**. That last one is feature map §33's own last row and is the
 *   half nobody could check before this task, because nothing rendered a
 *   digest.
 * - **Synchronous asks** — the description button, the planner, gift ideas,
 *   profile guidance and photo feedback — are *pressed*, and the spec asserts
 *   the refusal each one is meant to show. That is not a consolation prize:
 *   all five ship with their prompt named and unregistered (PRD §12 q586,
 *   q592, q593), so the refusal is the state every real deployment starts in
 *   and the one a reader will actually meet.
 *
 * ## Three things only running it finds
 *
 * `event.ai_generate` was sold to the **organizer** audience alone, and there
 * is no organizer default plan — so `apps/web`'s description button and the
 * planner were unreachable by construction for every account the consumer site
 * has (`venue.book`'s bug, second sighting; the key now carries `consumer`).
 * `photo.insights` and `gift.send` are consumer keys that no plan grants on a
 * fresh database. And `uty` is a claim on the access token, so an account
 * promoted after it signed in keeps the audience it registered with — which is
 * why no fixture here promotes one.
 *
 * Needs api-core and its stores; skips with the commands otherwise.
 */

import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowAiGeneration,
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpBusinessDigests,
  cleanUpEvents,
  clearConfig,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  grantConsumerCapability,
  plantBusinessDigest,
  reindexBusinesses,
  restoreDateEventMatchRule,
  revokeAiGeneration,
  revokeConsumerCapability,
  seedListing,
  setConfig,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p84ai';

const SUMMARY = 'A small charcoal counter with a short sake list, busiest between seven and nine.';
const HIGHLIGHT = 'the charcoal-grilled skewers';
const OFFERING = 'Binchōtan skewers';

let listing: SeededListing;

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

test.describe('the consumer AI surfaces (P84e)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    /*
     * Into the search index here, under this hook's budget, not inside the
     * digest test: the reindex is a synchronous child process of ~15–18 s on
     * CI, and inline it took the 30 s test timeout down with whichever
     * assertion came next (run 40461496668, chromium and webkit; TASK-199c).
     * The card reads its digest at query time, so indexing before the digest
     * exists changes nothing the test checks.
     */
    reindexBusinesses();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    /*
     * The grants come off here rather than at the end of the test that made
     * them. A cell left on the consumer default plan is not inert: the next
     * run's "before the grant, `can()` refuses at `plan`" assertion would meet
     * a granted capability and fail — which is how a failed run poisons the
     * one after it, and how this spec spent two runs blaming the wrong thing.
     */
    await revokeAiGeneration();
    await revokeConsumerCapability('gift.send');
    await revokeConsumerCapability('photo.insights');
    await cleanUpBusinessDigests([listing?.businessId ?? '']);
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    await disableFlag('ai_business_digest');
    await disableFlag('ai_event_planner');
    await disableFlag('ai_gift_suggestions');
    await disableFlag('ai_photo_feedback');
    await disableFlag('gift_this');
    await disableFlag('date_events');
    await disableFlag('rps_challenge');
    await restoreDateEventMatchRule();
    await clearConfig('ai.enabled');
  });

  /* ------------------------------------------------------- the stored half */

  test('a listing digest renders, is attributed, and the kill switch withdraws it', async ({
    page,
  }) => {
    // Nothing yet: `ai_business_digest` ships off and no job has run.
    await page.goto(`/biz/${listing.slug}`);
    await expect(page.getByTestId('ai-digest')).toHaveCount(0);

    await plantBusinessDigest(listing.businessId, {
      summary: SUMMARY,
      // The review id need not resolve: the read tolerates a highlight whose
      // review has been erased, and the next rebuild removes it.
      highlights: [{ text: HIGHLIGHT, reviewId: '11111111-2222-4333-8444-555555555555' }],
      offerings: [{ productId: listing.productId, name: OFFERING, why: 'named in nine reviews' }],
    });

    // Still nothing: the row exists and the flag is off, which is one of the
    // three states the API collapses into `digest: null`.
    await page.goto(`/biz/${listing.slug}`);
    await expect(page.getByTestId('ai-digest')).toHaveCount(0);

    await enableFlag('ai_business_digest');
    await page.goto(`/biz/${listing.slug}`);

    const digest = shown(page, 'ai-digest');
    await expect(digest).toBeVisible();
    await expect(digest).toContainText(SUMMARY);
    await expect(digest).toContainText(HIGHLIGHT);
    await expect(digest).toContainText(OFFERING);
    // §33: it is a machine's reading of what *other people* said, so the page
    // says so rather than letting it read as the business's own words.
    await expect(shown(page, 'ai-attribution')).toContainText('Summarised by AI');
    await expect(digest.getByRole('link', { name: 'Read the reviews' })).toHaveAttribute(
      'href',
      `/biz/${listing.slug}/reviews`,
    );
    // The listing's own description is still there, beside it and not replaced.
    await expect(page.getByRole('heading', { name: 'About' })).toBeVisible();

    /* --- The same digest on a result card (BIZ-6, PRD §12 q589) ------------- */
    /*
     * The card is decorated from `business_ai_digests` at query time rather
     * than indexed, so the listing only has to *be* in the index. The summary
     * **replaces** the matched fragments, which is what `SearchResultCard`'s
     * `snippet` has said it would since P21, and the offerings ride the
     * `business` block beside it. The listing went into the index in
     * `beforeAll`.
     */
    await page.goto(`/search?q=${encodeURIComponent(listing.name)}`);
    // `BusinessCard` is a `Card`, not an `<article>` — the masonry's product
    // cards are the ones with that role.
    const card = page.locator('[data-slot="business-card"]').filter({ hasText: listing.name });
    await expect(card).toContainText(SUMMARY);
    await expect(card).toContainText(`Popular: ${OFFERING}`);

    /* --- The kill switch (feature map §33, ADR-097 §5) ---------------------- */
    await setConfig('ai.enabled', false);
    await page.goto(`/biz/${listing.slug}`);
    await expect(page.getByTestId('ai-digest')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'About' })).toBeVisible();

    // And withdrawn from the card in the same breath: one switch, every
    // surface, which is what "disable AI globally" means.
    await page.goto(`/search?q=${encodeURIComponent(listing.name)}`);
    const plainCard = page.locator('[data-slot="business-card"]').filter({ hasText: listing.name });
    await expect(plainCard).not.toContainText(SUMMARY);
    await expect(plainCard).not.toContainText('Popular:');

    await clearConfig('ai.enabled');
  });

  /* --------------------------------------------------- the asked-for half */

  test('the description button and the planner both hand back one refusal', async ({ page }) => {
    test.setTimeout(180_000);

    const account = freshAccount();
    account.displayName = `${PREFIX} ${account.displayName}`;
    await registerThroughForm(page, account);
    const userId = await userIdByDisplayName(account.displayName);

    /*
     * Before the grant, neither control exists — `allowAi` is
     * `can('event.ai_generate')`, and on a fresh database that denies at
     * `plan` for everybody. The planner section is not in the nav either.
     */
    /*
     * A **Date Event**, not a Meetup, and that is a local-database decision
     * rather than a product one: `event.create.meetup` still carries P57's
     * pilot `geo_feature_rules` row on this machine, which makes it an
     * allow-list and refuses every caller whose country the edge did not
     * supply. `event.create.date` is gated by a flag instead, which a fixture
     * can turn on. A Date Event also has a cost share, so the planner's split
     * section is the one with names beside it.
     */
    await allowEventCreation(userId, { dateMode: true });
    await allowAiGeneration(userId);
    await enableFlag('ai_event_planner');

    await page.goto('/events/new');
    const kind = page.getByLabel('Date Event', { exact: true });
    if ((await kind.count()) > 0) await kind.check();
    await page.getByLabel('Title').fill(`${PREFIX} skewers`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);

    const details = page.getByRole('form', { name: 'Event details' });
    await details.getByLabel('Date').fill(daysAhead(7));
    await details.getByLabel('Start time').fill('19:00');
    await details.getByLabel('Duration (minutes)').fill('120');
    await details.getByLabel('Time zone').selectOption('Europe/London');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();

    /* --- `POST /events/ai-generate`, driven in a browser for the first time - */
    await page.getByLabel('Describe the event in a sentence').fill('skewers and sake');
    await page.getByRole('button', { name: 'Write a description for me' }).click();
    await expect(
      page.getByText('A description could not be written just now. Please try again.'),
    ).toBeVisible({ timeout: 30_000 });

    /* --- `POST /events/:id/ai-plan` ---------------------------------------- */
    await expect(page.getByRole('heading', { name: 'Plan it with AI' })).toBeVisible();
    await page.getByRole('button', { name: 'Suggest a plan' }).click();
    await expect(
      page.getByText(
        'No plan could be suggested just now. You can still choose a venue, products and a split yourself.',
      ),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('ai-plan')).toHaveCount(0);
  });

  test('gift ideas and the profile insights each say they have nothing', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);

    const account = freshAccount();
    account.displayName = `${PREFIX} ${account.displayName}`;
    await registerThroughForm(page, account);
    const userId = await userIdByDisplayName(account.displayName);

    // Somebody to have ideas *about*, in their own context — a profile is only
    // readable to a signed-in visitor, and one with no `profiles` row is a 404.
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    const recipient = freshAccount();
    recipient.displayName = `${PREFIX} ${recipient.displayName}`;
    await registerThroughForm(otherPage, recipient);
    await otherPage.goto('/profile');
    await otherPage.getByRole('textbox', { name: 'About you' }).fill('Collects woodworking tools.');
    await otherPage.getByRole('button', { name: 'Save changes' }).click();
    await expect(otherPage.getByText('Saved.')).toBeVisible();
    const recipientId = await userIdByDisplayName(recipient.displayName);
    await other.close();

    /*
     * Both keys are consumer booleans gated by a flag that ships off
     * (`gift_this`, `ai_photo_feedback`) and granted by no plan on a fresh
     * database (PRD §12 q33). So a fresh deployment refuses at `flag`, and an
     * operator who turns the flag on refuses at `plan` — two different answers
     * and, since P84e, two different sentences, because only one of them is
     * something the reader can act on.
     */
    await enableFlag('gift_this');
    await enableFlag('ai_photo_feedback');
    await enableFlag('ai_gift_suggestions');

    /*
     * A brand-new account has **no `profiles` row** until its first write, and
     * both `/u/:userId` and `/profile/preview` answer 404 until there is one —
     * so the bio is saved before either page is opened, rather than after.
     */
    await page.goto('/profile');
    await page.getByRole('textbox', { name: 'About you' }).fill(`${PREFIX} likes skewers.`);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();

    /* --- `GET /gifts/suggestions`, on somebody else's profile --------------- */
    // Somebody else's: `viewerRelation === 'self'` draws no panel, because
    // nobody buys themselves a present.
    await page.goto(`/u/${userId}`);
    await expect(page.getByRole('button', { name: 'Suggest gift ideas' })).toHaveCount(0);

    await page.goto(`/u/${recipientId}`);
    // No cell yet: `can()` refuses at `plan`, and the panel says so rather
    // than claiming the platform has no ideas about this person.
    await page.getByRole('button', { name: 'Suggest gift ideas' }).click();
    await expect(shown(page, 'gift-ideas-denied')).toHaveText(
      'Gift ideas are part of a paid plan.',
      { timeout: 30_000 },
    );

    await grantConsumerCapability('gift.send', true, userId);
    await page.reload();
    await page.getByRole('button', { name: 'Suggest gift ideas' }).click();
    await expect(shown(page, 'gift-ideas-unavailable')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gift-ideas')).toHaveCount(0);
    await expect(page.getByTestId('gift-ideas-denied')).toHaveCount(0);

    /* --- The two profile routes, beside the preview ------------------------- */
    await page.goto('/profile/preview');
    await expect(page.getByRole('heading', { name: 'How to improve this' })).toBeVisible();
    await page.getByRole('button', { name: 'Suggest improvements' }).click();
    await expect(shown(page, 'profile-ai-denied')).toHaveText(
      'These suggestions are part of a paid plan.',
      { timeout: 30_000 },
    );

    await grantConsumerCapability('photo.insights', true, userId);
    await page.reload();
    await page.getByRole('button', { name: 'Suggest improvements' }).click();
    await expect(shown(page, 'profile-guidance-unavailable')).toBeVisible({ timeout: 30_000 });

    // With no photos the button is disabled and the page says why, rather than
    // offering an ask that could only ever come back empty.
    await expect(page.getByRole('button', { name: 'Check my photos' })).toBeDisabled();
    await expect(page.getByText('Add a photo first.')).toBeVisible();
  });
});
