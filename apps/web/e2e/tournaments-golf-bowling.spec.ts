/**
 * TASK-247a · golf and bowling in the organizer console (`TRN-10`; PRD §12
 * q1388, q1389, q1393, q1394, q1403).
 *
 * Two tournaments made through the API under the seeded R4 rulesets
 * (`golf_whs_2024`, `bowling_usbc_2026`, migration 1789015000000), each drawn
 * (`draw_locked`), and driven in the browser on `/tournaments/:id/manage`,
 * asserting what the server stored after every press:
 *
 * 1. **Golf**: the organizer saves the course card — a box of stroke indexes
 *    naming one twice is refused and keeps its text — then the corrected card
 *    is stored (read back from the public leaderboard) and shown after a
 *    reload; a round's start list off two tees is made and every card carries
 *    its tee time and starting hole (read back from `GET …/scorecards`).
 * 2. **Bowling**: five bowlers' qualifying cards are recorded through the API
 *    (the stepladder needs a complete leaderboard of `stepladderFinalists`), the
 *    organizer seeds the stepladder and saves its first game; the stored
 *    stepladder holds the game with its winner.
 *
 * Grants its own flags (`tournaments`, `tournaments_golf`, `tournaments_bowling`
 * among them, `allowTournaments`) and plan cells and puts them back as found.
 * The run's tournaments stay behind under its prefix: `tournament_audit` is
 * append-only by trigger (the TASK-106f rule for append-only children).
 */

/* oxlint-disable no-await-in-loop -- tournaments driven in sequence. */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

import { API_REQUIRED, API_URL, apiIsUp, freshAccount, hydrated } from './support/api';
import {
  allowTournaments,
  cleanUpAccounts,
  DATABASE_REQUIRED,
  databaseIsLocal,
  markEmailVerified,
  restoreTournaments,
  seedProfileRow,
  userIdByDisplayName,
  type TournamentsRestore,
} from './support/fixtures';

const PREFIX = 'p247atrn';
const RUN = Date.now().toString(36);
const API = `${API_URL}/api/v1`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const PARS = '4, 4, 3, 5, 4, 4, 3, 5, 4, 4, 4, 3, 5, 4, 4, 3, 5, 4';
const INDEXES = '1, 3, 5, 7, 9, 11, 13, 15, 17, 2, 4, 6, 8, 10, 12, 14, 16, 18';

let restore: TournamentsRestore | undefined;
let organizerId = '';
let organizerToken = '';
let organizer: Page;

interface ApiAccount {
  readonly userId: string;
  readonly token: string;
  readonly email: string;
  readonly password: string;
}

async function registerByApi(name: string): Promise<ApiAccount> {
  const account = freshAccount();
  const displayName = `${PREFIX} ${name} ${account.displayName}`;
  const response = await fetch(`${API}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password, displayName }),
    signal: AbortSignal.timeout(60_000),
  });
  expect(response.ok, `register ${response.status}`).toBe(true);
  const session = (await response.json()) as { tokens: { accessToken: string } };
  const userId = await userIdByDisplayName(displayName);
  await markEmailVerified(userId);
  await seedProfileRow(userId);
  return { userId, token: session.tokens.accessToken, ...account };
}

async function api(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  token: string | null,
  body?: unknown,
): Promise<unknown> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
      ...(method === 'POST' ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  expect(response.ok, `${method} ${path} ${response.status}`).toBe(true);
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

async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

/**
 * A drawn tournament of one singles `aggregate` division under the seeded
 * ruleset `key`, with one confirmed entry per player.
 */
async function drawnTournament(
  sport: 'golf' | 'bowling',
  key: string,
  players: readonly ApiAccount[],
): Promise<{ tournamentId: string; divisionId: string }> {
  const rulesets = (await api('GET', `/tournament-rulesets?sport=${sport}`, null)) as {
    id: string;
    key: string;
    version: number;
  }[];
  const ruleset = rulesets.find((row) => row.key === key && row.version === 1);
  expect(ruleset, `the seeded ${key} ruleset is published`).toBeDefined();
  const created = (await api('POST', '/tournaments', organizerToken, {
    sport,
    rulesetId: ruleset?.id,
    title: `${PREFIX} ${sport} ${RUN}`,
    region: 'US',
    currency: 'USD',
    timezone: 'UTC',
    startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    endsAt: new Date(Date.now() + 3 * 86_400_000 + 8 * 3_600_000).toISOString(),
  })) as { id: string };
  const withDivision = (await api('POST', `/tournaments/${created.id}/divisions`, organizerToken, {
    name: 'Open',
    entryKind: 'singles',
    format: 'aggregate',
    capacity: 16,
  })) as { divisions: { id: string }[] };
  const divisionId = withDivision.divisions[0]?.id ?? '';
  await api('POST', `/tournaments/${created.id}/publish`, organizerToken);
  await api('POST', `/tournaments/${created.id}/registration/open`, organizerToken);
  for (const player of players) {
    await api(
      'POST',
      `/tournaments/${created.id}/divisions/${divisionId}/entries`,
      player.token,
      {},
    );
  }
  await api('POST', `/tournaments/${created.id}/registration/close`, organizerToken);
  await api('POST', `/tournaments/${created.id}/draw`, organizerToken);
  return { tournamentId: created.id, divisionId };
}

interface CardsView {
  readonly cards: {
    readonly entryId: string;
    readonly startsAt: string | null;
    readonly startHole: number | null;
  }[];
}

test.describe('TRN-10 — golf and bowling in the organizer console (TASK-247a)', () => {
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
    organizer = await newPerson(browser);
    await signInThroughForm(organizer, owner.email, owner.password);
  });

  test.afterAll(async () => {
    if (restore !== undefined) await restoreTournaments(restore, organizerId);
    await organizer?.context().close();
    await cleanUpAccounts(PREFIX);
  });

  test('golf: the organizer saves the course card and a start list off two tees', async () => {
    const players = [await registerByApi('Ana'), await registerByApi('Ben')];
    const { tournamentId, divisionId } = await drawnTournament('golf', 'golf_whs_2024', players);
    const division = `/tournaments/${tournamentId}/divisions/${divisionId}`;
    const storedCourse = async (): Promise<unknown> =>
      ((await api('GET', `${division}/leaderboard`, null)) as { golf: { course: unknown } }).golf
        .course;

    await organizer.goto(`/tournaments/${tournamentId}/manage`);
    const panel = organizer.getByTestId('manage-course').filter({ visible: true });
    await expect(panel.getByTestId('course-saved')).toContainText('No course yet');
    await hydrated(organizer, '[data-testid="golf-course-form"] button[type="submit"]');
    const form = panel.getByRole('form', { name: 'Course card for Open' });
    await fill(form, 'Course', 'Fixture Links');
    await fill(form, 'Tee', 'Blue');
    await fill(form, 'Course Rating', '71.4');
    await fill(form, 'Slope Rating', '128');
    await fill(form, 'Par of each hole', PARS);
    // Stroke index 18 named twice: refused on its box, which keeps its text.
    const twice = INDEXES.replace('17', '18');
    await fill(form, 'Stroke index of each hole', twice);
    await form.getByRole('button', { name: 'Save course' }).click();
    await expect(
      form.getByText('Check this box: it doesn’t fit the course card.').first(),
    ).toBeVisible({ timeout: 30_000 });
    await expect(form.getByLabel('Stroke index of each hole', { exact: true })).toHaveValue(twice);
    expect(await storedCourse()).toBeNull();

    await fill(form, 'Stroke index of each hole', INDEXES);
    await form.getByRole('button', { name: 'Save course' }).click();
    await expect
      .poll(async () => storedCourse(), { timeout: 30_000 })
      .toMatchObject({ name: 'Fixture Links', tee: 'Blue', courseRating: 71.4, par: 72 });

    await organizer.reload();
    await expect(
      organizer.getByTestId('manage-course').filter({ visible: true }).getByTestId('course-saved'),
    ).toHaveText('Fixture Links, Blue tee · par 72 · Course Rating 71.4 · Slope 128');

    const starts = organizer.getByTestId('manage-start-list').filter({ visible: true });
    await hydrated(organizer, '[data-testid="start-list-form"] button[type="submit"]');
    const list = starts.getByRole('form', { name: 'Start list for Open' });
    await list.getByLabel('Start', { exact: true }).selectOption('tee_times');
    await list.getByLabel('Tees', { exact: true }).selectOption('1,10');
    await fill(list, 'First start date', '2026-12-20');
    await fill(list, 'First start time', '08:00');
    await list.getByRole('button', { name: 'Make start list' }).click();
    // Two players, a group of four: one group off hole 1 at 08:00 UTC.
    await expect
      .poll(
        async () =>
          ((await api('GET', `${division}/scorecards`, organizerToken)) as CardsView).cards.map(
            (card) => [card.startsAt, card.startHole],
          ),
        { timeout: 30_000 },
      )
      .toEqual([
        ['2026-12-20T08:00:00.000Z', 1],
        ['2026-12-20T08:00:00.000Z', 1],
      ]);
    await expectAccessible(organizer);
  });

  test('bowling: the organizer seeds the stepladder and saves its first game', async () => {
    const players: ApiAccount[] = [];
    for (const name of ['Cy', 'Dee', 'Eve', 'Fay', 'Gus']) players.push(await registerByApi(name));
    const { tournamentId, divisionId } = await drawnTournament(
      'bowling',
      'bowling_usbc_2026',
      players,
    );
    const division = `/tournaments/${tournamentId}/divisions/${divisionId}`;
    // Five complete qualifying series, all different (no tie across the cut), no averages.
    const cards = ((await api('GET', `${division}/scorecards`, organizerToken)) as CardsView).cards;
    expect(cards).toHaveLength(5);
    for (const [index, card] of cards.entries()) {
      const game = 150 + 10 * index;
      await api('PUT', `${division}/scorecards/${card.entryId}/rounds/1`, organizerToken, {
        sport: 'bowling',
        scores: [game, game, game],
        players: [{ average: null, averageGames: 0 }],
        version: 0,
      });
    }
    const stepladder = async (): Promise<{
      games: { aPins: number; bPins: number; winner: string }[];
    } | null> =>
      (
        (await api('GET', `${division}/leaderboard`, null)) as {
          bowling: {
            stepladder: { games: { aPins: number; bPins: number; winner: string }[] } | null;
          };
        }
      ).bowling.stepladder;

    await organizer.goto(`/tournaments/${tournamentId}/manage`);
    const panel = organizer.getByTestId('manage-stepladder').filter({ visible: true });
    await hydrated(organizer, '[data-testid="stepladder-seed-form"] button[type="submit"]');
    await panel
      .getByRole('form', { name: 'Seed the stepladder of Open' })
      .getByRole('button', { name: 'Seed the stepladder' })
      .click();
    await expect.poll(async () => stepladder(), { timeout: 30_000 }).not.toBeNull();

    const game = organizer
      .getByTestId('manage-stepladder')
      .filter({ visible: true })
      .getByRole('form', { name: 'Stepladder game 1' });
    await expect(game).toBeVisible({ timeout: 30_000 });
    await hydrated(organizer, '[data-testid="stepladder-game-form"] button[type="submit"]');
    const boxes = game.getByRole('textbox');
    await expect(boxes).toHaveCount(2);
    await expect(async () => {
      await boxes.nth(0).fill('210');
      await expect(boxes.nth(0)).toHaveValue('210');
    }).toPass({ timeout: 30_000 });
    await expect(async () => {
      await boxes.nth(1).fill('190');
      await expect(boxes.nth(1)).toHaveValue('190');
    }).toPass({ timeout: 30_000 });
    await game.getByRole('button', { name: 'Save game' }).click();
    await expect
      .poll(async () => (await stepladder())?.games, { timeout: 30_000 })
      .toEqual([expect.objectContaining({ aPins: 210, bPins: 190, winner: 'a' })]);
    await expect(organizer.getByTestId('stepladder-games').filter({ visible: true })).toContainText(
      'Game 1',
    );
    await expectAccessible(organizer);
  });
});
