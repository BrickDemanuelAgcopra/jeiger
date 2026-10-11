/**
 * P83d acceptance criterion: **the six routes nothing called** (`SRCH-2`,
 * `SRCH-4`, feature map §5).
 *
 * `/search/suggest`, `/search/trending`, `?nl=true`, `/search/voice`,
 * `/discovery` and `/discovery/related` all shipped in P83b and P83e with no
 * client. What this asserts is the seam between them and the page — the parts
 * that are this app's decisions rather than the API's:
 *
 * - the browse state **adds** bands and keeps the filter panel;
 * - `near_you` with no point renders an invitation, not an empty band;
 * - the natural-language switch is a link, so it is in the URL;
 * - voice is offered to a session and hidden without one.
 *
 * ## What it does not assert
 *
 * That a shelf has anything in it. The shelves read OpenSearch, the local
 * indexer is not always running, and a spec that required indexed documents
 * would fail for a reason that has nothing to do with the surface — the same
 * reason `search.spec.ts` skips its result assertions when nothing is
 * indexed. The bands' *presence* is what this app decides; their contents are
 * `apps/api`'s, proven there against a real cluster.
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, hydrated, registerThroughForm } from './support/api';

test.describe('discovery and the search field', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
  });

  test('browse adds the bands and keeps the filter panel', async ({ page }) => {
    await page.goto('/search');

    /*
     * Both, and that is the point. The first version of this page replaced the
     * search with the bands, which took the filter panel and the result count
     * with it — so somebody who wanted to filter without typing had nowhere to
     * begin.
     */
    await expect(page.getByRole('heading', { name: 'Filters' })).toBeVisible();
    await expect(page.getByText(/result/iu).first()).toBeVisible();
    await expect(page.getByTestId('discovery-shelves')).toBeVisible();
  });

  test('"Near you" asks for a location rather than showing an empty band', async ({ page }) => {
    await page.goto('/search');

    /*
     * `unavailableReason: 'location_required'` is a *different* statement from
     * an empty shelf: "nothing is near you" is a claim the platform cannot
     * make without knowing where you are.
     */
    await expect(page.getByTestId('shelf-near_you')).toBeVisible();
    await expect(page.getByTestId('location-required')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Use my location' })).toBeVisible();
  });

  test('the bands go away once something is asked', async ({ page }) => {
    await page.goto('/search?q=izakaya');

    await expect(page.getByTestId('discovery-shelves')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Filters' })).toBeVisible();
  });

  test('"people also search for" is not called that', async ({ page }) => {
    await page.goto('/search?q=izakaya');

    /*
     * The relation is result-set overlap, not co-occurrence: nothing here
     * attributes a search to an account or a session (PRD §12 q67, q574). The
     * strip is absent on a fresh database — the nightly build has nothing to
     * work from — so this asserts the *heading* is never the claim about
     * people, whichever state it is in.
     */
    await expect(page.getByRole('heading', { name: /people also search/iu })).toHaveCount(0);
  });

  test('the natural-language switch is a link, so the search is still the URL', async ({
    page,
  }) => {
    await page.goto('/search?q=cheap%20italian');

    const toggle = page.getByTestId('nl-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('href', /nl=true/u);

    await toggle.click();
    await expect(page).toHaveURL(/nl=true/u);

    // And off again, from the same control — a switch that only goes one way
    // is a trap, and the URL is what says which way it is.
    await expect(page.getByTestId('nl-toggle')).not.toHaveAttribute('href', /nl=true/u);
  });

  test('voice search is offered to a session and hidden without one', async ({ browser }) => {
    test.setTimeout(180_000);

    const anonymous = await browser.newContext();
    try {
      const page = await anonymous.newPage();
      await page.goto('/search');
      /*
       * Hidden, not disabled. `POST /search/voice` needs a session for a
       * reason that is money rather than privacy (q570), and typing works
       * signed out — a disabled microphone with no explanation is worse than
       * no microphone.
       */
      await expect(page.getByTestId('voice-search')).toHaveCount(0);
    } finally {
      await anonymous.close();
    }

    const signedIn = await browser.newContext();
    try {
      const page = await signedIn.newPage();
      await registerThroughForm(page, freshAccount());
      await page.goto('/search');
      await expect(page.getByTestId('voice-search')).toBeVisible();
    } finally {
      await signedIn.close();
    }
  });

  test('the suggestion panel asks the platform, not only this browser', async ({ page }) => {
    /*
     * The served half. `search.suggestions` ships enabled with a floor of five
     * searches, so a local database answers nothing — which is why this
     * asserts the **request** rather than a suggestion: that the field asks
     * `/api/search/suggest` at all is this app's decision, and what comes back
     * is the API's (`isPublishableQueryText` plus the floor, q569).
     */
    await page.goto('/search');

    const asked = page.waitForRequest((request) => request.url().includes('/api/search/suggest'), {
      timeout: 10_000,
    });

    // Typed before React owned the field, the change never reached it and
    // nothing was asked: WebKit's first try in two CI runs (TASK-108g).
    await hydrated(page, 'input[role="combobox"]');
    await page.getByRole('combobox').fill('izakaya');
    const request = await asked;

    expect(new URL(request.url()).searchParams.get('q')).toBe('izakaya');
    // No token: the list is the same for everybody in a region, and attaching
    // a person to a prefix would buy nothing.
    expect(request.headers()['authorization']).toBeUndefined();
  });
});
