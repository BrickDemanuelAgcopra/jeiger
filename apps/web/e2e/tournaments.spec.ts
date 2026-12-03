/**
 * TASK-244e · tournaments on the web (`TRN-1`, `TRN-9`; feature map §14a).
 *
 * One pickleball doubles tournament, from an empty console to a drawn bracket,
 * asserting what the server stored after every press:
 *
 * 1. **The organizer** (an organizer account on a comped `organizer_starter`
 *    plan, `allowTournaments`) drafts it at `/tournaments/new`, adds a free
 *    single-elimination doubles division, publishes and opens registration.
 * 2. **Two players register free**: Ana enters naming Bea by her profile link
 *    (the entry waits for her), and Bea accepts on the tournament page — the
 *    entry is confirmed. A second team (Cy and Dee) enters through the API,
 *    because a draw needs two confirmed entries per division.
 * 3. **The organizer closes registration and locks the draw**, and the public
 *    page draws the bracket — a final between the two teams, by name.
 * 4. A signed-out visitor reads the page and is asked to sign in to register.
 * 4a. TASK-244e (the TASK-244d scoring layer): **the match is played to a
 *    confirmed result**. The organizer gives the final a court and a time in
 *    the console (a date box and a time box, not `datetime-local`, q1211), calls
 *    it and starts it; Ana enters an impossible score (11–10) and is told in
 *    plain words which game is wrong, keeps her boxes, fixes it and saves; Cy,
 *    on the other side, confirms. The stored match is `final` with the games,
 *    the log reads reported → confirmed, the tournament is `live`, and the
 *    bracket names the winner with the court and the score.
 * 4b. TASK-246a (q1384): **the organizer saves a shared floor** — a box of one
 *    court is named and keeps its text, then "Court 1, Court 2" is stored
 *    (read back from `GET …/court-groups`) and shown after a reload.
 * 5. TASK-244i: a second tournament, made through the API, is listed under
 *    "Open tournaments" for a signed-out visitor (filtered by sport, paged by
 *    "More"); Fay registers naming her partner **by email**, the entry waits on
 *    a member with no account, and the emailed link — its token planted on the
 *    row, standing in for the mailbox (`plantTournamentInvite`) — asks a
 *    signed-out visitor to sign in and lets Gus, signed in, claim it: the entry
 *    is confirmed with Gus bound to the member row.
 *
 * Grants its own flags (`tournaments`, `tournaments_pickleball`) and plan cells
 * and puts them back as found. The run's tournament stays behind under its
 * prefix: `tournament_audit` is append-only by trigger, so its rows cannot be
 * deleted (the TASK-106f rule for append-only children).
 *
 * TASK-244j: **a person holds a browser only for their own part.** The
 * organizer, Ana and Bea sign in once; between turns they keep their cookies
 * (`leave`) and no page, and come back from them (`enter`). Every live WebKit
 * page is a WPEWebProcess of 0.4–0.7 GB, and a jeiger-ci-b instance holds the
 * whole stack in 10 GiB: kept open for the whole story beside Cy, Fay, Gus
 * and a stranger, up to six of them drove the instance to its cap, and the
 * reclaim stalled everything — a frame took 57 s, a box never took its text,
 * Postgres dropped its connections. At most two pages are live now.
 */

/* oxlint-disable no-await-in-loop -- one tournament, driven in sequence. */

import { AxeBuilder } from '@axe-core/playwright';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';

import {
  API_REQUIRED,
  API_URL,
  apiIsUp,
  freshAccount,
  hydrated,
  registerThroughForm,
} from './support/api';
import {
  allowTournaments,
  cleanUpAccounts,
  DATABASE_REQUIRED,
  databaseIsLocal,
  markEmailVerified,
  plantTournamentInvite,
  restoreTournaments,
  seedProfileRow,
  tournamentByTitle,
  tournamentEntriesOf,
  tournamentMatchCount,
  tournamentMatchesOf,
  tournamentMembersOf,
  userIdByDisplayName,
  type TournamentsRestore,
} from './support/fixtures';

const PREFIX = 'p244etrn';
const RUN = Date.now().toString(36);
const TITLE = `${PREFIX} Open ${RUN}`;
const DIVISION = 'Open doubles';
const API = `${API_URL}/api/v1`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let restore: TournamentsRestore | undefined;
let organizerId = '';
let beaId = '';
let tournamentId = '';
let organizerToken = '';
let cy: Awaited<ReturnType<typeof registerByApi>> | undefined;

interface ApiAccount {
  readonly userId: string;
  readonly token: string;
}

type Person = 'organizer' | 'ana' | 'bea';

/** The cookies each signed-in person left with: a session, not a browser. */
const sessions = new Map<Person, Awaited<ReturnType<BrowserContext['storageState']>>>();
/** Every page still open, so `afterAll` closes what a failed test left. */
const live = new Set<Page>();

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  live.add(page);
  return page;
}

/** Somebody signed in before comes back for their turn, from their cookies. */
async function enter(browser: Browser, person: Person): Promise<Page> {
  const storageState = sessions.get(person);
  if (storageState === undefined) throw new Error(`${person} has not signed in yet`);
  const context = await browser.newContext({ storageState });
  const page = await context.newPage();
  live.add(page);
  return page;
}

/** Their turn is over: keep the cookies (a refreshed session included), close the page. */
async function leave(person: Person, page: Page): Promise<void> {
  sessions.set(person, await page.context().storageState());
  live.delete(page);
  await page.context().close();
}

async function signUp(page: Page, name: string): Promise<{ userId: string; displayName: string }> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${name} ${account.displayName}`;
  await registerThroughForm(page, account);
  const userId = await userIdByDisplayName(account.displayName);
  await seedProfileRow(userId);
  return { userId, displayName: account.displayName };
}

/** Register through the API: an account that never needs a browser. */
async function registerByApi(
  name: string,
): Promise<ApiAccount & { email: string; password: string }> {
  const account = freshAccount();
  const displayName = `${PREFIX} ${name} ${account.displayName}`;
  const register = () =>
    fetch(`${API}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: account.email, password: account.password, displayName }),
      signal: AbortSignal.timeout(60_000),
    });
  let response = await register();
  // `THROTTLE_BUCKETS.auth` is twenty a minute across the whole shard: the
  // specs before this one sign people up in a burst, and this spec's setup
  // then met a 429 on every retry (CI 47114526432, 47118354634). Wait the
  // window out once — the throttler names it in `Retry-After[-<bucket>]` —
  // so the sign-ups after this one also start in a fresh minute.
  if (response.status === 429) {
    const header = [...response.headers.entries()].find(([key]) =>
      key.toLowerCase().startsWith('retry-after'),
    );
    const seconds = Number(header?.[1] ?? 60);
    await new Promise((resolve) =>
      setTimeout(resolve, (Number.isFinite(seconds) ? seconds + 1 : 61) * 1_000),
    );
    response = await register();
  }
  expect(response.ok, `register ${response.status}`).toBe(true);
  const session = (await response.json()) as { tokens: { accessToken: string } };
  const userId = await userIdByDisplayName(displayName);
  await markEmailVerified(userId);
  await seedProfileRow(userId);
  return { userId, token: session.tokens.accessToken, ...account };
}

async function apiPost(path: string, token: string, body: unknown = {}): Promise<unknown> {
  const response = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  expect(response.ok, `${path} ${response.status}`).toBe(true);
  return response.json();
}

async function signInThroughForm(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  const form = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: /^sign in$/iu }) });
  await form.getByLabel(/email/iu).fill(email);
  await form.getByLabel(/password/iu).fill(password);
  await form.getByRole('button', { name: /^sign in$/iu }).click();
  await expect(page).toHaveURL(`${new URL(page.url()).origin}/`, { timeout: 60_000 });
}

/** Fill a box until it holds the value — WebKit can leave an input empty (P88d). */
async function fill(scope: Locator, label: string, value: string): Promise<void> {
  const box = scope.getByLabel(label, { exact: true });
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass({ timeout: 30_000 });
}

async function statusIs(expected: string): Promise<void> {
  await expect
    .poll(async () => (await tournamentByTitle(TITLE))?.status, { timeout: 30_000 })
    .toBe(expected);
}

async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

test.describe('TRN-1 / TRN-9 — a tournament from console to bracket (TASK-244e)', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    await cleanUpAccounts(PREFIX);

    // The organizer is promoted before signing in: the audience is a token claim.
    const owner = await registerByApi('organizer');
    organizerId = owner.userId;
    organizerToken = owner.token;
    restore = await allowTournaments(organizerId);
    const organizer = await newPerson(browser);
    await signInThroughForm(organizer, owner.email, owner.password);
    await leave('organizer', organizer);

    const ana = await newPerson(browser);
    await signUp(ana, 'Ana');
    await leave('ana', ana);
    const bea = await newPerson(browser);
    beaId = (await signUp(bea, 'Bea')).userId;
    await leave('bea', bea);
  });

  test.afterAll(async () => {
    if (restore !== undefined) await restoreTournaments(restore, organizerId);
    for (const page of live) await page.context().close();
    live.clear();
    sessions.clear();
    await cleanUpAccounts(PREFIX);
  });

  test('the organizer drafts a doubles tournament, publishes it and opens registration', async ({
    browser,
  }) => {
    const organizer = await enter(browser, 'organizer');
    await organizer.goto('/tournaments/new');
    const draft = organizer.getByRole('form', { name: 'New tournament' });
    await hydrated(organizer, 'form[aria-label="New tournament"] button[type="submit"]');
    await expect(draft.getByLabel('Sport', { exact: true })).toHaveValue('pickleball');
    await fill(draft, 'Title', TITLE);
    await draft.getByRole('button', { name: 'Create draft' }).click();

    await organizer.waitForURL(/\/tournaments\/[0-9a-f-]{36}\/manage$/u, { timeout: 60_000 });
    const stored = await tournamentByTitle(TITLE);
    expect(stored?.status).toBe('draft');
    tournamentId = stored?.id ?? '';

    const add = organizer.getByRole('form', { name: 'Add a division' }).filter({ visible: true });
    await hydrated(organizer, 'form[aria-label="Add a division"] button[type="submit"]');
    await fill(add, 'Division name', DIVISION);
    await add.getByLabel('Entry', { exact: true }).selectOption('doubles');
    await add.getByLabel('Format', { exact: true }).selectOption('single_elimination');
    await fill(add, 'Places', '8');
    await add.getByRole('button', { name: 'Add division' }).click();
    await expect(
      organizer
        .getByTestId('manage-division')
        .filter({ visible: true })
        .getByRole('heading', { name: DIVISION }),
    ).toBeVisible({ timeout: 30_000 });

    const lifecycle = organizer
      .getByRole('form', { name: 'Tournament status' })
      .filter({ visible: true });
    await lifecycle.getByRole('button', { name: 'Publish' }).click();
    await statusIs('published');
    await expect(lifecycle.getByRole('button', { name: 'Open registration' })).toBeVisible({
      timeout: 30_000,
    });
    await lifecycle.getByRole('button', { name: 'Open registration' }).click();
    await statusIs('registration_open');
    await expectAccessible(organizer);
    await leave('organizer', organizer);
  });

  test('a signed-out visitor reads the page and is asked to sign in to register', async ({
    browser,
  }) => {
    const visitor = await newPerson(browser);
    try {
      await visitor.goto(`/tournaments/${tournamentId}`);
      const main = visitor.getByRole('main');
      await expect(main.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
      await expect(main.getByTestId('tournament-rules')).toContainText('Best of 3');
      await expect(main.getByTestId('division-fee')).toHaveText('Free entry');
      await expect(main.getByRole('link', { name: 'Sign in to register' })).toBeVisible();
      await expect(main.getByTestId('tournament-register')).toHaveCount(0);
    } finally {
      await visitor.context().close();
    }
  });

  test('two players register free: Ana names Bea, and Bea accepts', async ({ browser }) => {
    const ana = await enter(browser, 'ana');
    await ana.goto(`/tournaments/${tournamentId}`);
    const register = ana
      .getByRole('form', { name: `Register for ${DIVISION}` })
      .filter({ visible: true });
    await hydrated(ana, '[data-testid="tournament-register"] button[type="submit"]');
    const origin = new URL(ana.url()).origin;
    await fill(register, 'Or paste your partner’s profile link', `${origin}/u/${beaId}`);
    await register.getByRole('button', { name: 'Register and invite partner' }).click();

    const anaEntry = ana.getByTestId('tournament-my-entry').filter({ visible: true });
    await expect(anaEntry).toHaveAttribute('data-admission', 'pending_partner', {
      timeout: 30_000,
    });
    await expect
      .poll(async () => (await tournamentEntriesOf(tournamentId)).map((entry) => entry.admission))
      .toEqual(['pending_partner']);
    await leave('ana', ana);

    const bea = await enter(browser, 'bea');
    await bea.goto(`/tournaments/${tournamentId}`);
    await hydrated(bea, '[data-testid="tournament-my-entry"] button[type="submit"]');
    const beaEntry = bea.getByTestId('tournament-my-entry').filter({ visible: true });
    await beaEntry.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(beaEntry).toHaveAttribute('data-admission', 'confirmed', { timeout: 30_000 });
    await expect
      .poll(async () => (await tournamentEntriesOf(tournamentId)).map((entry) => entry.admission))
      .toEqual(['confirmed']);
    await expectAccessible(bea);
    await leave('bea', bea);
  });

  test('the organizer closes registration, locks the draw, and the bracket is drawn', async ({
    browser,
  }) => {
    // A second confirmed team, through the API: a draw needs two per division.
    cy = await registerByApi('Cy');
    const dee = await registerByApi('Dee');
    const view = (await (
      await fetch(`${API}/tournaments/${tournamentId}`, { signal: AbortSignal.timeout(30_000) })
    ).json()) as { divisions: { id: string }[] };
    const divisionId = view.divisions[0]?.id ?? '';
    const entry = (await apiPost(
      `/tournaments/${tournamentId}/divisions/${divisionId}/entries`,
      cy.token,
      { partnerUserId: dee.userId },
    )) as { id: string };
    await apiPost(`/tournaments/${tournamentId}/entries/${entry.id}/partner/accept`, dee.token);
    await expect
      .poll(async () => (await tournamentEntriesOf(tournamentId)).map((row) => row.admission))
      .toEqual(['confirmed', 'confirmed']);

    const organizer = await enter(browser, 'organizer');
    await organizer.goto(`/tournaments/${tournamentId}/manage`);
    const lifecycle = organizer
      .getByRole('form', { name: 'Tournament status' })
      .filter({ visible: true });
    await hydrated(organizer, 'form[aria-label="Tournament status"] button[type="submit"]');
    await lifecycle.getByRole('button', { name: 'Close registration' }).click();
    await statusIs('registration_closed');
    await expect(lifecycle.getByRole('button', { name: 'Lock the draw' })).toBeVisible({
      timeout: 30_000,
    });
    await lifecycle.getByRole('button', { name: 'Lock the draw' }).click();
    await statusIs('draw_locked');
    // Two entries: one match, and each entry carries its draw seed.
    await expect.poll(async () => tournamentMatchCount(tournamentId)).toBe(1);
    const entries = await tournamentEntriesOf(tournamentId);
    expect(entries.map((row) => row.seed ?? 0).toSorted((a, b) => a - b)).toEqual([1, 2]);
    await leave('organizer', organizer);

    const ana = await enter(browser, 'ana');
    await ana.goto(`/tournaments/${tournamentId}`);
    const bracket = ana
      .getByRole('region', { name: `${DIVISION} bracket` })
      .filter({ visible: true });
    await expect(bracket).toBeVisible();
    const final = bracket.getByTestId('bracket-round');
    await expect(final.getByRole('heading', { name: 'Final' })).toBeVisible();
    const match = final.getByTestId('tournament-match');
    for (const row of entries) await expect(match).toContainText(row.displayName);
    await expect(ana.getByTestId('tournament-status')).toHaveAttribute(
      'data-status',
      'draw_locked',
    );
    await expectAccessible(ana);
    await leave('ana', ana);
  });

  test('TASK-244e: the organizer schedules the final, Ana enters the score and Cy confirms it', async ({
    browser,
  }) => {
    const opponent = cy;
    test.skip(opponent === undefined, 'the draw test registers Cy');
    if (opponent === undefined) return;
    const entries = await tournamentEntriesOf(tournamentId);
    const anaTeam = entries[0]?.displayName ?? '';
    const cyTeam = entries[1]?.displayName ?? '';
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const storedMatch = async (): Promise<
      Awaited<ReturnType<typeof tournamentMatchesOf>>[number] | undefined
    > => (await tournamentMatchesOf(tournamentId))[0];

    // The organizer: a court and a time, then call and start.
    const organizer = await enter(browser, 'organizer');
    await organizer.goto(`/tournaments/${tournamentId}/manage`);
    const panel = organizer
      .getByTestId('manage-matches')
      .filter({ visible: true })
      .getByTestId('tournament-match-panel');
    await expect(panel).toHaveCount(1);
    await hydrated(organizer, '[data-testid="match-schedule-form"] button[type="submit"]');
    const schedule = panel.getByTestId('match-schedule-form');
    await fill(schedule, 'Court', 'Court 1');
    await fill(schedule, 'Date', tomorrow);
    await fill(schedule, 'Time', '10:00');
    await schedule.getByRole('button', { name: 'Save court and time' }).click();
    await expect
      .poll(async () => (await storedMatch())?.status, { timeout: 30_000 })
      .toBe('scheduled');
    const scheduled = await storedMatch();
    expect(scheduled?.courtLabel).toBe('Court 1');
    expect(scheduled?.scheduledAt).not.toBeNull();
    await expect(panel.getByTestId('match-when')).toContainText('Court 1', { timeout: 30_000 });

    await panel.getByRole('button', { name: 'Call to court', exact: true }).click();
    await expect
      .poll(async () => (await storedMatch())?.status, { timeout: 30_000 })
      .toBe('called');
    const start = panel.getByRole('button', { name: 'Start', exact: true });
    await expect(start).toBeVisible({ timeout: 30_000 });
    await start.click();
    await expect
      .poll(async () => (await storedMatch())?.status, { timeout: 30_000 })
      .toBe('in_progress');
    await statusIs('live');
    await expectAccessible(organizer);
    await leave('organizer', organizer);

    // Ana: an impossible score is refused in plain words and the boxes keep it.
    let ana = await enter(browser, 'ana');
    await ana.goto(`/tournaments/${tournamentId}`);
    const mine = ana.getByTestId('tournament-my-matches').filter({ visible: true });
    await expect(mine.getByTestId('tournament-match-panel')).toHaveCount(1);
    await hydrated(ana, '[data-testid="match-score-form-report"] button[type="submit"]');
    const score = mine.getByTestId('match-score-form-report');
    await fill(score, `Game 1: ${anaTeam}`, '11');
    await fill(score, `Game 1: ${cyTeam}`, '10');
    await fill(score, `Game 2: ${anaTeam}`, '11');
    await fill(score, `Game 2: ${cyTeam}`, '5');
    await score.getByRole('button', { name: 'Save score' }).click();
    const refusal = score.getByTestId('tournament-refusal');
    await expect(refusal).toHaveAttribute('data-reason', 'invalid_score', { timeout: 30_000 });
    await expect(refusal).toHaveText('Game 1 wasn’t won by enough points.');
    await expect(score.getByLabel(`Game 2: ${cyTeam}`, { exact: true })).toHaveValue('5');
    expect((await storedMatch())?.results).toEqual([]);

    await fill(score, `Game 1: ${cyTeam}`, '7');
    await score.getByRole('button', { name: 'Save score' }).click();
    await expect
      .poll(async () => (await storedMatch())?.status, { timeout: 30_000 })
      .toBe('awaiting_confirmation');
    await expect(mine.getByTestId('match-score')).toContainText('11–7, 11–5', { timeout: 30_000 });
    await expectAccessible(ana);
    await leave('ana', ana);

    // Cy, on the other side, confirms: the result is final.
    const cyPage = await newPerson(browser);
    try {
      await signInThroughForm(cyPage, opponent.email, opponent.password);
      await cyPage.goto(`/tournaments/${tournamentId}`);
      const theirs = cyPage.getByTestId('tournament-my-matches').filter({ visible: true });
      await hydrated(cyPage, 'form[aria-label="Confirm the score"] button[type="submit"]');
      await expect(theirs).toContainText('Is it right?');
      await theirs.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect
        .poll(async () => (await storedMatch())?.status, { timeout: 30_000 })
        .toBe('final');
      const stored = await storedMatch();
      // Ana's side won both games, whichever side of the draw she was on.
      expect(stored?.games).toEqual(
        stored?.winnerSide === 'a'
          ? [
              { a: 11, b: 7 },
              { a: 11, b: 5 },
            ]
          : [
              { a: 7, b: 11 },
              { a: 5, b: 11 },
            ],
      );
      expect(stored?.results).toEqual(['reported', 'confirmed']);
      await expect(theirs.getByTestId('match-status')).toHaveText('Final', { timeout: 30_000 });
      await expectAccessible(cyPage);
    } finally {
      await cyPage.context().close();
    }

    // The bracket names the winner, with the court and the score.
    ana = await enter(browser, 'ana');
    await ana.goto(`/tournaments/${tournamentId}`);
    const match = ana
      .getByRole('region', { name: `${DIVISION} bracket` })
      .filter({ visible: true })
      .getByTestId('tournament-match');
    await expect(match).toHaveAttribute('data-status', 'final');
    await expect(match.locator('[data-slot-kind="entry"]', { hasText: '(won)' })).toContainText(
      anaTeam,
    );
    await expect(match.getByTestId('match-extras')).toContainText('Court 1');
    await expect(match.getByTestId('match-extras')).toContainText('Score');
    await leave('ana', ana);
  });

  test('TASK-246a: the organizer saves a shared floor and sees it after a reload', async ({
    browser,
  }) => {
    test.skip(tournamentId === '', 'the draft test makes the tournament');
    const stored = async (): Promise<unknown> => {
      const response = await fetch(`${API}/tournaments/${tournamentId}/court-groups`, {
        headers: { Authorization: `Bearer ${organizerToken}` },
        signal: AbortSignal.timeout(60_000),
      });
      expect(response.ok, `court-groups ${response.status}`).toBe(true);
      return ((await response.json()) as { courtGroups: unknown }).courtGroups;
    };

    const organizer = await enter(browser, 'organizer');
    await organizer.goto(`/tournaments/${tournamentId}/manage`);
    const panel = organizer.getByTestId('manage-court-groups').filter({ visible: true });
    await expect(panel.getByText('No shared floors yet', { exact: false })).toBeVisible();
    await hydrated(organizer, '[data-testid="court-groups-form"] button[type="submit"]');
    const form = panel.getByRole('form', { name: 'Shared floors' });
    // One court is not a floor: the box is named and keeps its text.
    await fill(form, 'Floor 1', 'Court 1');
    await form.getByRole('button', { name: 'Save shared floors' }).click();
    await expect(
      form.getByText('List at least two different courts', { exact: false }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(form.getByLabel('Floor 1', { exact: true })).toHaveValue('Court 1');
    expect(await stored()).toEqual([]);

    await fill(form, 'Floor 1', 'Court 1, Court 2');
    await form.getByRole('button', { name: 'Save shared floors' }).click();
    await expect.poll(async () => stored(), { timeout: 30_000 }).toEqual([['Court 1', 'Court 2']]);

    await organizer.reload();
    const after = organizer.getByTestId('manage-court-groups').filter({ visible: true });
    await expect(after.getByTestId('court-groups-saved')).toHaveText('Court 1, Court 2');
    await expect(
      after.getByRole('form', { name: 'Shared floors' }).getByLabel('Floor 1', { exact: true }),
    ).toHaveValue('Court 1, Court 2');
    await expectAccessible(organizer);
    await leave('organizer', organizer);
  });

  test('TASK-244i: an open tournament is listed for a visitor, and a partner invited by email claims the place', async ({
    browser,
  }) => {
    // A second tournament, through the API: registration open, one doubles division.
    const openTitle = `${PREFIX} Email ${RUN}`;
    const created = (await apiPost('/tournaments', organizerToken, {
      sport: 'pickleball',
      title: openTitle,
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 3 * 86_400_000 + 8 * 3_600_000).toISOString(),
    })) as { id: string };
    const withDivision = (await apiPost(`/tournaments/${created.id}/divisions`, organizerToken, {
      name: DIVISION,
      entryKind: 'doubles',
      format: 'single_elimination',
      capacity: 8,
    })) as { divisions: { id: string }[] };
    expect(withDivision.divisions).toHaveLength(1);
    await apiPost(`/tournaments/${created.id}/publish`, organizerToken);
    await apiPost(`/tournaments/${created.id}/registration/open`, organizerToken);

    // A signed-out visitor finds it under Open tournaments, filtered to pickleball.
    const visitor = await newPerson(browser);
    try {
      await visitor.goto('/tournaments?sport=pickleball');
      const open = visitor.getByTestId('open-tournaments');
      await expect(open.getByRole('heading', { name: 'Open tournaments' })).toBeVisible();
      await expect(open.getByLabel('Sport', { exact: true })).toHaveValue('pickleball');
      let found = false;
      for (let page = 0; page < 10 && !found; page += 1) {
        found = (await open.getByRole('link', { name: openTitle, exact: true }).count()) > 0;
        if (found) break;
        const more = open.getByTestId('open-tournaments-more');
        if ((await more.count()) === 0) break;
        await more.click();
        await visitor.waitForURL(/cursor=/u);
      }
      expect(found, 'the new tournament is listed under Open tournaments').toBe(true);
      await expectAccessible(visitor);
    } finally {
      await visitor.context().close();
    }

    // Fay names her partner by email; the entry waits on a member with no account.
    const gus = await registerByApi('Gus');
    const fay = await newPerson(browser);
    try {
      await signUp(fay, 'Fay');
      await fay.goto(`/tournaments/${created.id}`);
      await hydrated(fay, '[data-testid="tournament-register"] button[type="submit"]');
      const register = fay
        .getByRole('form', { name: `Register for ${DIVISION}` })
        .filter({ visible: true });
      await fill(register, 'Or invite your partner by email', gus.email);
      await register.getByRole('button', { name: 'Register and invite partner' }).click();
      const fayEntry = fay.getByTestId('tournament-my-entry').filter({ visible: true });
      await expect(fayEntry).toHaveAttribute('data-admission', 'pending_partner', {
        timeout: 30_000,
      });
      await expect(fayEntry).toContainText('Partner invited by email');
      await expect
        .poll(async () =>
          (await tournamentMembersOf(created.id)).map((member) => [
            member.role,
            member.status,
            member.userId === null,
          ]),
        )
        .toEqual([
          ['captain', 'accepted', false],
          ['partner', 'invited', true],
        ]);
    } finally {
      await fay.context().close();
    }

    const token = await plantTournamentInvite(created.id);
    const link = `/tournaments/${created.id}/join?t=${encodeURIComponent(token)}`;

    // Signed out, the link names the tournament and asks for a sign-in.
    const stranger = await newPerson(browser);
    try {
      await stranger.goto(link);
      const page = stranger.getByTestId('tournament-join-page');
      await expect(page).toContainText(openTitle);
      await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
      await expect(stranger.getByTestId('tournament-join')).toHaveCount(0);
    } finally {
      await stranger.context().close();
    }

    // Gus, signed in, accepts: bound to the row, and the entry is confirmed.
    const gusPage = await newPerson(browser);
    try {
      await signInThroughForm(gusPage, gus.email, gus.password);
      await gusPage.goto(link);
      await hydrated(gusPage, '[data-testid="tournament-join"] button[type="submit"]');
      await gusPage
        .getByTestId('tournament-join')
        .filter({ visible: true })
        .getByRole('button', { name: 'Accept invitation' })
        .click();
      await gusPage.waitForURL(new RegExp(`/tournaments/${created.id}$`, 'u'), {
        timeout: 60_000,
      });
      await expect
        .poll(async () => (await tournamentEntriesOf(created.id)).map((row) => row.admission))
        .toEqual(['confirmed']);
      await expect
        .poll(async () =>
          (await tournamentMembersOf(created.id)).map((member) => [member.status, member.userId]),
        )
        .toEqual([
          ['accepted', expect.any(String)],
          ['accepted', gus.userId],
        ]);

      // The link is spent: a second claim is refused with a sentence.
      await gusPage.goto(link);
      await hydrated(gusPage, '[data-testid="tournament-join"] button[type="submit"]');
      await gusPage
        .getByTestId('tournament-join')
        .filter({ visible: true })
        .getByRole('button', { name: 'Accept invitation' })
        .click();
      await expect(gusPage.getByTestId('tournament-refusal').filter({ visible: true })).toBeVisible(
        { timeout: 30_000 },
      );
      await expectAccessible(gusPage);
    } finally {
      await gusPage.context().close();
    }
  });
});
