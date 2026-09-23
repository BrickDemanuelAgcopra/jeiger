/**
 * P85f's two consumer surfaces, in a browser (`MED-1`, `REV-2`, `REV-3`).
 *
 * 1. **The guest experience survey** at `/survey?t=` — read signed out,
 *    answered once, and the assertion is the **row**, not the thank-you page.
 * 2. **The Private Detector's cover** on a listing's gallery — and the claim
 *    worth making about it is not "it looks blurred": it is that the
 *    full-size picture **is not in the document** until somebody asks, and
 *    that the report a cover offers reaches `media_reports`.
 *
 * ## The survey is tested signed out, which is the point of it
 *
 * A party of four has one reservation and four opinions, so the link is the
 * whole identity and there is no signed-in twin. P85d's own header says the
 * same thing from the API side; this is the half that proves a browser with no
 * cookie can answer.
 *
 * ## The fixtures stand in for the SMS
 *
 * The real token exists in plaintext only in the message it is rendered into.
 * `plantGuestSurvey` mints one the way `SurveyService.send` does and hands the
 * plaintext back — `plantInvitationLink`'s precedent, for the same reason.
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUp,
  cleanUpAccounts,
  cleanUpGuestSurveys,
  clearMediaSensitive,
  DATABASE_REQUIRED,
  databaseIsLocal,
  guestSurveyRow,
  markMediaSensitive,
  mediaReportCount,
  plantGuestSurvey,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p85fweb';

let listing: SeededListing;
let sensitiveIds: readonly string[] = [];

test.describe('the guest experience survey (REV-3)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpGuestSurveys(listing.businessId);
    await cleanUp(PREFIX);
  });

  test('a forged token is a sentence, not a 404', async ({ page }) => {
    await page.goto('/survey?t=not-a-real-token');

    // Not `notFound()`: somebody who mistyped a texted link deserves a
    // sentence. And a forged token is the same answer as an unknown one, so a
    // guesser learns nothing from the difference.
    await expect(page.getByTestId('survey-not_found')).toBeVisible();

    // The same page with no token at all, which is what a truncated SMS gives.
    await page.goto('/survey');
    await expect(page.getByTestId('survey-not_found')).toBeVisible();
  });

  test('an expired link still reads, and says so', async ({ page }) => {
    const survey = await plantGuestSurvey({
      prefix: PREFIX,
      businessId: listing.businessId,
      guestName: `${PREFIX} Ada`,
      expired: true,
    });

    await page.goto(`/survey?t=${encodeURIComponent(survey.token)}`);

    // Reading never spends it and never refuses it — only the *answer* is 410.
    await expect(page.getByTestId('survey-expired')).toBeVisible();
    await expect(page.getByTestId('survey-form')).toHaveCount(0);
  });

  test('a guest with no account answers it, and the row is what it says', async ({ page }) => {
    const survey = await plantGuestSurvey({
      prefix: PREFIX,
      businessId: listing.businessId,
      guestName: `${PREFIX} Grace`,
      partySize: 4,
    });

    // Signed out, deliberately: the default Playwright context has no session.
    await page.goto(`/survey?t=${encodeURIComponent(survey.token)}`);
    await expect(page.getByTestId('survey-form')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(listing.name);

    /*
     * One control at a time. `fill()` and `check()` focus before they act, so
     * a group filled with `Promise.all` races and lands empty (P81b, twice).
     */
    await page
      .getByRole('group', { name: /the food/iu })
      .getByRole('radio', { name: '5' })
      .check();
    await page
      .getByRole('group', { name: /the service/iu })
      .getByRole('radio', { name: '4' })
      .check();
    await page
      .getByRole('group', { name: /recommend/iu })
      .getByRole('radio', { name: '9', exact: true })
      .check();
    await page.getByLabel(/anything else/iu).fill(`${PREFIX} the risotto`);

    await page.getByRole('button', { name: /^send$/iu }).click();

    // The answer navigates to a page that reads nothing and carries no token.
    await page.waitForURL(/\/survey\/thanks$/u, { timeout: 60_000 });
    await expect(page.getByTestId('survey-thanks')).toBeVisible();
    expect(page.url(), 'the landing page carries no token').not.toContain('t=');

    /*
     * The assertion is the **row**. A thank-you page renders whether or not
     * anything was stored — P83d's rule, and the third prompt in a row where
     * asserting the screen would have passed over a defect.
     */
    const row = await guestSurveyRow(survey.surveyId);
    expect(row?.status).toBe('answered');
    expect(row?.ratings).toEqual({ food: 5, service: 4 });
    expect(row?.nps).toBe(9);
    expect(row?.comment).toContain('risotto');
  });

  test('a second answer on the same link is refused, and says why', async ({ page }) => {
    const survey = await plantGuestSurvey({
      prefix: PREFIX,
      businessId: listing.businessId,
      guestName: `${PREFIX} Alan`,
      answered: true,
    });

    await page.goto(`/survey?t=${encodeURIComponent(survey.token)}`);

    // Answered is a state the read reports, so the form never renders — the
    // 409 exists for the race, not for this.
    await expect(page.getByTestId('survey-answered')).toBeVisible();
    await expect(page.getByTestId('survey-form')).toHaveCount(0);
  });
});

test.describe('the Private Detector’s cover (MED-1)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    sensitiveIds = await markMediaSensitive('business', listing.businessId);
    expect(sensitiveIds.length, 'the listing has photographs to cover').toBeGreaterThan(0);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    // A covered photograph left behind would change what every other spec sees
    // of this listing.
    await clearMediaSensitive(sensitiveIds);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test('a covered photograph is not in the document until it is asked for', async ({ page }) => {
    await page.goto(`/biz/${listing.slug}/photos`);

    const cover = page.locator('[data-sensitive="covered"]').first();
    await expect(cover).toBeVisible();

    /*
     * The claim. A CSS blur over the real `<img>` would have downloaded it,
     * decoded it and put it one devtools toggle away — so what is asserted is
     * that the widest rung's URL is **absent from the DOM**, and that the only
     * picture present is the thumbnail the cover draws.
     */
    const sources = await page
      .locator('img')
      .evaluateAll((images) => images.map((image) => image.getAttribute('src') ?? ''));
    expect(sources.some((src) => src.includes('-large.webp'))).toBe(false);
    expect(sources.some((src) => src.includes('-thumb.webp'))).toBe(true);

    // And a covered tile is not the button that opens the full-screen viewer:
    // opening it on a photograph nobody asked to see is the thing the cover
    // exists to prevent.
    await expect(page.getByRole('button', { name: /view anyway/iu }).first()).toBeVisible();
  });

  test('“View anyway” reveals it, and reaches no server to do it', async ({ page }) => {
    const calls: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') calls.push(`${request.method()} ${request.url()}`);
    });

    await page.goto(`/biz/${listing.slug}/photos`);
    const covered = await page.locator('[data-sensitive="covered"]').count();
    await page
      .getByRole('button', { name: /view anyway/iu })
      .first()
      .click();

    /*
     * The gallery's revealed tile is the ordinary thumbnail button, not a
     * revealed cover — uncovering is what *turns* a tile into one, which is
     * how the lightbox stays unreachable for a picture nobody asked to see.
     * So the assertion is that one cover is gone and the real picture has
     * arrived, rather than that a `revealed` wrapper exists.
     */
    await expect(page.locator('[data-sensitive="covered"]')).toHaveCount(covered - 1);
    await expect
      .poll(async () =>
        page
          .locator('img')
          .evaluateAll((images) =>
            images.some((image) => (image.getAttribute('src') ?? '').includes('-large.webp')),
          ),
      )
      .toBe(true);

    // There is no reveal route, no acknowledgement record and no per-viewer
    // state on the server — so uncovering a photograph writes nothing.
    expect(calls, 'revealing a photograph writes nothing').toEqual([]);
  });

  test('a signed-in viewer reports a covered photograph, and the report is a row', async ({
    page,
  }) => {
    const account = freshAccount();
    account.displayName = `${PREFIX} ${account.displayName}`;
    await registerThroughForm(page, account);

    await page.goto(`/biz/${listing.slug}/photos`);
    await page
      .getByRole('button', { name: /^report$/iu })
      .first()
      .click();

    // `report_reasons` ships empty — no design document names one — so the
    // form is the free-text fallback every other report form in this app has.
    await page.getByLabel(/^reason$/iu).fill('sexual_content');
    await page.getByRole('button', { name: /send report/iu }).click();

    await expect(page.getByText(/a moderator will look at this/iu)).toBeVisible();

    const mediaId = sensitiveIds[0] ?? '';
    await expect
      .poll(async () => mediaReportCount(mediaId), { timeout: 15_000 })
      .toBeGreaterThan(0);
  });
});
