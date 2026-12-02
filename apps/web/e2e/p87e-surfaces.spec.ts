/**
 * P87e's two consumer surfaces, in a browser (`EVT-10`, `PROF-6`).
 *
 * 1. **The organizer's Event Boost** at `/events/:id/boost` — the screen that
 *    puts `EVT-10`'s purchase in front of somebody. Buying is not asserted
 *    here: this repository has no Stripe test keys, which `gifts.spec.ts`
 *    records for the same reason. What **is** asserted is everything up to the
 *    card — the switch, the catalogue, the price, who may buy, and what the
 *    screen says when it is somebody else's event or the payment cannot be
 *    taken.
 * 2. **Recommending a profile** — minted on `/u/:id`, read at `/r?t=` by the
 *    friend it was sent to, accepted once, and then listed at
 *    `/settings/recommendations` as accepted.
 *
 * ## The assertion is the row, not the sentence on screen
 *
 * P83d's rule, and it matters twice here. A link that says "Accepted" proves
 * nothing about `profile_recommendations.accepted_at`, and the accept is a
 * `redirect()` — so the claim is that the browser **lands on the profile**
 * and that the row says so.
 *
 * ## Three people, because a recommendation needs three
 *
 * A sender, a subject and a recipient. Alice recommending Bob to Cara is the
 * shape `PROF-6` describes, and the sender and the subject are both refused
 * their own link (`recommendation_own_link`) — which is what stops Alice
 * burning it by checking what it looks like.
 *
 * ## Bob needs a `profiles` row, and that is a finding
 *
 * `GET /profiles/:userId` answers **404 for an account that has never edited
 * its profile**, because the row is created lazily and a missing one is the
 * same answer as a block (PRD §12 q684). So `/u/:bobId` is the app's not-found
 * page for a fresh account — including the one `PROF-6`'s own accept redirects
 * to. The fixture seeds what registration does not write; the finding is
 * recorded rather than papered over.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUpAccounts,
  cleanUpAdPackages,
  cleanUpEvents,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  eventIdByTitle,
  allowEventCreation,
  plantAdPackage,
  recommendationsFrom,
  seedProfileRow,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p87e';
const PACKAGE_CODE = `${PREFIX}-boost-7`;
const TITLE = `${PREFIX} A night at the hall`;

/** A test id on the page the person is looking at (P52's note about Next). */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

async function signUp(page: Page): Promise<string> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  return userIdByDisplayName(account.displayName);
}

const daysAhead = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.describe('EVT-10 — an organizer boosts their own event (P87e)', () => {
  test.describe.configure({ mode: 'serial' });

  let organizer: Page;
  let other: Page;
  let organizerId = '';
  let eventId = '';

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpAdPackages(PREFIX);
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    /*
     * Explicitly off, not "off because a fresh database has them off". Both
     * ship disabled, and the first test below asserts what that state looks
     * like — so the spec has to *put* the machine in it rather than hope. A
     * walk against a live `api-core` left them on and this test passed for the
     * wrong reason until it did not.
     */
    await disableFlag('ads');
    await disableFlag('event_boost');

    organizer = await newPerson(browser);
    other = await newPerson(browser);
    organizerId = await signUp(organizer);
    await signUp(other);
    await allowEventCreation(organizerId, { dateMode: false });
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpAdPackages(PREFIX);
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await disableFlag('ads');
    await disableFlag('event_boost');
    await organizer?.context().close();
    await other?.context().close();
  });

  test('creates and publishes an event', async () => {
    await organizer.goto('/events/new');

    // The form draws radios only where `can()` allows more than one kind and
    // states the single one otherwise; both branches are driven, because a
    // spec that assumed either would be asserting about this machine.
    const choice = organizer.getByRole('radio', { name: 'Event', exact: true });
    if ((await choice.count()) > 0) await choice.check();

    await organizer.getByLabel('Title').fill(TITLE);
    await organizer.getByRole('button', { name: 'Continue' }).click();
    await organizer.waitForURL(/\/events\/[0-9a-f-]+\/edit$/u);
    eventId = await eventIdByTitle(TITLE);

    await organizer.getByLabel('Date', { exact: true }).fill(daysAhead(14));
    await organizer.getByLabel('Start time').fill('19:00');
    await organizer.getByLabel('Duration (minutes)').fill('120');
    await organizer.getByRole('button', { name: 'Save details' }).click();
    await expect(organizer.getByText('Details saved.')).toBeVisible();

    await shown(organizer, 'publish-event').click();
    await organizer.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
  });

  test('with the switches off, the screen says so and offers nothing to buy', async () => {
    /*
     * The `event_boost` flag sits on top of `ads` and **both ship off**, so
     * this is the state a fresh deployment is in. The catalogue route is
     * `@Public()` and ungated, which is exactly why the page asks
     * `/flags/evaluate` for itself: a screen that read only the packages
     * would draw a whole purchase form and refuse it on submit.
     */
    await organizer.goto(`/events/${eventId}/boost`);
    await expect(shown(organizer, 'boost-unavailable')).toBeVisible();
    await expect(shown(organizer, 'boost-form')).toHaveCount(0);
    // The list half is never gated — a boost already paid for must stay
    // visible and cancellable whatever an operator switches off.
    await expect(shown(organizer, 'boost-none')).toBeVisible();
  });

  test('with both on and a package on sale, the purchase form is offered', async () => {
    await enableFlag('ads');
    await enableFlag('event_boost');
    await plantAdPackage({ code: PACKAGE_CODE });

    await organizer.goto(`/events/${eventId}/boost`);
    await expect(shown(organizer, 'boost-unavailable')).toHaveCount(0);
    await expect(shown(organizer, 'boost-form')).toBeVisible();

    /*
     * **Paying is not driven here**, for the reason `gifts.spec.ts` records:
     * this repository has no Stripe test keys
     * (`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` for this app, `STRIPE_SECRET_KEY`
     * for the API). The form still renders — a price list is worth reading
     * without a card — and the button says why it cannot be pressed. The
     * purchase itself is proved in `ads.integration.test.ts`; the card step is
     * recorded as untested.
     */
    await expect(shown(organizer, 'boost-no-stripe')).toBeVisible();
    await expect(shown(organizer, 'boost-buy')).toBeDisabled();

    /*
     * The package the fixture put on sale, priced by the API for this
     * request's country — never priced again on this side. Scoped to **this**
     * package's own row: a deployment may have others on sale (this one does),
     * and a loose `getByText(/for 7 days/)` is a strict-mode violation the
     * moment a second package has the same duration.
     */
    const chosen = shown(organizer, `boost-package-${PACKAGE_CODE}`);
    await expect(chosen).toBeVisible();
    await expect(organizer.locator('label').filter({ has: chosen })).toContainText(/for 7 days/iu);

    // The headline is seeded from the event's own title, which is the one
    // thing an organizer should not have to retype.
    await expect(shown(organizer, 'boost-headline')).toHaveValue(TITLE);

    /*
     * The audience controls. This event has a place only if the form gave it
     * one, and no topics — so the screen must say why each control is absent
     * rather than leaving a gap. Whichever branch this deployment is in, one
     * of the two must be on screen.
     */
    const near = shown(organizer, 'boost-near');
    const noPlace = shown(organizer, 'boost-no-place');
    expect((await near.count()) + (await noPlace.count())).toBeGreaterThan(0);
    await expect(shown(organizer, 'boost-no-interests')).toBeVisible();
  });

  test('the Boost button is on the event page, for the organizer', async () => {
    await organizer.goto(`/events/${eventId}`);
    await expect(organizer.getByRole('link', { name: 'Boost' })).toBeVisible();
  });

  test('somebody who is not the organizer is told why, not shown a form', async () => {
    /*
     * `assertOrganizerOwned` admits the organizer alone — spending somebody's
     * money is not the same permission as editing their event (PRD §12 q660).
     * A stranger gets the API's 404 for every read and therefore `notFound()`;
     * what this asserts is that the screen never draws a purchase form for
     * somebody it would refuse.
     */
    await other.goto(`/events/${eventId}/boost`);
    await expect(shown(other, 'boost-form')).toHaveCount(0);
  });
});

test.describe('PROF-6 — recommending a profile to a friend (P87e)', () => {
  test.describe.configure({ mode: 'serial' });

  let alice: Page;
  let cara: Page;
  let aliceId = '';
  let bobId = '';
  let link = '';

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpAccounts(`${PREFIX}rec`);
    await enableFlag('profile_recommendations');

    alice = await newPerson(browser);
    const bob = await newPerson(browser);
    cara = await newPerson(browser);
    const prefixed = async (page: Page): Promise<string> => {
      const account = freshAccount();
      account.displayName = `${PREFIX}rec ${account.displayName}`;
      await registerThroughForm(page, account);
      return userIdByDisplayName(account.displayName);
    };
    aliceId = await prefixed(alice);
    bobId = await prefixed(bob);
    await prefixed(cara);
    await bob.context().close();

    /*
     * Bob needs a `profiles` row or `/u/:bobId` is the app's not-found page —
     * `GET /profiles/:userId` answers 404 for an account that has never edited
     * its profile, which is PRD §12 q684 and is how `PROF-6`'s own accept
     * lands somebody on "Page not found". Seeded rather than papered over: the
     * finding is recorded, and a person worth recommending has a profile.
     */
    await seedProfileRow(bobId);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpAccounts(`${PREFIX}rec`);
    await alice?.context().close();
    await cara?.context().close();
  });

  test('alice mints a link from bob’s profile, and it is shown once', async () => {
    await alice.goto(`/u/${bobId}`);
    await shown(alice, 'recommend-button').click();

    await expect(shown(alice, 'recommend-link')).toBeVisible();
    const value = await shown(alice, 'recommend-url').inputValue();
    expect(value).toMatch(/\/r\?t=[\w-]{43}$/u);
    link = new URL(value).pathname + new URL(value).search;

    // Re-rendering the page must not show it again: the row keeps a SHA-256
    // and the URL was answered once, at the mint.
    await alice.reload();
    await expect(shown(alice, 'recommend-link')).toHaveCount(0);
    await expect(shown(alice, 'recommend-button')).toBeVisible();
  });

  test('alice cannot answer her own link, and reading does not spend it', async () => {
    await alice.goto(link);
    // She may read it — the page shows two names — and the button refuses.
    await shown(alice, 'accept-button').click();
    await expect(alice.getByText(/is one you are part of/iu)).toBeVisible();

    const rows = await recommendationsFrom(aliceId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.acceptedAt).toBeNull();
  });

  test('cara opens it, accepts once, and lands on bob’s profile', async () => {
    await cara.goto(link);
    await expect(shown(cara, 'recommendation-page')).toBeVisible();

    // Reading never spends it, so a second look is fine.
    await cara.reload();
    await expect(shown(cara, 'recommendation-page')).toBeVisible();

    await shown(cara, 'accept-button').click();
    // The answer is the redirect: which account the link names is disclosed by
    // accepting it and by nothing before that.
    await cara.waitForURL(new RegExp(`/u/${bobId}$`, 'u'));

    // The row, not the page (P83d).
    const rows = await recommendationsFrom(aliceId);
    expect(rows[0]?.acceptedAt).not.toBeNull();
  });

  test('a second person finds it spent', async () => {
    await alice.goto(link);
    await expect(alice.getByText(/already opened this link/iu)).toBeVisible();
  });

  test('a forged link is a sentence, not a 404', async () => {
    await alice.goto('/r?t=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    await expect(shown(alice, 'recommendation-recommendation_not_found')).toBeVisible();
  });

  test('the sender’s list shows it accepted, and offers no way to see the link', async () => {
    await alice.goto('/settings/recommendations');
    await expect(shown(alice, 'recommendation-row')).toHaveCount(1);
    await expect(alice.getByText('Accepted')).toBeVisible();
    // Nothing here can show a link: the row keeps a hash. A "show it again"
    // control is not missing — it is impossible.
    await expect(shown(alice, 'recommend-url')).toHaveCount(0);
    // And an answered link cannot be withdrawn, which is the store's own
    // predicate rather than a rule this app invented.
    await expect(alice.getByRole('button', { name: 'Turn off' })).toHaveCount(0);
  });

  test('a second link is a second link, and can be turned off', async () => {
    await alice.goto(`/u/${bobId}`);
    await shown(alice, 'recommend-button').click();
    await expect(shown(alice, 'recommend-link')).toBeVisible();

    // Minting does not rotate: a recommendation is a message to a particular
    // friend, so the first recipient's link is untouched (PRD §12 q674).
    const rows = await recommendationsFrom(aliceId);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.acceptedAt).not.toBeNull();

    await alice.goto('/settings/recommendations');
    await alice.getByRole('button', { name: 'Turn off' }).click();
    await alice.waitForURL(/\/settings\/recommendations\?revoked=1$/u);
    await expect(shown(alice, 'recommendation-revoked')).toBeVisible();

    const after = await recommendationsFrom(aliceId);
    expect(after[1]?.revokedAt).not.toBeNull();
  });
});
