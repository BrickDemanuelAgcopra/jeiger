/**
 * P75 · TASK-075 — **PRD §7.1 end to end, in the pilot, for verified daters**
 * (PDD §18 E2E, PDD §19 step 3; `DATE-1`, `DATE-4`, `DATE-6`, `VER-1`, `EVT-3`..`EVT-6`,
 * `CS-2`, `CS-4`, `RPS-1`..`RPS-6`, `EVT-4`/`RST-4`).
 *
 * Every earlier spec proves a piece: `events.spec.ts` the card → form → Sent
 * (with the match rule off), `dating.spec.ts` the like → match → Suggest a Date,
 * `play.spec.ts` the arena (with the rule off). This one walks the whole flow
 * once, **with the platform's safety defaults on and the step-3 pilot applied
 * exactly as `infra/release/pilot-date-events.sh` applies it on staging**:
 *
 * - both browser contexts arrive with the pilot's edge headers (`CA`,
 *   `Toronto`), which the BFF forwards to the API — so every `can()` on the
 *   way resolves the city-targeted `date_events` / `rps_challenge` flags and
 *   the country-targeted `photo_verification_required` rule for real;
 * - both daters hold `photo_verified` (a reviewer's decision, P74's spec);
 * - `date_event.require_match` is **on** (its shipped default, PDD §19's
 *   mitigation) — the invitee must be a match.
 *
 * ## The order the flow takes, and why it is not PRD §7.1's literal order
 *
 * §7.1 starts on the product card and "adds the invitee (name, email,
 * phone)". With the match rule on, an invitee added by address is refused
 * (`not_an_account`: nothing links an address to an account, PRD §12 q247),
 * and the card's draft cannot name a match — the API takes
 * `{ fromProductId, matchId }` together, but no screen sends both. So the
 * journey that a pilot dater can actually complete starts from the match
 * (Suggest a Date) and puts the product in the Theme with the Theme search
 * (`EVT-5`). Recorded as PRD §12 q450. Steps 1–4 from the card itself remain
 * `events.spec.ts`'s, with the rule off.
 *
 * Step 4's "email + SMS" reach an invitee **by address**; an account-linked
 * invitee is told by push and inbox until q247 (P60's note), so the inbox is
 * what this spec reads — which needs `notification-worker` running beside
 * `api-core`.
 *
 * Step 6 (TASK-211, PRD §12 q1338): the result only suggests who pays — the
 * loser says Yes in the pop-up on the event page, and only then does the event
 * confirm.
 *
 * Step 7 (P77): `event.confirmed` opens the settlement — the loser owes 100%
 * and the organizer's 0% is no charge. The charge itself needs Stripe test
 * keys this repository does not have (PRD §12 q476), so the settlement is
 * asserted **scheduled**, as a keyless `api-core` leaves it; the charge →
 * webhook → transfer is `settlements.integration.test.ts`'s.
 *
 * Needs api-core, notification-worker, the game server and the local stores;
 * skips with the commands otherwise.
 */

/* oxlint-disable no-await-in-loop -- listeners and workers finish after the request that
   caused them; the spec polls one reload at a time, and drives two pages in turn on purpose. */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import {
  API_REQUIRED,
  apiIsUp,
  freshAccount,
  GAME_SERVER_REQUIRED,
  gameServerIsUp,
  registerThroughForm,
} from './support/api';
import {
  allowDating,
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpDaters,
  cleanUpEvents,
  clearFeedOrderCache,
  costShareOf,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableDateEventPilot,
  enableFlag,
  gameIdByEvent,
  grantPhotoVerified,
  makeVenue,
  PILOT_EDGE_HEADERS,
  restoreDateEventMatchRule,
  restoreDateEventPilot,
  restoreDatingRules,
  seedDaters,
  seedListing,
  settlementOf,
  userIdByDisplayName,
  venueBookingOf,
  type SeededListing,
  untilDecided,
} from './support/fixtures';
import { openCreateEvent, pickFromCardOnceDecided } from './support/card-menu';

const PREFIX = 'p75journey';
/**
 * The daters' locations get their own prefix: `seedListing` and `seedDaters`
 * both derive location ids from the prefix they are given, and the listing's
 * city (no centroid) would otherwise be the daters' home — "no location".
 */
const DATER_PREFIX = 'p75daters';
const TITLE = `${PREFIX} dinner`;

interface Person {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly userId: string;
  readonly displayName: string;
}

let listing: SeededListing;

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * A person in the pilot city: every request **to the web app** carries the
 * edge's country and city, as a CDN in front of it would add them.
 *
 * A route rather than `extraHTTPHeaders`, which Playwright also puts on the
 * browser's cross-origin requests — the Colyseus matchmake to the game server
 * among them — where two unexpected `cf-*` headers turn a simple request into
 * a CORS preflight the room server (rightly) does not grant. A real edge adds
 * them only on the way in to the origin it fronts.
 */
async function signUp(browser: Browser, first: string): Promise<Person> {
  const context = await browser.newContext();
  const origin = new URL(test.info().project.use.baseURL ?? 'http://localhost:3000').origin;
  await context.route(`${origin}/**`, async (route) => {
    await route.continue({ headers: { ...route.request().headers(), ...PILOT_EDGE_HEADERS } });
  });
  const page = await context.newPage();
  const account = freshAccount();
  account.displayName = `${PREFIX} ${first} ${account.displayName}`;
  await registerThroughForm(page, account);
  return {
    context,
    page,
    userId: await userIdByDisplayName(account.displayName),
    displayName: account.displayName,
  };
}

/**
 * Open the deck until `other` is the card on top, passing on anybody else —
 * the deck shows one person at a time, and the second journey's daters meet
 * the first's (or a dater another run left) before each other (TASK-153; the
 * same loop as `bee.spec.ts`).
 */
async function findInDeck(page: Page, other: Person): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    await page.goto('/dating');
    const top = shown(page, 'person-card');
    if ((await top.filter({ has: page.getByText(other.displayName) }).count()) > 0) return;
    if (Date.now() > deadline) throw new Error(`${other.displayName} never reached the deck.`);
    if ((await top.count()) > 0) {
      await top.getByRole('button', { name: /^Pass / }).click();
      await expect(shown(page, 'dating-outcome')).toContainText('You passed on');
    } else {
      await page.waitForTimeout(2_000);
    }
  }
}

/**
 * The match's card once its conversation exists. The match and its
 * conversation are written apart, and "Open chat" is drawn only once the
 * card has a `conversationId`: a card found before that had no link, and the
 * click waited on it until the test ran out (TASK-108g).
 */
async function matchCard(page: Page, other: Person) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    await page.goto('/dating/matches');
    const card = shown(page, 'match-card').filter({ has: page.getByText(other.displayName) });
    if ((await card.getByRole('link', { name: 'Open chat' }).count()) > 0) return card;
    if (Date.now() > deadline) throw new Error(`No chat with ${other.displayName} appeared.`);
    await page.waitForTimeout(1_000);
  }
}

/** The inbox row a worker writes after the request that caused it. */
async function inboxShows(page: Page, text: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    await page.goto('/notifications');
    if ((await page.getByText(text).count()) > 0) return;
    if (Date.now() > deadline) {
      throw new Error(
        `No inbox row containing “${text}”. Is notification-worker running? ` +
          '(cd apps/api && node --env-file=.env dist/notification.js)',
      );
    }
    await page.waitForTimeout(2_000);
  }
}

async function openArena(page: Page, gameId: string): Promise<void> {
  await page.goto(`/play/${gameId}`);
  await expect(shown(page, 'play-arena')).toHaveAttribute('data-room-status', 'connected', {
    timeout: 20_000,
  });
}

/** P62's keyboard pick: focus the tile, press Space, commit. */
async function commit(page: Page, hand: 'rock' | 'paper' | 'scissors'): Promise<void> {
  const tile = page.getByRole('radio', { name: `Pick ${hand}` });
  await tile.focus();
  await page.keyboard.press('Space');
  await expect(tile).toBeChecked();
  await page.getByRole('button', { name: `Commit ${hand}` }).click();
  await expect(page.getByRole('button', { name: `Commit ${hand}` })).toHaveCount(0);
  await expect(page.getByTestId('rps-send-error')).toHaveCount(0);
}

/**
 * TASK-211 · `RPS-5` (PRD §12 q1338): the result only suggests who pays; the
 * loser confirms in the pop-up on the event page before anything confirms.
 */
async function loserSaysYes(page: Page, eventId: string): Promise<void> {
  await page.goto(`/events/${eventId}`);
  const ask = page.getByRole('dialog', { name: 'You lost — will you pay for the date?' });
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await ask.getByRole('button', { name: "Yes, I'll pay" }).click();
}

async function confirmedState(eventId: string): Promise<Awaited<ReturnType<typeof costShareOf>>> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const view = await costShareOf(eventId);
    if (view.state === 'Confirmed') return view;
    if (Date.now() > deadline) throw new Error(`Event ${eventId} is ${String(view.state)}.`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

test.describe('PRD §7.1 in the step-3 pilot (P75)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    test.skip(!(await gameServerIsUp()), GAME_SERVER_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    // Priced in the event's currency: a Suggest-a-Date draft takes
    // `locale.default_currency` for the pilot country (USD, the catalogue
    // default), and the listing's GBP products are excluded from a USD estimate
    // (`currency_mismatch`) — an unpriced venue would leave a date that costs
    // nothing, and a settlement with nothing to charge (`no_cost`).
    await makeVenue(listing.businessId, 40, { currency: 'USD', perPerson: 2_500 });
    await enableFlag('masonry_home_v2');
    await clearFeedOrderCache();
    await allowDating();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    await cleanUpDaters(DATER_PREFIX);
    await restoreDatingRules();
    await restoreDateEventPilot();
    await restoreDateEventMatchRule();
  });

  test('match → Date Event with a product Theme → RPS → Confirmed → venue booking → Share Date', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const alice = await signUp(browser, 'Alice');
    const ben = await signUp(browser, 'Ben');

    try {
      /* --- The pilot, as staging has it ------------------------------------- */
      await seedDaters(DATER_PREFIX, [
        { userId: alice.userId, gender: 'woman' },
        { userId: ben.userId, gender: 'man' },
      ]);
      for (const person of [alice, ben]) {
        await allowEventCreation(person.userId, { dateMode: true });
      }
      // `allowEventCreation` turns the two flags on untargeted and the match
      // rule off; the pilot narrows the flags and the rule goes back on.
      await enableDateEventPilot();
      await restoreDateEventMatchRule();

      /* --- VER-1: unverified, the pilot refuses the deck --------------------- */
      // Date Mode is on, but the region requires a photo verification: the deck
      // is refused at the mode step (P75's fix — it used to show the cards),
      // and since P94j (q453) the refusal says so and links verification
      // rather than telling somebody whose switch is on to turn it on.
      await alice.page.goto('/dating');
      const needsVerification = shown(alice.page, 'mode-needs-verification');
      await expect(needsVerification).toBeVisible();
      await expect(
        needsVerification.getByRole('link', { name: 'Verify your photo' }),
      ).toHaveAttribute('href', '/settings/verification');
      await expect(shown(alice.page, 'mode-off')).toHaveCount(0);
      await expect(shown(alice.page, 'person-card')).toHaveCount(0);

      await grantPhotoVerified([alice.userId, ben.userId]);

      /* --- DATE-1, DATE-4: like, like back, a match ------------------------ */
      await findInDeck(alice.page, ben);
      await alice.page.getByRole('button', { name: `Like ${ben.displayName}` }).click();
      await expect(shown(alice.page, 'dating-outcome')).toContainText(
        `You liked ${ben.displayName}.`,
      );
      await findInDeck(ben.page, alice);
      await ben.page.getByRole('button', { name: `Like ${alice.displayName}` }).click();
      await expect(shown(ben.page, 'dating-outcome')).toContainText(
        `It's a match with ${alice.displayName}!`,
      );

      /* --- DATE-6: Suggest a Date → a draft naming Ben ---------------------- */
      const card = await matchCard(alice.page, ben);
      await card.getByRole('link', { name: 'Open chat' }).click();
      await alice.page.waitForURL(/\/messages\/[0-9a-f-]{36}$/u);
      await shown(alice.page, 'match-panel')
        .getByRole('button', { name: 'Suggest a Date' })
        .click();
      await alice.page.waitForURL(/\/events\/new\?draft=[0-9a-f-]{36}$/u);
      await expect(shown(alice.page, 'draft-match')).toHaveText(`A date with ${ben.displayName}`);
      await alice.page.getByLabel('Title').fill(TITLE);
      await alice.page.getByRole('button', { name: 'Continue' }).click();
      await alice.page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
      const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(alice.page.url())?.[1] ?? '';
      // TASK-263 · `EVT-24`: the form says it is a Date.
      await expect(alice.page.getByTestId('event-kind').filter({ visible: true })).toHaveAttribute(
        'data-kind',
        'date',
      );

      /* --- §7.1 step 1–2: the product is the Theme (EVT-5) ----------------- */
      // Enter, not the button: the venue picker's "Search" comes first in the DOM.
      await alice.page.getByLabel('Search products').fill(listing.productName);
      await alice.page.getByLabel('Search products').press('Enter');
      await alice.page
        .getByRole('button', { name: `Add ${listing.productName} to the Theme` })
        .click();
      await expect(shown(alice.page, 'event-theme')).toContainText(listing.productName);

      /* --- EVT-3: when ---------------------------------------------------- */
      const details = alice.page.getByRole('form', { name: 'Event details' });
      await details.getByLabel('Date').fill(daysAhead(7));
      await details.getByLabel('Start time').fill('19:00');
      await details.getByLabel('Duration (minutes)').fill('120');
      await details.getByLabel('Time zone').selectOption('America/Toronto');
      await details.getByRole('button', { name: 'Save details' }).click();
      await expect(details.getByText('Details saved.')).toBeVisible();

      /* --- EVT-4: a venue-capable business ------------------------------- */
      await alice.page.getByLabel('Search venues').fill(listing.name);
      await alice.page.getByRole('button', { name: 'Search', exact: true }).first().click();
      const venues = alice.page.getByRole('list', { name: 'Venues' });
      await venues.getByRole('button', { name: `Choose ${listing.name} as the venue` }).click();
      await expect(shown(alice.page, 'event-venue')).toHaveText(listing.name);

      /* --- EVT-6: the invitee is the match, seeded on conversion ---------- */
      await expect(
        alice.page.getByRole('list', { name: 'Participants' }).getByText(ben.displayName),
      ).toBeVisible();

      /* --- §7.1 step 3, CS-2: RPS Challenge; the other inputs hide ------- */
      const costShare = alice.page.getByRole('form', { name: 'Cost sharing' });
      await costShare
        .getByLabel('How is the cost shared?')
        .selectOption({ label: 'Rock-Paper-Scissors Challenge' });
      await expect(costShare.getByTestId('rps-notice')).toBeVisible();
      await expect(costShare.getByTestId('apportionment-table')).toHaveCount(0);
      await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
      await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();

      /* --- §7.1 step 4: send → Sent; the invitee is told --------------------- */
      await alice.page
        .getByRole('form', { name: 'Send invitations' })
        .getByRole('button', { name: 'Send invitations' })
        .click();
      await alice.page.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
      await expect(shown(alice.page, 'event-state')).toHaveText('Sent');
      await inboxShows(ben.page, `challenged you for ${TITLE}`);

      /* --- §7.1 step 5: accept → the game; both play (RPS-1..RPS-6) --------- */
      await ben.page.goto(`/events/${eventId}/invitation`);
      await ben.page.getByRole('button', { name: 'Approve' }).click();
      await ben.page.waitForURL(new RegExp(`/events/${eventId}/invitation\\?answered=`, 'u'));
      const gameId = await gameIdByEvent(eventId);

      await openArena(alice.page, gameId);
      await openArena(ben.page, gameId);
      await commit(alice.page, 'rock');
      await commit(ben.page, 'scissors');
      for (const page of [alice.page, ben.page]) {
        await expect(page.getByRole('dialog')).toContainText('Rock crushes scissors.', {
          timeout: 20_000,
        });
        await page.getByTestId('rps-next-cycle').click();
      }
      await commit(ben.page, 'rock');
      await commit(alice.page, 'paper');
      await expect(ben.page.getByRole('dialog')).toContainText('You lost the match.', {
        timeout: 20_000,
      });
      await expect(ben.page.getByRole('dialog')).toContainText('100%');

      /* --- §7.1 step 6: the loser confirms 100%; Confirmed; the venue booking --- */
      await loserSaysYes(ben.page, eventId);
      const settled = await confirmedState(eventId);
      expect(settled.organizerPct).toBe(0);
      expect(settled.shares.find((share) => share.userId === ben.userId)?.pct).toBe(100);
      await alice.page.goto(`/events/${eventId}`);
      await expect(shown(alice.page, 'event-state')).toHaveText('Confirmed');

      // `VenueBookingTriggerListener` hears `event.confirmed` a moment after the
      // result commits — which, until P75, an RPS confirmation never published.
      await expect
        .poll(async () => venueBookingOf(eventId), { timeout: 30_000 })
        .toMatchObject({ businessId: listing.businessId, status: 'requested' });

      /* --- §7.1 step 7: the settlement — the loser's 100%, nobody else's (CS-8) --- */
      await expect
        .poll(async () => settlementOf(eventId), { timeout: 30_000 })
        .toMatchObject({ status: 'scheduled', decidedByRps: true });
      const settlement = await settlementOf(eventId);
      // Two people at $25.00 a head; the organizer's 0% is no charge.
      expect(settlement?.totalAmount).toBe(5_000);
      expect(settlement?.charges).toEqual([
        { payerUserId: ben.userId, pct: 100, amount: 5_000, status: 'scheduled' },
      ]);
      await alice.page.getByRole('link', { name: 'Money' }).filter({ visible: true }).click();
      await alice.page.waitForURL(new RegExp(`/events/${eventId}/money$`, 'u'));
      await expect(shown(alice.page, 'money-lines')).toContainText('100%');
      await expect(shown(alice.page, 'money-lines')).toContainText('Not charged yet');
      await ben.page.goto('/settlements');
      await expect(shown(ben.page, 'my-shares')).toContainText(TITLE);
      await expect(shown(ben.page, 'my-shares')).toContainText('100%');
      await expect(shown(ben.page, 'my-shares')).toContainText(
        'decided by the Rock-Paper-Scissors Challenge',
      );
      await alice.page.goto(`/events/${eventId}`);

      /* --- §7.1 step 6: Share Date, populated from the live event (DATE-6) --- */
      const panel = shown(alice.page, 'share-date-panel');
      await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: 'Create link' }).click();
      const url = await panel.getByLabel('Your link').inputValue();
      expect(url).toContain('/share/date?t=');

      const friend = await browser.newContext();
      try {
        const friendPage = await friend.newPage();
        // The API builds the link on its configured public site URL; the path and
        // the token are what matter, opened here on the web app under test.
        const shared = new URL(url);
        await friendPage.goto(`${shared.pathname}${shared.search}`);
        await expect(friendPage.getByTestId('share-date')).toBeVisible();
        await expect(friendPage.getByTestId('share-date-where')).toContainText(listing.name);
        await expect(friendPage.getByText(ben.displayName)).toBeVisible();
      } finally {
        await friend.close();
      }
    } finally {
      await alice.context.close();
      await ben.context.close();
    }
  });

  /*
   * TASK-153 (PRD §12 q1250, q450): the same journey **from the product card**,
   * which until now no spec walked — the one above starts from the match
   * because, before P94j, the card's draft could not name one.
   *
   * It also pins the `can()` decisions that refuse the entry: in the pilot, with
   * Date Mode on but no verified photo, *Set Up a Date* is refused at the mode
   * step — drawn disabled with its reason since q1254 (TASK-200), no longer
   * absent — while *Create Meetup* is offered (q1239's gating, kept).
   */
  test('card → Set Up a Date → who is the date with → RPS → Confirmed → settlement', async ({
    browser,
  }) => {
    test.slow(); // TASK-180: waits for the grants to be decided (`untilDecided`).
    test.setTimeout(600_000);
    const title = `${PREFIX} card dinner`;
    const cara = await signUp(browser, 'Cara');
    const dev = await signUp(browser, 'Dev');

    /** The seeded product's card menu, opened. */
    async function openCardMenu(page: Page): Promise<void> {
      await page.goto('/');
      const card = page.getByRole('article').filter({ hasText: listing.productName }).first();
      await card.getByRole('button', { name: `More actions for ${listing.productName}` }).click();
    }

    try {
      await seedDaters(DATER_PREFIX, [
        { userId: cara.userId, gender: 'woman' },
        { userId: dev.userId, gender: 'man' },
      ]);
      for (const person of [cara, dev]) {
        await allowEventCreation(person.userId, { dateMode: true });
      }
      await enableDateEventPilot();
      await restoreDateEventMatchRule();

      /* --- HOME-3 gating: unverified, Set Up a Date is refused for `mode` --- */
      // TASK-180: once the grants are decided, Meetup is offered and Date is not.
      await untilDecided(async () => {
        await openCardMenu(cara.page);
        await openCreateEvent(cara.page);
        await expect(
          cara.page.getByRole('menuitem', { name: /^Create Meetup Event/u }),
        ).toBeVisible({ timeout: 5_000 });
      });
      // q1254: refused for `mode`, so drawn disabled with its reason, not hidden.
      await expect(cara.page.getByRole('menuitem', { name: /^Set Up a Date/u })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await cara.page.keyboard.press('Escape');
      await cara.page.keyboard.press('Escape');

      await grantPhotoVerified([cara.userId, dev.userId]);

      /* --- A match, so the card can offer Dev (date_event.require_match) ---- */
      await findInDeck(cara.page, dev);
      await cara.page.getByRole('button', { name: `Like ${dev.displayName}` }).click();
      await expect(shown(cara.page, 'dating-outcome')).toContainText(
        `You liked ${dev.displayName}.`,
      );
      await findInDeck(dev.page, cara);
      await dev.page.getByRole('button', { name: `Like ${cara.displayName}` }).click();
      await expect(shown(dev.page, 'dating-outcome')).toContainText(
        `It's a match with ${cara.displayName}!`,
      );
      await matchCard(cara.page, dev);

      /* --- §7.1 step 1: card → Set Up a Date → who is the date with? -------- */
      // TASK-180: the badge was just granted; wait for Date to be decided.
      await pickFromCardOnceDecided(cara.page, listing.productName, 'Set Up a Date');
      const picker = cara.page.getByRole('dialog', {
        name: `A date around ${listing.productName}`,
      });
      await picker
        .getByRole('list', { name: 'Your matches' })
        .getByRole('button', { name: `With ${dev.displayName}` })
        .click();
      await cara.page.waitForURL(/\/events\/new\?draft=[0-9a-f-]{36}$/u);
      await expect(shown(cara.page, 'draft-match')).toHaveText(`A date with ${dev.displayName}`);
      await cara.page.getByLabel('Title').fill(title);
      await cara.page.getByRole('button', { name: 'Continue' }).click();
      await cara.page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
      const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(cara.page.url())?.[1] ?? '';

      /* --- HOME-4: the product is already the Theme; the match the invitee -- */
      await expect(shown(cara.page, 'event-theme')).toContainText(listing.productName);
      await expect(
        cara.page.getByRole('list', { name: 'Participants' }).getByText(dev.displayName),
      ).toBeVisible();

      const details = cara.page.getByRole('form', { name: 'Event details' });
      await details.getByLabel('Date').fill(daysAhead(8));
      await details.getByLabel('Start time').fill('19:00');
      await details.getByLabel('Duration (minutes)').fill('120');
      await details.getByLabel('Time zone').selectOption('America/Toronto');
      await details.getByRole('button', { name: 'Save details' }).click();
      await expect(details.getByText('Details saved.')).toBeVisible();

      await cara.page.getByLabel('Search venues').fill(listing.name);
      await cara.page.getByRole('button', { name: 'Search', exact: true }).first().click();
      await cara.page
        .getByRole('list', { name: 'Venues' })
        .getByRole('button', { name: `Choose ${listing.name} as the venue` })
        .click();
      await expect(shown(cara.page, 'event-venue')).toHaveText(listing.name);

      /* --- CS-2: the RPS Challenge decides who pays -------------------------- */
      const costShare = cara.page.getByRole('form', { name: 'Cost sharing' });
      await costShare
        .getByLabel('How is the cost shared?')
        .selectOption({ label: 'Rock-Paper-Scissors Challenge' });
      await expect(costShare.getByTestId('rps-notice')).toBeVisible();
      await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
      await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();

      await cara.page
        .getByRole('form', { name: 'Send invitations' })
        .getByRole('button', { name: 'Send invitations' })
        .click();
      await cara.page.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
      await expect(shown(cara.page, 'event-state')).toHaveText('Sent');
      await inboxShows(dev.page, `challenged you for ${title}`);

      /* --- RPS-1..RPS-6: Dev accepts; two browsers play best-of-three ------- */
      await dev.page.goto(`/events/${eventId}/invitation`);
      await dev.page.getByRole('button', { name: 'Approve' }).click();
      await dev.page.waitForURL(new RegExp(`/events/${eventId}/invitation\\?answered=`, 'u'));
      const gameId = await gameIdByEvent(eventId);

      await openArena(cara.page, gameId);
      await openArena(dev.page, gameId);
      await commit(cara.page, 'paper');
      await commit(dev.page, 'rock');
      for (const page of [cara.page, dev.page]) {
        await expect(page.getByRole('dialog')).toContainText('Paper covers rock.', {
          timeout: 20_000,
        });
        await page.getByTestId('rps-next-cycle').click();
      }
      await commit(dev.page, 'paper');
      await commit(cara.page, 'scissors');
      await expect(dev.page.getByRole('dialog')).toContainText('You lost the match.', {
        timeout: 20_000,
      });

      /* --- RPS-5, CS-7: the loser confirms 100%; Confirmed; settlement (CS-8) --- */
      await loserSaysYes(dev.page, eventId);
      const settled = await confirmedState(eventId);
      expect(settled.organizerPct).toBe(0);
      expect(settled.shares.find((share) => share.userId === dev.userId)?.pct).toBe(100);
      await cara.page.goto(`/events/${eventId}`);
      await expect(shown(cara.page, 'event-state')).toHaveText('Confirmed');
      await expect
        .poll(async () => settlementOf(eventId), { timeout: 30_000 })
        .toMatchObject({ status: 'scheduled', decidedByRps: true });
      // A card's draft is priced from its product (GBP 12.50, `seedListing`'s
      // first), so the USD venue is the line a currency mismatch drops (q490) —
      // the reverse of the Suggest-a-Date journey above, which totals the venue.
      const settlement = await settlementOf(eventId);
      expect(settlement?.totalAmount).toBe(1_250);
      expect(settlement?.charges).toEqual([
        { payerUserId: dev.userId, pct: 100, amount: 1_250, status: 'scheduled' },
      ]);
    } finally {
      await cara.context.close();
      await dev.context.close();
    }
  });

  test('the product page offers Create Event ▸ Create Meetup Event / Set Up a Date (q1290)', async ({
    browser,
  }) => {
    test.slow(); // TASK-180: waits for the grants to be decided (`untilDecided`).
    const ana = await signUp(browser, 'Ana');
    try {
      await seedDaters(DATER_PREFIX, [{ userId: ana.userId, gender: 'woman' }]);
      await allowEventCreation(ana.userId, { dateMode: true });
      await enableDateEventPilot();
      await grantPhotoVerified([ana.userId]);

      // TASK-180: wait for the grants to be decided, not a fixed time — the
      // flake this test had on WebKit (run 40203106969) was a stale cached
      // decision; see `untilDecided`.
      await untilDecided(async () => {
        await ana.page.goto(`/products/${listing.productId}`);
        await ana.page.getByRole('button', { name: /^Create Event/u }).click();
        await expect(ana.page.getByRole('menuitem', { name: /^Set Up a Date/u })).toBeVisible({
          timeout: 5_000,
        });
        // q1254: a refused child is drawn too; decided means it is not disabled.
        await expect(
          ana.page.getByRole('menuitem', { name: /^Set Up a Date/u }),
        ).not.toHaveAttribute('aria-disabled', 'true', { timeout: 5_000 });
      });
      await expect(ana.page.getByRole('button', { name: /^Set Up a Date/u })).toHaveCount(0);
      await expect(ana.page.getByRole('menuitem', { name: /^Create Meetup Event/u })).toBeVisible();
      await expect(ana.page.getByRole('menuitem', { name: /^Set Up a Date/u })).toBeVisible();
      // Kept with the run's output: the action bar as the owner sees it.
      await ana.page.screenshot({ path: test.info().outputPath('product-page.png') });
    } finally {
      await ana.context.close();
    }
  });
});
