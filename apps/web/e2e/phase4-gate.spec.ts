/**
 * The Phase-4 consumer gate on the web (TASK-094j; PDD §18, §19).
 *
 * Two things, in one serial file because the second reads what the first
 * wrote:
 *
 * 1. **One journey across the phase**, walked by one person with every safety
 *    default on and the pilot's edge headers present (P75's rule: every earlier
 *    spec reached its subject by switching a neighbouring rule off, and the
 *    Phase-3 gate found five defects in the seams). Alice, a verified dater in
 *    the pilot city with a match, opens a product card's *Create Event ▸ Date
 *    Event* and is asked who it is with (PRD §12 q450 — the draft names the
 *    match, so the match rule, on by default, has an invitee it accepts); books
 *    a table and joins a line at a restaurant (`RST-1`, the first web spec to
 *    walk either); asks a listing a question (`QA-1`); and starts a Talk thread
 *    in her city. Each step asserts the **stored row**, not the text on screen.
 * 2. **An axe sweep over every page Phase 4 added** (`support/phase4-routes.ts`,
 *    55 pages, held to the file system by a unit test), WCAG 2.1 A/AA with
 *    `a11y.spec.ts`'s one tracked rule, plus exactly one `<h1>` per page. Each
 *    route says whether it was swept with real rows, an empty list, or the
 *    page's refusal sentence — and which feature spec sweeps the rest.
 *
 * Needs api-core, notification-worker is not required, and the local stores;
 * skips with the commands otherwise. Talk posts in a supported Toronto, which
 * `e2e/global-setup.ts` makes when no staging seed has (TASK-108h).
 */

/* oxlint-disable no-await-in-loop -- the sweep visits pages one at a time in one tab, and
   the match poll waits on a listener that runs after the request that caused it. */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowDating,
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpDaters,
  cleanUpEvents,
  cleanUpForum,
  clearConfig,
  clearFeedOrderCache,
  closeRestaurant,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableDateEventPilot,
  enableFlag,
  flagStateOf,
  forumThreadRow,
  gateApiCall,
  grantPhotoVerified,
  markEmailVerified,
  openRestaurant,
  participantIdByName,
  PILOT_EDGE_HEADERS,
  reservationRowOf,
  restoreDateEventMatchRule,
  restoreDateEventPilot,
  restoreDatingRules,
  restoreFlagState,
  seedDaters,
  seedListing,
  setConfig,
  supportedCityId,
  TALK_CATEGORY,
  TALK_CITY,
  userIdByDisplayName,
  waitlistRowOf,
  type OpenRestaurant,
  type SeededListing,
} from './support/fixtures';
import { PHASE4_ROUTES, type Phase4World } from './support/phase4-routes';

const PREFIX = 'p94jgate';
/** Daters' homes get their own prefix, or they inherit the listing's centroid-less city. */
const DATER_PREFIX = 'p94jdaters';
const CITY = TALK_CITY;
const CATEGORY = TALK_CATEGORY;
const QUESTION = `${PREFIX}: is there step-free access to the back room?`;
const THREAD_TITLE = `${PREFIX} Best late dinner near Union Station?`;
const THREAD_BODY = `Somewhere open past eleven on a weeknight, ${PREFIX}.`;
const FORUM_LIMITS = {
  threadsPerDay: 5,
  repliesPerDay: 20,
  titleMax: 120,
  bodyMax: 2_000,
  replyMax: 1_000,
};
/** Flags this spec turns on, put back as it found them. */
const TOUCHED_FLAGS = ['business_qa', 'talk_forum', 'masonry_home_v2'] as const;

/** WCAG 2.1 A and AA; `color-contrast` is `a11y.spec.ts`'s tracked palette defect. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

interface Person {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly userId: string;
  readonly displayName: string;
  readonly email: string;
  readonly password: string;
}

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

/** A browser in the pilot city: the edge's headers on every request to the web origin only. */
async function pilotContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext();
  const origin = new URL(test.info().project.use.baseURL ?? 'http://localhost:3000').origin;
  await context.route(`${origin}/**`, async (route) => {
    await route.continue({ headers: { ...route.request().headers(), ...PILOT_EDGE_HEADERS } });
  });
  return context;
}

async function signUp(browser: Browser, first: string): Promise<Person> {
  const context = await pilotContext(browser);
  const page = await context.newPage();
  const account = freshAccount();
  account.displayName = `${PREFIX} ${first} ${account.displayName}`;
  await registerThroughForm(page, account);
  const userId = await userIdByDisplayName(account.displayName);
  await markEmailVerified(userId);
  return {
    context,
    page,
    userId,
    displayName: account.displayName,
    email: account.email,
    password: account.password,
  };
}

async function tokenOf(person: Person): Promise<string> {
  const session = await gateApiCall<{ tokens: { accessToken: string } }>('/auth/login', {
    method: 'POST',
    body: { email: person.email, password: person.password },
  });
  return session.tokens.accessToken;
}

async function axe(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(
    violations,
    `${label}\n` +
      violations
        .map(
          (violation) =>
            `${violation.id} (${String(violation.impact)}): ${violation.help}\n` +
            violation.nodes.map((node) => `    ${node.html}`).join('\n'),
        )
        .join('\n'),
  ).toEqual([]);
}

test.describe('the Phase-4 consumer gate (P94j)', () => {
  test.describe.configure({ mode: 'serial' });

  let listing: SeededListing;
  let restaurant: OpenRestaurant | undefined;
  let alice: Person;
  let bob: Person;
  let cityId: string | null = null;
  const flagsBefore = new Map<string, string>();
  const world: {
    -readonly [K in keyof Phase4World]: Phase4World[K];
  } = {
    listingSlug: '',
    listingId: '',
    productId: '',
    restaurantSlug: '',
    reservationId: '',
    partyId: '',
    eventId: '',
    threadId: '',
  };

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(300_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    for (const flag of TOUCHED_FLAGS) flagsBefore.set(flag, await flagStateOf(flag));

    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    await cleanUpDaters(DATER_PREFIX);

    listing = await seedListing({ prefix: PREFIX, open: true });
    restaurant = await openRestaurant(PREFIX);
    cityId = await supportedCityId(CITY);
    world.listingSlug = listing.slug;
    world.listingId = listing.businessId;
    world.productId = listing.productId;
    world.restaurantSlug = restaurant.slug;

    await enableFlag('masonry_home_v2');
    await enableFlag('business_qa');
    await enableFlag('talk_forum');
    await setConfig('forum.limits', FORUM_LIMITS);
    await clearFeedOrderCache();
    await allowDating();

    alice = await signUp(browser, 'Alice');
    bob = await signUp(browser, 'Bob');
    await seedDaters(DATER_PREFIX, [
      { userId: alice.userId, gender: 'woman' },
      { userId: bob.userId, gender: 'man' },
    ]);
    for (const person of [alice, bob]) {
      await allowEventCreation(person.userId, { dateMode: true });
    }
    // `allowEventCreation` opens the two flags untargeted and turns the match
    // rule off; the pilot narrows the flags and the rule goes back on — the
    // configuration staging ships (P75).
    await enableDateEventPilot();
    await restoreDateEventMatchRule();
    await grantPhotoVerified([alice.userId, bob.userId]);

    // A match, made through the swipe routes both of them would press.
    const [aliceToken, bobToken] = await Promise.all([tokenOf(alice), tokenOf(bob)]);
    await gateApiCall('/me/dating/swipes', {
      method: 'POST',
      token: aliceToken,
      body: { targetId: bob.userId, action: 'like' },
    });
    await gateApiCall('/me/dating/swipes', {
      method: 'POST',
      token: bobToken,
      body: { targetId: alice.userId, action: 'like' },
    });
    const deadline = Date.now() + 60_000;
    for (;;) {
      const page = await gateApiCall<{ items: { status: string; otherUserId: string }[] }>(
        '/me/dating/matches?limit=30',
        { token: aliceToken },
      );
      if (
        page.items.some((match) => match.otherUserId === bob.userId && match.status === 'active')
      ) {
        break;
      }
      if (Date.now() > deadline) throw new Error('The mutual like never became a match.');
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await alice?.context.close();
    await bob?.context.close();
    await cleanUpForum([alice?.userId, bob?.userId].filter((id): id is string => id !== undefined));
    if (restaurant !== undefined) await closeRestaurant(restaurant);
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    await cleanUpDaters(DATER_PREFIX);
    await clearConfig('forum.limits');
    await restoreDatingRules();
    await restoreDateEventPilot();
    await restoreDateEventMatchRule();
    for (const [flag, state] of flagsBefore) await restoreFlagState(flag, state);
  });

  test('one person across the phase, with every default on', async () => {
    test.setTimeout(420_000);
    const { page } = alice;

    /* --- q450 · §7.1 steps 1–2: the card's Date Event names the match ---- */
    await expect(async () => {
      await page.goto('/');
      await expect(
        page.getByRole('article').filter({ hasText: listing.productName }).first(),
      ).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
    const card = page.getByRole('article').filter({ hasText: listing.productName }).first();
    await card.getByRole('button', { name: `More actions for ${listing.productName}` }).click();
    await page.getByRole('menuitem', { name: /^Create Event/u }).click();
    await page.getByRole('menuitem', { name: /^Date Event/u }).click();

    const chooser = page.getByRole('dialog', { name: `A date around ${listing.productName}` });
    await expect(chooser).toBeVisible();
    await axe(page, 'the date invitee dialog');
    await chooser.getByRole('button', { name: `With ${bob.displayName}` }).click();

    await page.waitForURL(/\/events\/new\?draft=[0-9a-f-]{36}$/u);
    await expect(shown(page, 'draft-match')).toHaveText(`A date with ${bob.displayName}`);
    await page.getByLabel('Title').fill(`${PREFIX} dinner`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    world.eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';
    await expect(
      page.getByRole('list', { name: 'Participants' }).getByText(bob.displayName),
    ).toBeVisible();
    // Stored: the match's other seat is the event's participant.
    expect(await participantIdByName(world.eventId, bob.displayName)).toMatch(/^[0-9a-f-]{36}$/u);

    /* --- RST-1: a table ---------------------------------------------------- */
    // Tomorrow in the restaurant's own zone (`openRestaurant` writes
    // Europe/London): today's slots run out late in the London evening, and
    // the page's default day is today — so an unpinned day made this journey
    // fail for the last hours of every day (found at TASK-096, 23:30 BST).
    const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(
      new Date(Date.now() + 86_400_000),
    );
    await page.goto(`/biz/${world.restaurantSlug}/reserve?date=${tomorrow}`);
    const slot = shown(page, 'reserve-slot').first();
    await expect(slot).toBeVisible({ timeout: 15_000 });
    await slot.click();
    const confirm = shown(page, 'confirm-form');
    await expect(confirm).toBeVisible();
    const name = confirm.getByLabel('Your name');
    if ((await name.inputValue()).length === 0) await name.fill(alice.displayName);
    // Required: "The restaurant texts you a reminder and can reach you on the day."
    await confirm.getByLabel('Mobile number').fill('+447700900123');
    await confirm.getByRole('button', { name: 'Confirm the booking' }).click();
    await page.waitForURL(/\/reservations\/[0-9a-f-]{36}\?booked=1$/u);
    world.reservationId = /\/reservations\/([0-9a-f-]{36})/u.exec(page.url())?.[1] ?? '';
    const booking = await reservationRowOf(restaurant?.businessId ?? '', alice.userId);
    expect(booking).toMatchObject({ id: world.reservationId, status: 'confirmed' });

    /* --- RST-1: a place in line ------------------------------------------- */
    await page.goto(`/biz/${world.restaurantSlug}/waitlist`);
    const join = shown(page, 'join-form');
    await expect(join).toBeVisible();
    const guest = join.getByLabel('Your name');
    if ((await guest.inputValue()).length === 0) await guest.fill(alice.displayName);
    await join.getByLabel('How many of you').fill('2');
    await join.getByRole('button', { name: 'Join the line' }).click();
    await expect(shown(page, 'waitlist-joined')).toBeVisible();
    const party = await waitlistRowOf(restaurant?.businessId ?? '', alice.userId);
    expect(party?.status).toBe('waiting');
    world.partyId = party?.id ?? '';

    /* --- QA-1: a question, stored ----------------------------------------- */
    await page.goto(`/biz/${listing.slug}/qa`);
    const ask = page.getByRole('form', { name: 'Ask this listing a question' });
    await ask.getByLabel('Your question').fill(QUESTION);
    await ask.getByRole('button', { name: 'Ask' }).click();
    await expect(
      page.getByTestId('qa-question').filter({ hasText: QUESTION }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByTestId('qa-question').filter({ hasText: QUESTION }).first(),
    ).toBeVisible();

    /* --- Talk: a thread in her city --------------------------------------- */
    test.skip(
      cityId === null,
      `needs a supported city named ${CITY} (e2e/global-setup.ts makes one)`,
    );
    await page.goto(`/talk/new?city=${cityId ?? ''}`);
    const form = page.getByRole('form', { name: 'New thread' });
    await form.getByLabel('Category').selectOption({ label: CATEGORY });
    for (const [label, value] of [
      ['Title', THREAD_TITLE],
      ['What would you like to ask or say?', THREAD_BODY],
    ] as const) {
      // WebKit can empty a controlled input after fill() (P88d); read it back.
      await expect(async () => {
        await form.getByLabel(label).fill(value);
        await expect(form.getByLabel(label)).toHaveValue(value);
      }).toPass({ timeout: 10_000 });
    }
    await form.getByRole('button', { name: 'Post thread' }).click();
    await page.waitForURL(/\/talk\/[0-9a-f-]{36}$/u);
    world.threadId = new URL(page.url()).pathname.split('/').pop() ?? '';
    expect(await forumThreadRow(world.threadId)).toMatchObject({
      title: THREAD_TITLE,
      status: 'published',
    });
  });

  test('every page Phase 4 added passes axe and has one h1', async ({ browser }) => {
    test.setTimeout(900_000);
    const visitorContext = await pilotContext(browser);
    const visitor = await visitorContext.newPage();
    const failures: string[] = [];

    try {
      for (const route of PHASE4_ROUTES) {
        const path = route.path(world);
        const page = route.viewer === 'member' ? alice.page : visitor;
        await page.goto(path, { waitUntil: 'networkidle' });
        try {
          await axe(page, `${path} (${route.state})`);
          await expect(page.locator('h1'), `h1 count on ${path}`).toHaveCount(1);
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      await visitorContext.close();
    }

    expect(failures, failures.join('\n\n')).toEqual([]);
  });
});
