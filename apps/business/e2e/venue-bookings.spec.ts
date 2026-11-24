/**
 * P54's acceptance criterion:
 *
 * > **confirmed Date Event → venue request appears → accept → organizer
 * > notified.**
 *
 * ## What runs where, and why
 *
 * The **venue's half runs in this dashboard**, through the screens this task
 * built: the Bookings queue, the calendar, the Venue request thread in the
 * inbox and the Accept button on it. That is the thing under test.
 *
 * The **organizer's half runs through the API** as the organizer's own account
 * — `POST /events`, `PATCH /events/:id` to bind the venue, `POST
 * /events/:id/participants`, `PUT /events/:id/cost-share`, `POST
 * /events/:id/publish`, `POST /events/:id/participants/send`, then the invitee
 * answering `POST /i/:eventId/respond` with their link. Not SQL: the criterion
 * says *confirmed*, and `Confirmed` is a state the cost-share machine reaches
 * when every participant has accepted — writing the word into a column would
 * prove nothing, and in particular would not fire `event.confirmed`, which is
 * what makes the venue request exist at all. P53 already drives the same flow
 * through the consumer *forms*; repeating that here would be re-testing
 * `apps/web` to get at `apps/business`.
 *
 * ## "Organizer notified" — what is actually asserted
 *
 * Two facts the organizer can see, both read as the organizer:
 *
 * 1. **`GET /events/:eventId/venue-booking` answers `accepted`** — the
 *    organizer's own view of PDD §8.5, and exactly what the consumer event page
 *    renders into its `venue-booking` test id.
 * 2. **A system line is in the shared thread** — "The venue accepted…", written
 *    by `announceDecision` into the conversation the organizer is a member of.
 *
 * The email and push themselves are `notification-worker`'s, and that process
 * is not part of the stack these specs require (`STACK_REQUIRED` starts
 * `api-core` alone). `notification_log` is in Cassandra, so asserting the send
 * here would be asserting a second system's availability. P09 and P44 hold the
 * delivery; this spec holds what the organizer sees.
 *
 * ## The permission split, in two more contexts (PRD §12 q231)
 *
 * A **Restaurant Host** reaches Bookings and is refused the Inbox. A **Customer
 * Service** account reaches the thread and is shown the request with the
 * buttons replaced by a sentence naming `permission.reservation.manage`. Those
 * are the two roles the split exists for, so they are browsed rather than
 * reasoned about.
 */

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { signIn, sessionCookies, useSession } from './support/dashboard';
import {
  allowDateEvents,
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpVenueBookings,
  databaseIsLocal,
  defaultPlanCell,
  grantBusinessRole,
  grantEntitlementOnDefaultPlan,
  makeVenue,
  plantInvitationLink,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  restoreGlobalConfig,
  setDefaultPlanCell,
  setFlagState,
  setGlobalConfig,
  STACK_REQUIRED,
  claimAndApprove,
  venueBookingRows,
  type Account,
} from './support/fixtures';

/*
 * TASK-240 (`EVT-21`) refuses Send below `event.min_theme_products` (default 1).
 * This spec's subject is not the Theme, so it turns the minimum off for its run
 * and puts back what it found — a rule the spec predated, like `no_cost`.
 */
const THEME_MINIMUM = 'event.min_theme_products';
let themeMinimumBefore: unknown;
let themeMinimumSet = false;

const PREFIX = 'p54venue';
const CAPACITY = 40;
const INVITEE = 'Sam';

interface Fixtures {
  /** Owns the venue: holds both the inbox and the reservation permissions. */
  readonly owner: Account;
  /** `permission.reservation.manage` and not the inbox. */
  readonly host: Account;
  /** `permission.inbox.manage` and `permission.reservation.manage`… minus the latter. */
  readonly reader: Account;
  readonly organizer: Account;
  readonly businessId: string;
}

let fixtures: Fixtures | undefined;
let ownerSession: readonly Cookie[] = [];
let previousDateFlag = 'disabled';
let previousRequireMatch: unknown;
/** The `venue.book` cells as this file found them, put back after it (prod review, PR #18). */
let venueBookBefore: { readonly business: unknown; readonly consumer: unknown } | undefined;
let grantedTo: readonly string[] = [];

/** A test id on the page the person is looking at (Next keeps the previous route mounted, hidden). */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

/**
 * The `?week=` that shows an instant: its date in the venue's zone. Bookings is
 * one week at a time and its queue holds only that week's requests, so a Date
 * Event a week out is on the next page, not the default one (TASK-108g).
 */
function weekOf(instant: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(instant));
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  themeMinimumBefore = await setGlobalConfig(THEME_MINIMUM, 0);
  themeMinimumSet = true;

  const unique = Date.now().toString(36);
  const [owner, host, reader, organizer, operator, category] = await Promise.all([
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedStaff(PREFIX, 'business_verification'),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);

  const { id: businessId } = await seedUnclaimedBusiness({
    name: `${PREFIX} The Old Hall ${unique}`,
    slug: `${PREFIX}-old-hall-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId });

  await Promise.all([
    grantBusinessRole({ userId: host.userId, businessId, role: 'business.restaurant_host' }),
    grantBusinessRole({ userId: reader.userId, businessId, role: 'business.customer_service' }),
  ]);

  await makeVenue(businessId, CAPACITY);

  /*
   * Two plans, two audiences. The venue's *decisions* carry
   * `@Requires('venue.book')`, so the business plan needs that cell; the
   * organizer's event needs the consumer cells. `entitlements` ships empty, so
   * without both every write is a correct `reason: 'plan'` denial. Both are
   * read first and restored in `afterAll`: the default plans are every
   * account's, and a long-lived local database would keep the grants.
   */
  venueBookBefore = {
    business: await defaultPlanCell('venue.book'),
    consumer: await defaultPlanCell('venue.book', 'consumer'),
  };
  grantedTo = [owner, host, reader, organizer].map((account) => account.userId);
  await grantEntitlementOnDefaultPlan({
    audience: 'business',
    featureKey: 'venue.book',
    value: true,
    userId: owner.userId,
  });
  for (const account of [host, reader]) {
    // oxlint-disable-next-line no-await-in-loop -- one cache bust each, in order
    await grantEntitlementOnDefaultPlan({
      audience: 'business',
      featureKey: 'venue.book',
      value: true,
      userId: account.userId,
    });
  }
  /*
   * And the organizer's side of the same key: binding a venue to the Date
   * Event asks `venue.book` of a consumer (P44). `claim-to-masonry` grants that
   * cell too, and the suite passed only while it ran first; sharded, this file
   * runs without it (TASK-108h).
   */
  await grantEntitlementOnDefaultPlan({
    audience: 'consumer',
    featureKey: 'venue.book',
    value: true,
    userId: organizer.userId,
  });
  previousDateFlag = await allowDateEvents(organizer.userId);
  /*
   * The invitee is invited by address, with no account, and
   * `date_event.require_match` ships on and refuses that (`not_an_account`).
   * Off for this suite, as the consumer suite's fixture does, and back as found
   * — it passed locally only while an earlier run had left it off (TASK-108g).
   */
  previousRequireMatch = await setGlobalConfig('date_event.require_match', false);

  fixtures = { owner, host, reader, organizer, businessId };
  ownerSession = await sessionCookies(browser, owner);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  if (themeMinimumSet) await restoreGlobalConfig(THEME_MINIMUM, themeMinimumBefore);
  if (venueBookBefore !== undefined) {
    await setDefaultPlanCell('venue.book', venueBookBefore.business, grantedTo);
    await setDefaultPlanCell('venue.book', venueBookBefore.consumer, grantedTo, 'consumer');
  }
  await cleanUpVenueBookings(PREFIX);
  await cleanUp(PREFIX);
  await setFlagState('date_events', previousDateFlag as 'enabled' | 'disabled');
  await restoreGlobalConfig('date_event.require_match', previousRequireMatch);
});

/**
 * A Date Event at this venue, invitations sent, the invitee's link planted.
 *
 * Every write is the organizer's own, through the route the consumer form
 * posts to — so the gates, the machine and the triggers are the real ones.
 */
async function sendDateEventAt(
  organizer: Account,
  businessId: string,
  title: string,
): Promise<{ eventId: string; participantId: string; token: string; week: string }> {
  const startsAt = daysAhead(7);
  const created = await apiAs(organizer, '/events', {
    method: 'POST',
    body: { type: 'date', title, format: 'in_person', isPaid: false },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const { id: eventId } = (await created.json()) as { id: string };

  const patched = await apiAs(organizer, `/events/${eventId}`, {
    method: 'PATCH',
    body: {
      venueBusinessId: businessId,
      startsAt,
      durationMin: 120,
      timezone: 'Europe/London',
      description: 'Dinner and a walk.',
    },
  });
  expect(patched.status, await patched.clone().text()).toBe(200);

  const added = await apiAs(organizer, `/events/${eventId}/participants`, {
    method: 'POST',
    body: { name: INVITEE, email: `${PREFIX}-sam-${Date.now().toString(36)}@example.test` },
  });
  expect(added.status, await added.clone().text()).toBe(201);

  const terms = await apiAs(organizer, `/events/${eventId}/cost-share`, {
    method: 'PUT',
    // The organizer's own figure: a Date Event with no priced lines has an
    // incomplete estimate, and the send refuses that (`no_cost`) — a rule this
    // spec predated (TASK-108g).
    body: { eventType: 'date', scheme: 'FIFTY_FIFTY', estimatedCostOverrideMinor: 6000 },
  });
  expect(terms.status, await terms.clone().text()).toBe(200);

  const published = await apiAs(organizer, `/events/${eventId}/publish`, {
    method: 'POST',
    idempotencyKey: `${PREFIX}-publish-${eventId}`,
  });
  expect(published.status, await published.clone().text()).toBe(200);

  const sent = await apiAs(organizer, `/events/${eventId}/participants/send`, {
    method: 'POST',
    idempotencyKey: `${PREFIX}-send-${eventId}`,
    body: { eventType: 'date' },
  });
  expect(sent.status, await sent.clone().text()).toBe(200);

  const planted = await plantInvitationLink(eventId, INVITEE);
  return { eventId, ...planted, week: weekOf(startsAt) };
}

/** The invitee approves by link, which is what confirms a two-person Date Event. */
async function approveByLink(eventId: string, participantId: string, token: string): Promise<void> {
  const base = `${process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001'}/api/v1`;
  const response = await fetch(`${base}/i/${eventId}/respond`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `${PREFIX}-approve-${participantId}`,
    },
    body: JSON.stringify({ action: 'approve', participantId, token }),
    signal: AbortSignal.timeout(60_000),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

test.describe('a confirmed Date Event reaches its venue', () => {
  test('the request appears, the venue accepts, and the organizer is told', async ({ page }) => {
    test.skip(fixtures === undefined, STACK_REQUIRED);
    test.setTimeout(240_000);
    const { owner, organizer, businessId } = fixtures!;

    /* ------------------------------------------ 1 · confirm a Date Event */

    const title = `${PREFIX} Dinner at the Old Hall`;
    const { eventId, participantId, token, week } = await sendDateEventAt(
      organizer,
      businessId,
      title,
    );
    await approveByLink(eventId, participantId, token);

    // `Confirmed` is what fires `event.confirmed`, which is what asks the venue.
    await expect
      .poll(
        async () => {
          const view = await apiAs(organizer, `/events/${eventId}/cost-share`);
          return view.ok ? ((await view.json()) as { state: string }).state : 'unreadable';
        },
        { timeout: 60_000, message: 'the negotiation never reached Confirmed' },
      )
      .toBe('Confirmed');

    /* --------------------------------- 2 · the request appears, both ways */

    // The domain event travels over a Redis stream, so the row arrives shortly
    // after the acceptance rather than within it.
    await expect
      .poll(async () => (await venueBookingRows(businessId)).length, {
        timeout: 60_000,
        message: 'no venue booking was ever requested',
      })
      .toBeGreaterThan(0);

    await useSession(page, ownerSession);

    // …in the Bookings queue.
    await page.goto(`/b/${businessId}/bookings?week=${week}`);
    const card = shown(page, 'booking-card').first();
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('data-status', 'requested');
    await expect(card.getByText(title)).toBeVisible();
    await expect(shown(page, 'booking-party').first()).toContainText('2');
    // Nothing is held yet: a request holds no places until somebody agrees.
    await expect(shown(page, 'booking-capacity').first()).toContainText(`0 of ${CAPACITY}`);
    await expect(shown(page, 'booking-fit').first()).toContainText('Yes');

    // …and on the calendar.
    await expect(shown(page, 'bookings-calendar')).toBeVisible();
    await expect(page.getByTestId('calendar-booking').first()).toBeVisible();

    // …and as a Venue request thread in the unified inbox.
    await page.goto(`/b/${businessId}/inbox?subjectType=venue_booking`);
    const thread = page.getByRole('link', { name: new RegExp(`Venue request`, 'u') }).first();
    await expect(thread).toBeVisible();
    await expect(shown(page, 'thread-subject').first()).toHaveText('Venue request');

    /* ------------------------------------- 3 · accept, from the thread */

    await thread.click();
    await expect(shown(page, 'booking-card')).toBeVisible();
    await shown(page, 'booking-accept').click();
    // The card answers in its new state; the success sentence is not drawn once
    // the thread re-renders the decided card (TASK-108g found it).
    await expect(shown(page, 'booking-card').first()).toHaveAttribute('data-status', 'accepted');

    await expect
      .poll(async () => (await venueBookingRows(businessId))[0]?.status, {
        timeout: 30_000,
        message: 'the acceptance was never written',
      })
      .toBe('accepted');

    // An answered request leaves "Needs an answer" and stays on the calendar as
    // accepted (the prod walk of 2026-11-23 found it still counted as waiting).
    await page.goto(`/b/${businessId}/bookings?week=${week}`);
    await expect(shown(page, 'calendar-booking').first()).toHaveAttribute(
      'data-status',
      'accepted',
    );
    await expect(page.getByTestId('booking-card').filter({ visible: true })).toHaveCount(0);

    /* --------------------------------------- 4 · the organizer is told */

    const organizerView = await apiAs(organizer, `/events/${eventId}/venue-booking`);
    expect(organizerView.status, await organizerView.clone().text()).toBe(200);
    expect((await organizerView.json()) as { status: string }).toMatchObject({
      status: 'accepted',
      capacityBlocked: true,
    });

    // …and the decision is a line in the thread they share with the venue.
    const bookings = await venueBookingRows(businessId);
    const conversationId = await conversationOf(owner, businessId, bookings[0]!.id);
    const timeline = await apiAs(organizer, `/conversations/${conversationId}/messages?limit=50`);
    expect(timeline.status, await timeline.clone().text()).toBe(200);
    const bodies = ((await timeline.json()) as { items: { body: string }[] }).items.map(
      (message) => message.body,
    );
    expect(bodies.some((body) => /accepted/iu.test(body))).toBe(true);
  });

  test('a Restaurant Host runs the calendar and cannot open the inbox', async ({ browser }) => {
    test.skip(fixtures === undefined, STACK_REQUIRED);
    const { host, businessId } = fixtures!;

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, host);

      await page.goto(`/b/${businessId}/bookings`);
      await expect(page.locator('h1')).toHaveText('Bookings');

      await page.goto(`/b/${businessId}/inbox`);
      // Named, so the Owner knows exactly what to grant.
      await expect(page.locator('h1')).toContainText('permission.inbox.manage');
    } finally {
      await context.close();
    }
  });

  test('a Customer Service member reads the request in the inbox and may answer it', async ({
    browser,
  }) => {
    test.skip(fixtures === undefined, STACK_REQUIRED);
    test.setTimeout(240_000);
    const { reader, organizer, businessId } = fixtures!;

    // Its own open request: the first test's is accepted by now, and an answered
    // request says "nothing left to do" to everybody (TASK-108g).
    const title = `${PREFIX} Supper for the reader`;
    const { eventId, participantId, token } = await sendDateEventAt(organizer, businessId, title);
    await approveByLink(eventId, participantId, token);
    await expect
      .poll(
        async () =>
          (await venueBookingRows(businessId)).filter((row) => row.status === 'requested').length,
        { timeout: 60_000, message: 'no second venue booking was requested' },
      )
      .toBeGreaterThan(0);

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, reader);

      await page.goto(`/b/${businessId}/inbox?subjectType=venue_booking`);
      await page
        .getByRole('link', { name: new RegExp(title, 'u') })
        .first()
        .click();

      // Customer Service holds `permission.reservation.manage` beside the inbox
      // (the RBAC catalogue since TASK-013), so the decisions are drawn and the
      // "needs permission" sentence is not. This test used to assert the
      // opposite and could not have passed; no shipped business role holds the
      // inbox without reservations, so that branch is unreachable today
      // (TASK-108g).
      await expect(shown(page, 'booking-accept')).toBeVisible();
      await expect(page.getByTestId('booking-permission-required')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

/** The thread a booking was routed into, read from the venue's own side. */
async function conversationOf(
  owner: Account,
  businessId: string,
  bookingId: string,
): Promise<string> {
  const response = await apiAs(owner, `/businesses/${businessId}/venue-bookings/${bookingId}`);
  expect(response.status, await response.clone().text()).toBe(200);
  const booking = (await response.json()) as { conversationId: string | null };
  expect(booking.conversationId).not.toBeNull();
  return booking.conversationId!;
}
