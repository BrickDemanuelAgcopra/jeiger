/**
 * TASK-248b item 5 (TASK-247c's carried check) · a golf course accepts a
 * tournament's hold request in the dashboard (`TRN-6`, `RST-7`; PRD §12 q1407,
 * q1412, q1417).
 *
 * ## What runs where
 *
 * The **course's half runs in this dashboard**: the owner opens Bookings ▸
 * Tournament requests (`/b/:businessId/bookings/tournaments`), sees the request
 * as `requested` and presses Accept — the thing under test.
 *
 * The **organizer's half runs through the API** as the organizer's own account,
 * through the routes the web console posts to: a golf tournament under the
 * seeded `golf_whs_2024` ruleset, one aggregate division, two players entered and
 * the draw locked, round 1's start list made off the 1st tee, and
 * `POST …/rounds/1/venue-hold` naming this listing's golf offer. The course's tee
 * sheet is saved through the owner's own route (`PUT …/tee-sheets/:venueTypeId`);
 * only the offer row (`business_venue_types`, `@Requires('venue.book')` on its
 * write) is SQL, like `makeVenue`.
 *
 * ## What is asserted
 *
 * What the server stored and what the organizer reads: the booking is
 * `accepted` with its capacity blocked, a `tournament` block now closes the
 * window on the tee sheet, and `GET /tournaments/:id/venue-holds` answers
 * `accepted` and `held` to the organizer.
 *
 * Grants its own flags (`tournaments`, `tournaments_golf`,
 * `tournament_venue_holds`, `venue_tee_sheets`) and cells (`venue.book` on both
 * default plans, the organizer's tournament cells) and puts each back as found.
 * The tournament stays behind under the run's prefix: `tournament_audit` is
 * append-only by trigger.
 */

/* oxlint-disable no-await-in-loop -- setup steps in order. */

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  allowTournamentOrganizer,
  apiAs,
  apiIsUp,
  apiPublic,
  claimAndApprove,
  cleanUp,
  cleanUpTournamentHolds,
  databaseIsLocal,
  defaultPlanCell,
  grantEntitlementOnDefaultPlan,
  offerGolfCourse,
  restoreTournamentOrganizer,
  seedAccount,
  seedCategory,
  seedProfileRow,
  seedStaff,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  setFlagState,
  STACK_REQUIRED,
  teeBlocksOfBooking,
  venueBookingRows,
  type Account,
} from './support/fixtures';

const PREFIX = 'p248bhold';
const FLAGS = [
  'tournaments',
  'tournaments_golf',
  'tournament_venue_holds',
  'venue_tee_sheets',
] as const;

interface Fixtures {
  readonly owner: Account;
  readonly organizer: Account;
  readonly businessId: string;
  readonly tournamentId: string;
  readonly bookingId: string;
}

let fixtures: Fixtures | undefined;
let ownerSession: readonly Cookie[] = [];
let flagsBefore: Partial<Record<(typeof FLAGS)[number], string>> = {};
let organizerCells: Readonly<Record<string, unknown>> | undefined;
let venueBookBefore: { readonly business: unknown; readonly consumer: unknown } | undefined;
let grantedTo: readonly string[] = [];
let organizerId = '';
let businessIdForCleanUp = '';

/** A test id on the page the person is looking at (Next keeps the previous route mounted, hidden). */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

/** A call that must succeed; answers its JSON. */
async function ok(
  account: Account,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  const response = await apiAs(account, path, {
    ...init,
    ...(init.method === 'POST' ? { idempotencyKey: crypto.randomUUID() } : {}),
  });
  if (!response.ok) {
    throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`);
  }
  return response.json();
}

/** React has adopted the node: a press before hydration would be a native form post. */
async function hydrated(page: Page, selector: string): Promise<void> {
  await page.waitForFunction((css) => {
    const node = document.querySelector(css);
    return node !== null && Object.keys(node).some((key) => key.startsWith('__reactFiber$'));
  }, selector);
}

/**
 * A drawn golf tournament whose round 1 starts off the 1st tee at 08:00 UTC two
 * weeks out, and its request to this course to keep that window. Answers the
 * tournament and the booking the request made.
 */
async function requestHold(
  organizer: Account,
  players: readonly Account[],
  businessId: string,
  venueTypeId: string,
): Promise<{ tournamentId: string; bookingId: string }> {
  const listed = await apiPublic('/tournament-rulesets?sport=golf');
  expect(listed.ok, `rulesets ${listed.status}`).toBe(true);
  const rulesets = (await listed.json()) as { id: string; key: string; version: number }[];
  const ruleset = rulesets.find((row) => row.key === 'golf_whs_2024' && row.version === 1);
  expect(ruleset, 'the seeded golf_whs_2024 ruleset is published').toBeDefined();
  const startsAt = Date.now() + 14 * 86_400_000;
  const created = (await ok(organizer, '/tournaments', {
    method: 'POST',
    body: {
      sport: 'golf',
      rulesetId: ruleset?.id,
      title: `${PREFIX} Club championship ${startsAt.toString(36)}`,
      region: 'US',
      currency: 'USD',
      timezone: 'UTC',
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(startsAt + 10 * 3_600_000).toISOString(),
    },
  })) as { id: string };
  const tournamentId = created.id;
  const withDivision = (await ok(organizer, `/tournaments/${tournamentId}/divisions`, {
    method: 'POST',
    body: { name: 'Open', entryKind: 'singles', format: 'aggregate', capacity: 16 },
  })) as { divisions: { id: string }[] };
  const divisionId = withDivision.divisions[0]?.id ?? '';
  await ok(organizer, `/tournaments/${tournamentId}/publish`, { method: 'POST' });
  await ok(organizer, `/tournaments/${tournamentId}/registration/open`, { method: 'POST' });
  for (const player of players) {
    await ok(player, `/tournaments/${tournamentId}/divisions/${divisionId}/entries`, {
      method: 'POST',
      body: {},
    });
  }
  await ok(organizer, `/tournaments/${tournamentId}/registration/close`, { method: 'POST' });
  await ok(organizer, `/tournaments/${tournamentId}/draw`, { method: 'POST' });

  const firstTee = new Date(startsAt);
  firstTee.setUTCHours(8, 0, 0, 0);
  const division = `/tournaments/${tournamentId}/divisions/${divisionId}`;
  await ok(organizer, `${division}/rounds/1/start-list`, {
    method: 'POST',
    body: { start: 'tee_times', firstTeeAt: firstTee.toISOString(), tees: [1] },
  });
  const asked = (await ok(organizer, `${division}/rounds/1/venue-hold`, {
    method: 'POST',
    body: { businessId, venueTypeId },
  })) as { bookingId: string; status: string };
  expect(asked.status).toBe('requested');
  return { tournamentId, bookingId: asked.bookingId };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  const unique = Date.now().toString(36);
  const [owner, organizer, ana, ben, operator, category] = await Promise.all([
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedStaff(PREFIX, 'business_verification'),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  for (const player of [ana, ben]) await seedProfileRow(player.userId);
  // Promoted before the organizer's first sign-in: the audience is a token claim.
  organizerId = organizer.userId;
  organizerCells = await allowTournamentOrganizer(organizer.userId);

  const { id: businessId } = await seedUnclaimedBusiness({
    name: `${PREFIX} Fairway Links ${unique}`,
    slug: `${PREFIX}-fairway-${unique}`,
    categoryId: category.id,
  });
  businessIdForCleanUp = businessId;
  await claimAndApprove({ claimant: owner, operator, businessId });

  for (const key of FLAGS) flagsBefore[key] = await setFlagState(key, 'enabled');

  /*
   * Accept carries `@Requires('venue.book')`. `entitlements` ships empty, so the
   * cell is granted on both default plans — the business one a business key
   * reads under `business_plan_holder`, the consumer one the owner's own account
   * reads without it (as `venue-bookings.spec.ts` grants both) — and put back as
   * found.
   */
  venueBookBefore = {
    business: await defaultPlanCell('venue.book'),
    consumer: await defaultPlanCell('venue.book', 'consumer'),
  };
  grantedTo = [owner.userId];
  for (const audience of ['business', 'consumer'] as const) {
    await grantEntitlementOnDefaultPlan({
      audience,
      featureKey: 'venue.book',
      value: true,
      userId: owner.userId,
    });
  }

  // The course: the golf offer, and its tee sheet through the owner's route.
  const venueTypeId = await offerGolfCourse(businessId);
  await ok(owner, `/businesses/${businessId}/tee-sheets/${venueTypeId}`, {
    method: 'PUT',
    body: {
      firstTee: '07:00',
      lastTee: '16:00',
      intervalMin: 10,
      days: [0, 1, 2, 3, 4, 5, 6],
      playersPerTeeTime: 4,
      minPlayers: 1,
      pairing: 'open',
      products: [{ holes: 18, pricePerPlayerMinor: 6000 }],
    },
  });

  const { tournamentId, bookingId } = await requestHold(
    organizer,
    [ana, ben],
    businessId,
    venueTypeId,
  );
  fixtures = { owner, organizer, businessId, tournamentId, bookingId };
  ownerSession = await sessionCookies(browser, owner);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  if (businessIdForCleanUp !== '') await cleanUpTournamentHolds(businessIdForCleanUp);
  if (venueBookBefore !== undefined) {
    await setDefaultPlanCell('venue.book', venueBookBefore.business, grantedTo);
    await setDefaultPlanCell('venue.book', venueBookBefore.consumer, grantedTo, 'consumer');
  }
  if (organizerCells !== undefined) await restoreTournamentOrganizer(organizerCells, organizerId);
  for (const [key, state] of Object.entries(flagsBefore)) {
    await setFlagState(key, state === 'enabled' ? 'enabled' : 'disabled');
  }
  await cleanUp(PREFIX);
});

test('TRN-6 — the course accepts a tournament’s hold request in the dashboard', async ({
  page,
}) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  const { organizer, businessId, tournamentId, bookingId } = fixtures as Fixtures;
  await useSession(page, ownerSession);

  await page.goto(`/b/${businessId}/bookings/tournaments`);
  await expect(page.getByRole('heading', { name: 'Tournament requests', level: 1 })).toBeVisible({
    timeout: 30_000,
  });
  const card = shown(page, 'tournament-hold-card');
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute('data-status', 'requested');
  await expect(card.getByTestId('tournament-hold-start')).toHaveText('Tee times');
  await expect(card.getByTestId('tournament-hold-players')).toHaveText('2 players');

  await hydrated(page, '[data-testid="tournament-hold-accept"]');
  await shown(page, 'tournament-hold-accept').click();
  await page.waitForURL(/[?&]done=accepted/u, { timeout: 60_000 });
  await expect(shown(page, 'tournament-hold-done')).toHaveText(
    'Accepted. The window is closed on your sheet and the organizer has been told.',
  );

  // What the server stored: the booking accepted and holding the sheet…
  await expect
    .poll(async () => (await venueBookingRows(businessId)).find((row) => row.id === bookingId), {
      timeout: 30_000,
    })
    .toMatchObject({ status: 'accepted', capacity_blocked: true });
  expect(await teeBlocksOfBooking(bookingId)).toEqual([{ reason: 'tournament' }]);
  // …and what the organizer reads.
  const holds = (await ok(organizer, `/tournaments/${tournamentId}/venue-holds`)) as {
    bookingId: string;
    status: string;
    held: boolean;
  }[];
  expect(holds.find((hold) => hold.bookingId === bookingId)).toMatchObject({
    status: 'accepted',
    held: true,
  });

  // The decided request offers nothing more on the page.
  await expect(shown(page, 'tournament-hold-card')).toHaveAttribute('data-status', 'accepted');
  await expect(shown(page, 'tournament-hold-settled')).toBeVisible();
  await expect(shown(page, 'tournament-hold-accept')).toHaveCount(0);
});
