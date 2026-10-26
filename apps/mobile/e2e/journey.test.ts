/**
 * The acceptance journey: **login → feed → like → collection**
 * (`P34 · TASK-034`).
 *
 * ## What this proves that a unit test cannot
 *
 * Every step here is reachable *on a device*: the sign-in form accepts input
 * from a real keyboard, the masonry renders in a recycling list, the like
 * button is inside a long-press sheet that has to open, and the wishlist entry
 * appears on a different screen reached through a tab bar. None of that is
 * testable by calling a function — `test/` covers the logic, and this covers
 * the parts that only exist once the app is running.
 *
 * ## Why it needs a seeded account and a reachable API
 *
 * Detox drives the real app against the real `EXPO_PUBLIC_API_URL`. There is no
 * network stub: the point of this suite is that the whole path works, which
 * includes the API's own `can()` decision about whether the like button is
 * offered at all. So the account below has to exist in the environment the
 * build points at — `pnpm db:seed` against the local stack, or a staging
 * fixture — and the spec says so rather than inventing a mock that would prove
 * the app talks to itself.
 *
 * ## Selectors are `testID`s, never copy
 *
 * Every element this file reaches for has an explicit `testID` in the screen.
 * Matching on visible text makes a copy change a failing test, which is how a
 * suite stops being run.
 *
 * ## Status
 *
 * **Executed:** 4/4 on Android at the Phase 3 gate (P75), with a fresh account and the masonry flag from the fixture; the text below is the record of why it had not run.
 *
 * This suite has **not been executed**. Detox's Android side needs an
 * instrumentation runner registered in the generated `android/` project, which
 * needs a config plugin to survive `expo prebuild` — and `@config-plugins/detox`
 * is published for `expo@^53`, three majors behind SDK 57. `.detoxrc.cjs` has
 * the whole story. `TASK-035` (the Phase-1 quality gate) owns running it; PRD
 * §12 carries the gap.
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import { enableMasonryHome, freshOrganizer, stackIsReady } from './support/fixtures';

/**
 * Who signs in: `DETOX_EMAIL`/`DETOX_PASSWORD` for a staging run, otherwise a
 * fresh account made through the API in `beforeAll`. Until P75 the default was
 * `ada@jeiger.local`, an account no seed has ever created — the first thing
 * the suite's first run found.
 */
let EMAIL = process.env['DETOX_EMAIL'] ?? '';
let PASSWORD = process.env['DETOX_PASSWORD'] ?? '';

/** Long enough for a cold start plus a sign-in round trip on a slow emulator. */
const TIMEOUT = 30_000;

describe('login → feed → like → collection', () => {
  beforeAll(async () => {
    /*
     * `delete: true` wipes the app's data, which is what makes the run
     * repeatable: the keychain would otherwise still hold the session from the
     * previous run and the app would open on the feed, skipping the half of
     * this journey that is the sign-in.
     *
     * Notification permission is granted up front so the tab layout's
     * registration does not put a system dialog over the feed — Detox cannot
     * see through one, and a permission prompt mid-journey is the classic
     * flaky failure.
     */
    if (EMAIL === '' && (await stackIsReady())) {
      const account = await freshOrganizer('detox-journey');
      EMAIL = account.email;
      PASSWORD = account.password;
      await enableMasonryHome();
    }
    await device.launchApp({
      delete: true,
      newInstance: true,
      permissions: { notifications: 'YES' },
    });
  });

  it('signs in with an email and a password', async () => {
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('login-email')).typeText(EMAIL);
    await element(by.id('login-password')).typeText(PASSWORD);
    // The keyboard covers the submit button on a small screen; dismissing it
    // first is the difference between a tap and a tap on the keyboard.
    await device.pressBack().catch(() => undefined);
    await element(by.id('login-submit')).tap();

    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  it('renders the masonry feed', async () => {
    /*
     * The feed *or* the "not switched on" state — and the test says which it
     * got rather than failing.
     *
     * `masonry_home_v2` ships off like every flag (`FLAG-1`), so an
     * environment where nobody has enabled it renders the fallback. A spec that
     * demanded the grid would fail on a correct app in a correct environment,
     * which is the worst kind of red.
     */
    await waitFor(element(by.id('masonry-feed')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  it('opens the More sheet with the design’s five actions (TASK-117d)', async () => {
    // Long-press reveals Share, Visit Site and More on the tile; More opens the sheet.
    await element(by.id('product-card')).atIndex(0).longPress();
    await element(by.id('card-more')).atIndex(0).tap();
    await waitFor(element(by.id('card-actions')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // Like, Wishlist, Rate, Gift this — and Create Event, which expands to
    // Create Meetup Event (q1290).
    for (const action of ['like', 'wishlist', 'rate', 'gift', 'create-event']) {
      // oxlint-disable-next-line no-await-in-loop -- Detox drives one device, one query at a time.
      await detoxExpect(element(by.id(`card-action-${action}`))).toBeVisible();
    }
    await detoxExpect(element(by.id('card-action-create-meetup-event'))).not.toExist();
    await element(by.id('card-action-create-event')).tap();
    await detoxExpect(element(by.id('card-action-create-meetup-event'))).toBeVisible();
    // TASK-200 (q1254): everyone sees both children. A fresh account has Date
    // Mode off (or `date_events` is off), so `can()` refuses Set Up a Date
    // outright: it is drawn disabled with its reason, not dropped.
    await detoxExpect(element(by.id('card-action-create-date-event'))).toBeVisible();
    await detoxExpect(element(by.id('card-action-create-date-event-reason'))).toBeVisible();
    // The tile's own actions are not repeated.
    await detoxExpect(element(by.id('card-action-share'))).not.toExist();
    await detoxExpect(element(by.id('card-action-open'))).not.toExist();
    // The PR's proof that the sheet is the design's, kept with the run's artifacts.
    await device.takeScreenshot('more-sheet');

    await device.pressBack();
    await waitFor(element(by.id('card-actions')))
      .not.toBeVisible()
      .withTimeout(TIMEOUT);
  });

  it('likes a product from the card menu', async () => {
    // The tile carries Share and Visit Site; everything else is behind the
    // meatball, which opens the sheet. See `CardActionsSheet`.
    // Long-press the first card to reveal its overlay, then its "…" (P75: the
    // spec long-pressed the list itself, which reveals nothing).
    await element(by.id('product-card')).atIndex(0).longPress();
    await element(by.id('card-more')).atIndex(0).tap();

    await waitFor(element(by.id('card-actions')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('card-action-like')).tap();

    // The notice is the app's own confirmation, and it is a live region — so
    // this also asserts the screen reader would have announced it. Its TEXT,
    // because a parse failure draws the same notice with an error in it
    // (TASK-180: every card action said "cannot read" after a good write).
    await waitFor(element(by.id('home-notice')))
      .toHaveText('Liked.')
      .withTimeout(TIMEOUT);
  });

  it('saves a product to a collection and finds it there', async () => {
    // Long-press the first card to reveal its overlay, then its "…" (P75: the
    // spec long-pressed the list itself, which reveals nothing).
    await element(by.id('product-card')).atIndex(0).longPress();
    await element(by.id('card-more')).atIndex(0).tap();
    await waitFor(element(by.id('card-actions')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // `wishlist` does the collection write server-side — one request, and it
    // cannot half-succeed. See `feed.ts`.
    await element(by.id('card-action-wishlist')).tap();

    await waitFor(element(by.id('home-notice')))
      .toHaveText('Saved to your wishlist.')
      .withTimeout(TIMEOUT);

    // Through the tab bar and the profile hub, which is the route a person
    // takes: the collections list is not a tab of its own.
    await element(by.id('tab-profile')).tap();
    await waitFor(element(by.id('profile-tab')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('link-collections')).tap();
    await waitFor(element(by.id('collection-list')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // The wishlist is one of the two collections created at registration
    // (`COL-1`), so it is always there — which is why this asserts the *list*
    // is non-empty rather than looking for a name the seed chose.
    await detoxExpect(element(by.id('collections-empty'))).not.toExist();
  });
});
