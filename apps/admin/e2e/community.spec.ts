/**
 * P55's acceptance criteria, end to end.
 *
 * > Playwright smoke; scheme edit changes what `/events/new` offers.
 *
 * ## The scheme criterion, and why it is read as a different account
 *
 * The chain: the console's scheme editor → a Server Action checking CSRF and
 * `permission.config.edit` → `PATCH /admin/cost-share/schemes/:id` → the
 * `cost_share_schemes` row and an `admin_audit` row in one transaction → what
 * `GET /events/:eventId/cost-share/schemes` offers **an organizer, for their
 * own event**.
 *
 * That last route is what `/events/new` renders. P52's cost-share section draws
 * its options from the list the API sent rather than from a contracts constant,
 * precisely so an administrator's decision reaches the form — so asserting the
 * route *as the organizer* is asserting the form, without a second browser
 * context whose only job would be to read a `<select>`. The same argument
 * `entitlements.spec.ts` makes for reading `/me/can` as the subscriber.
 *
 * Reading it as the operator would prove much less: a Super Admin resolves
 * `can()` differently, and a scheme with a `feature_key` is asked through the
 * same resolver.
 *
 * ## The smoke, and what it is actually checking
 *
 * Not "the page returned 200": every screen in this console renders a
 * `ReadNotice` instead of failing when a read is refused, so a 200 is
 * compatible with a screen that showed nothing. Each smoke assertion names
 * something only a working read produces — the seeded group in the queue, the
 * event-type table with its flag column, the six children that say which task
 * builds them.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpEvents,
  cleanUpGroups,
  databaseIsLocal,
  groupStatus,
  offeredSchemeCodes,
  relaxInternalMfa,
  restoreInternalMfa,
  restoreScheme,
  schemeRow,
  seedConsumer,
  seedGroup,
  seedMeetupDraft,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

/* oxlint-disable no-await-in-loop -- each iteration navigates the *same* page
   object, so the awaits are sequential by necessity: `Promise.all` would race
   several `goto` calls against one browser tab. */

const PREFIX = 'p55com';

/**
 * The scheme this spec turns off and on again.
 *
 * `EQUAL` on a Meetup Event — `CS-1`'s "equal % split". PDD §8.3 gives it no
 * `feature_key` and no region list by default, so it is offered to everybody,
 * which makes "it disappeared" attributable to this spec's own edit and nothing
 * else. A scheme behind a capability would have a second reason to be absent.
 */
const SCHEME_TYPE = 'meetup';
const SCHEME_CODE = 'EQUAL';

let admin: StaffAccount | undefined;
let organizer: StaffAccount | undefined;
let session: readonly Cookie[] = [];
let pendingGroupId: string | undefined;
let eventId: string | undefined;
let schemeId: string | undefined;
let schemeWasEnabled = true;

test.beforeAll(async ({ browser }) => {
  // Registration and sign-in each cost an Argon2id hash, deliberately.
  test.setTimeout(240_000);

  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  session = await sessionCookies(browser, admin);

  organizer = await seedConsumer(PREFIX);

  const group = await seedGroup({
    prefix: PREFIX,
    status: 'pending',
    organizerId: organizer.userId,
    /*
     * What the queue is *for*: a reviewer decides with the scan in front of
     * them, so a seeded queue row carrying none would prove the weaker half.
     *
     * Shaped as `PolicyFindingSchema`, which is not optional — the console
     * parses every group with the contracts schema, so a finding of an invented
     * shape makes the page read as unavailable rather than showing a bad row.
     */
    policyFindings: [
      {
        kind: 'prohibited_term',
        field: 'description',
        excerpt: 'seeded by the P55 suite',
        confidence: 0.9,
      },
    ],
  });
  pendingGroupId = group.id;

  await seedGroup({
    prefix: PREFIX,
    status: 'approved',
    visibility: 'private',
    organizerId: organizer.userId,
  });

  const draft = await seedMeetupDraft(organizer, `${PREFIX} dinner`);
  eventId = draft.eventId;

  const row = await schemeRow(SCHEME_TYPE, SCHEME_CODE);
  if (row !== undefined) {
    schemeId = row.id;
    schemeWasEnabled = row.enabled;
  }
});

test.afterAll(async () => {
  if (admin === undefined) return;
  // Put the catalogue back before anything else: a scheme left disabled would
  // change what every later run of every other suite is offered.
  if (schemeId !== undefined) await restoreScheme(schemeId, schemeWasEnabled);
  await cleanUpEvents(PREFIX);
  await cleanUpGroups(PREFIX);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(admin === undefined, STACK_REQUIRED);
});

test('a scheme turned off in the console stops being offered on the event form', async ({
  page,
}) => {
  test.setTimeout(180_000);
  expect(schemeId, 'the cost-share catalogue is not seeded').toBeDefined();

  // 1. The organizer is offered it today. This is the list `/events/new`
  //    renders — read as the organizer, for their own event.
  const before = await offeredSchemeCodes(organizer as StaffAccount, eventId as string);
  expect(before).toContain(SCHEME_CODE);

  // 2. The console turns it off, through the Server Action and the API.
  await useSession(page, session);
  await page.goto('/events/cost-share-proposals');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cost-share proposals');

  const row = page.locator('article').filter({ hasText: SCHEME_CODE }).first();
  // The checkbox rather than the badge: "offered" appears in both, and the
  // checkbox is the thing whose state the save actually changes.
  await expect(row.getByRole('checkbox', { name: 'Offered' })).toBeChecked();
  await row.getByRole('checkbox', { name: 'Offered' }).uncheck();
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.getByText('Saved. Organizers see this on their next form.')).toBeVisible();

  // 3. The organizer is no longer offered it. No cache to wait out: the
  //    catalogue is read per request, unlike the entitlement matrix.
  await expect
    .poll(async () => offeredSchemeCodes(organizer as StaffAccount, eventId as string), {
      timeout: 20_000,
    })
    .not.toContain(SCHEME_CODE);

  // 4. And back, so the assertion is about the edit rather than about the
  //    direction of the edit.
  await page.reload();
  const again = page.locator('article').filter({ hasText: SCHEME_CODE }).first();
  await again.getByRole('checkbox', { name: 'Offered' }).check();
  await again.getByRole('button', { name: 'Save' }).click();
  await expect(again.getByText('Saved. Organizers see this on their next form.')).toBeVisible();

  await expect
    .poll(async () => offeredSchemeCodes(organizer as StaffAccount, eventId as string), {
      timeout: 20_000,
    })
    .toContain(SCHEME_CODE);
});

test('the approval queue shows the evidence, and a decision moves the row', async ({ page }) => {
  test.setTimeout(120_000);
  await useSession(page, session);

  await page.goto('/groups/pending-approval');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pending approval');

  const queued = page.getByRole('link', { name: new RegExp(`^${PREFIX}-`, 'u') }).first();
  await expect(queued).toBeVisible();
  // The evidence column is the reason this screen exists rather than being a
  // filter of All: a decision made without it is a rubber stamp.
  await expect(page.getByText('1 policy')).toBeVisible();

  await queued.click();
  await expect(page.getByRole('heading', { name: 'Review evidence' })).toBeVisible();
  // `.first()`: the finding's kind appears as a badge and again inside the
  // detail cell, and matching both is a strict-mode violation rather than a
  // stronger assertion.
  await expect(page.getByText('prohibited_term').first()).toBeVisible();

  await page.getByRole('button', { name: 'Approve' }).click();

  // Asserted against the row rather than against the screen: a console that
  // said "approved" and wrote nothing is the failure worth catching.
  await expect
    .poll(async () => groupStatus(pendingGroupId as string), { timeout: 20_000 })
    .toBe('approved');
});

test('every §40 community screen renders what only a working read produces', async ({ page }) => {
  test.setTimeout(180_000);
  await useSession(page, session);

  await page.goto('/groups/all');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All groups');
  // This run seeds two groups, so the table is drawn and the evidence column —
  // the one this console exists for — is there to assert.
  await expect(page.getByRole('columnheader', { name: 'Review evidence' })).toBeVisible();

  await page.goto('/groups/private');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Private groups');
  await expect(
    page.getByRole('link', { name: new RegExp(`^${PREFIX}-`, 'u') }).first(),
  ).toBeVisible();

  await page.goto('/groups/roles');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Group roles');
  // The ladder comes from the RBAC catalogue, so the Primary Organizer is
  // always there — an empty table would mean the catalogue stopped being read.
  await expect(page.getByText('group.primary_organizer')).toBeVisible();

  await page.goto('/groups/discussions');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Group discussions');
  await expect(page.getByText('group.discussion_default_sort')).toBeVisible();

  await page.goto('/groups/group-reviews');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Group reviews');

  await page.goto('/events');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Events');
  // Both halves of "can this kind be created": the capability and the flag.
  await expect(page.getByText('event.create.date')).toBeVisible();
  await expect(page.getByText('date_events')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Editor and character limits' })).toBeVisible();

  await page.goto('/events/all');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All events');
  await expect(page.getByRole('columnheader', { name: 'Negotiation' })).toBeVisible();
  await expect(page.getByText(`${PREFIX} dinner`)).toBeVisible();

  for (const [slug, heading] of [
    ['meetup-events', 'Meetup Events'],
    ['date-events', 'Date Events'],
    ['community-elite', 'Community and Elite events'],
    ['online-hybrid-recurring', 'Online, hybrid and recurring'],
    ['venue-bookings', 'Venue bookings'],
  ] as const) {
    await page.goto(`/events/${slug}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  }

  await page.goto('/rsvps-attendance/rsvps');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('RSVPs');
  /*
   * The filter rather than a column header: nobody has RSVPed in this run, and
   * `DataTable` renders a sentence instead of an empty `<tbody>` — which is the
   * behaviour worth having and the reason an assertion here must not depend on
   * rows existing.
   */
  await expect(page.getByRole('combobox', { name: 'Answer' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Where the rules are' })).toBeVisible();
});

test('the six children P55 left planned are built now, and none is a placeholder', async ({
  page,
}) => {
  await useSession(page, session);

  // P55 drew these as `PlannedPanel`s naming TASK-086/087; P86c and P87 built
  // them. The assertion kept naming the placeholders, and nobody saw it because
  // a failing `beforeAll` above had kept this test from running (TASK-108g).
  for (const [path, heading] of [
    ['/events/paid', 'Paid events'],
    ['/events/templates', 'Event templates'],
    ['/rsvps-attendance/waitlists', 'Waitlists'],
    ['/rsvps-attendance/tickets', 'Ticket orders'],
    ['/rsvps-attendance/qr-check-ins', 'QR check-ins'],
    ['/rsvps-attendance/no-shows', 'No-shows'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await expect(page.getByRole('heading', { name: /^Planned in /u })).toHaveCount(0);
  }
});
