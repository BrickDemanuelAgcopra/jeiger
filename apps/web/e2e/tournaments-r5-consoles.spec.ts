/**
 * TASK-248b item 5 · the organizer's R5 screens in a browser (`TRN-3`, `TRN-6`,
 * `TRN-7`, `TRN-12`; TASK-248a, PRD §12 q1400–q1402, q1420, q1423).
 *
 * One organizer, signed in once, drives three screens TASK-248a built and no
 * browser had run, asserting what the server stored after every press:
 *
 * 1. **A circuit** (`/tournaments/circuits` → `/tournaments/circuits/:id/manage`):
 *    created with a points schedule, then saved with a new schedule and a
 *    **venue league named by one of its events** (the event's address typed in
 *    the box; the action reads the league as the organizer); a division of one of
 *    the organizer's tournaments is **linked** as a stop and **unlinked** again.
 *    The league is planted (`plantVenueLeague`): starting one books and charges
 *    a venue's weeks, the restaurant suites' subject.
 * 2. **Offline-score conflicts** on `/tournaments/:id/manage`: a drawn singles
 *    round robin, Ana reports both her matches through the API and then replays
 *    two scores queued offline that say the opposite (`stale_version`). The
 *    organizer **applies one with a reason** — a ruling, so the match is final on
 *    the queued score — and **dismisses the other**, whose match keeps Ana's
 *    report.
 * 3. **A rotating round** on `/tournaments/:id`: under a ruleset an administrator
 *    published naming `rotating_partners` (planted with a run-unique key, the API
 *    integration suite's way, retired after the run), four players and a drawn
 *    rotating-partner division; the organizer generates round 1 — one game of
 *    four — and the next round waits on it.
 * 4. **A stop's league week** (TASK-248c, q1426, q1429) on the circuit console: a
 *    circuit in the planted league with one linked stop (both made through the
 *    API — the console's own forms are case 1's subject). Week 1 of the league is
 *    planted **booked and accepted on two courts** (`plantLeagueWeekBooking`, the
 *    rows the restaurant module's `bookedWeek` reads, as the API integration
 *    suite's TASK-248b case plants them); week 2 is left unbooked. The organizer
 *    names week 2 and is told the venue has not booked it (the box keeps the 2),
 *    names week 1 and sees its courts and window, then clears it with "No league
 *    week" — the stored `league_week` asserted after every press.
 *
 * Grants its own flags (`tournaments*` through `allowTournaments`, plus
 * `tournaments_circuits`, `tournaments_offline_scoring` and `tournaments_rotating`,
 * which ship off) and plan cells, and puts every one back as found. The run's
 * tournaments stay behind under its prefix: `tournament_audit` is append-only by
 * trigger (the TASK-106f rule for append-only children); its circuits, league and
 * ruleset (retired) are removed or retired.
 */

/* oxlint-disable no-await-in-loop -- tournaments driven in sequence. */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

import { API_REQUIRED, API_URL, apiIsUp, freshAccount, hydrated } from './support/api';
import {
  allowTournaments,
  cleanUpAccounts,
  cleanUpTournamentCircuits,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  markEmailVerified,
  circuitStopLeagueWeek,
  plantLeagueWeekBooking,
  plantVenueLeague,
  publishRotatingRuleset,
  removeLeagueWeekBooking,
  removeVenueLeague,
  restoreFlagState,
  restoreTournaments,
  retireRulesets,
  seedProfileRow,
  tournamentCircuitRow,
  tournamentMatchesOf,
  userIdByDisplayName,
  type PlantedLeagueWeekBooking,
  type PlantedVenueLeague,
  type TournamentsRestore,
} from './support/fixtures';

const PREFIX = 'p248btrn';
const RUN = Date.now().toString(36);
const API = `${API_URL}/api/v1`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
/** The flags TASK-248a's screens sit behind, beyond what `allowTournaments` turns on. */
const R5_FLAGS = ['tournaments_circuits', 'tournaments_offline_scoring', 'tournaments_rotating'];
/** A run-unique ruleset key (`^[a-z0-9_]{2,64}$`). */
const RULESET_PREFIX = 'p248b_rotating_';
const CIRCUIT = `${PREFIX} Summer circuit ${RUN}`;

let restore: TournamentsRestore | undefined;
let flagsBefore: Record<string, string> = {};
let organizerId = '';
let organizerToken = '';
let organizer: Page;
let league: PlantedVenueLeague | undefined;
let leagueWeek: PlantedLeagueWeekBooking | undefined;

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
  expect(response.ok, `${method} ${path} ${response.status} ${await response.clone().text()}`).toBe(
    true,
  );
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

/**
 * Open a page, retrying while an earlier test's Server Action redirect is still
 * landing: WebKit lets that late navigation interrupt the next `goto` (run 45977064984).
 */
async function open(page: Page, path: string): Promise<void> {
  await expect(async () => {
    await page.goto(path);
    expect(new URL(page.url()).pathname).toBe(path);
  }).toPass({ timeout: 60_000 });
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

const inDays = (days: number, hours = 0): string =>
  new Date(Date.now() + days * 86_400_000 + hours * 3_600_000).toISOString();

/**
 * A pickleball tournament of one singles division with an entry per player,
 * published and — unless `draw` is false — drawn (`draw_locked`).
 */
async function pickleballTournament(options: {
  readonly name: string;
  readonly division: Record<string, unknown>;
  readonly players: readonly ApiAccount[];
  readonly rulesetId?: string;
  readonly draw?: boolean;
}): Promise<{ tournamentId: string; divisionId: string; title: string }> {
  const title = `${PREFIX} ${options.name} ${RUN}`;
  const created = (await api('POST', '/tournaments', organizerToken, {
    sport: 'pickleball',
    ...(options.rulesetId === undefined ? {} : { rulesetId: options.rulesetId }),
    title,
    region: 'US',
    currency: 'USD',
    timezone: 'UTC',
    startsAt: inDays(5),
    endsAt: inDays(5, 8),
  })) as { id: string };
  const withDivision = (await api(
    'POST',
    `/tournaments/${created.id}/divisions`,
    organizerToken,
    options.division,
  )) as { divisions: { id: string }[] };
  const divisionId = withDivision.divisions[0]?.id ?? '';
  await api('POST', `/tournaments/${created.id}/publish`, organizerToken);
  if (options.draw !== false) {
    await api('POST', `/tournaments/${created.id}/registration/open`, organizerToken);
    for (const player of options.players) {
      await api(
        'POST',
        `/tournaments/${created.id}/divisions/${divisionId}/entries`,
        player.token,
        {},
      );
    }
    await api('POST', `/tournaments/${created.id}/registration/close`, organizerToken);
    await api('POST', `/tournaments/${created.id}/draw`, organizerToken);
  }
  return { tournamentId: created.id, divisionId, title };
}

interface MatchView {
  readonly id: string;
  readonly status: string;
  readonly entryA: { readonly id: string } | null;
  readonly entryB: { readonly id: string } | null;
  readonly viewer: { readonly side: 'a' | 'b' | null };
}

interface QueuedScore {
  readonly id: string;
  readonly matchId: string;
  readonly status: string;
}

/** The side that is not `side`. */
function other(side: 'a' | 'b' | null): 'a' | 'b' {
  return side === 'a' ? 'b' : 'a';
}

/** Two games to 11, won by `winner`. */
function twoNil(winner: 'a' | 'b'): { outcome: 'played'; games: unknown[]; winner: null } {
  const game = winner === 'a' ? { a: 11, b: 5 } : { a: 5, b: 11 };
  return { outcome: 'played', games: [game, game], winner: null };
}

test.describe('TRN-3 / TRN-6 / TRN-7 — the organizer’s R5 screens (TASK-248b)', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    await cleanUpTournamentCircuits(PREFIX);
    await cleanUpAccounts(PREFIX);
    // The organizer is promoted before signing in: the audience is a token claim.
    const owner = await registerByApi('organizer');
    organizerId = owner.userId;
    organizerToken = owner.token;
    restore = await allowTournaments(organizerId);
    const before: Record<string, string> = {};
    for (const key of R5_FLAGS) {
      before[key] = await flagStateOf(key);
      await enableFlag(key);
    }
    flagsBefore = before;
    organizer = await newPerson(browser);
    await signInThroughForm(organizer, owner.email, owner.password);
  });

  test.afterAll(async () => {
    if (leagueWeek !== undefined) await removeLeagueWeekBooking(leagueWeek);
    if (league !== undefined) await removeVenueLeague(league);
    await cleanUpTournamentCircuits(PREFIX);
    await retireRulesets(RULESET_PREFIX);
    for (const [key, state] of Object.entries(flagsBefore)) await restoreFlagState(key, state);
    if (restore !== undefined) await restoreTournaments(restore, organizerId);
    await organizer?.context().close();
    await cleanUpAccounts(PREFIX);
  });

  test('a circuit: created, saved with a points schedule and a venue league, a stop linked and unlinked', async () => {
    // A division to link: the organizer's own tournament, published, not drawn.
    const stop = await pickleballTournament({
      name: 'Stop one',
      division: { name: 'Open', entryKind: 'singles', format: 'round_robin', capacity: 8 },
      players: [],
      draw: false,
    });
    league = await plantVenueLeague(organizerId, `${PREFIX} League night ${RUN}`);

    await organizer.goto('/tournaments/circuits');
    await hydrated(organizer, '[data-testid="circuit-form"] button[type="submit"]');
    const create = organizer.getByRole('form', { name: 'New circuit' }).filter({ visible: true });
    await fill(create, 'Name', CIRCUIT);
    await fill(create, 'Points by finishing place', '100, 60, 30');
    await fill(create, 'Points for taking part', '5');
    await create.getByRole('button', { name: 'Create circuit' }).click();

    await organizer.waitForURL(/\/tournaments\/circuits\/[0-9a-f-]{36}\/manage$/u, {
      timeout: 60_000,
    });
    const circuitId = /circuits\/([0-9a-f-]{36})\/manage/u.exec(organizer.url())?.[1] ?? '';
    expect(await tournamentCircuitRow(circuitId)).toMatchObject({
      name: CIRCUIT,
      points: { places: [100, 60, 30], participation: 5, bestOf: null },
      venueLeagueId: null,
      stopDivisionIds: [],
    });

    // The schedule changes and the league is named by its event's address.
    await hydrated(organizer, '[data-testid="circuit-form"] button[type="submit"]');
    const save = organizer.getByRole('form', { name: 'Save circuit' }).filter({ visible: true });
    await expect(save.getByLabel('Name', { exact: true })).toHaveValue(CIRCUIT);
    await fill(save, 'Points by finishing place', '120, 80, 40');
    await fill(save, 'Count each player’s best … stops (optional)', '3');
    await fill(
      save,
      'Venue league: an event of its series (optional)',
      `${new URL(organizer.url()).origin}/events/${league.eventId}`,
    );
    await save.getByRole('button', { name: 'Save circuit' }).click();
    await expect
      .poll(async () => tournamentCircuitRow(circuitId), { timeout: 30_000 })
      .toMatchObject({
        points: { places: [120, 80, 40], participation: 5, bestOf: 3 },
        venueLeagueId: league.leagueId,
      });
    await expect(
      organizer
        .getByRole('form', { name: 'Save circuit' })
        .filter({ visible: true })
        .getByText('Played in a venue league now.', { exact: true }),
    ).toBeVisible({ timeout: 30_000 });

    // Link the division as a stop…
    const stops = organizer.getByTestId('circuit-stops').filter({ visible: true });
    await expect(stops.getByText('No stop is linked yet.', { exact: true })).toBeVisible();
    await hydrated(organizer, 'form[aria-label="Link a division"] button[type="submit"]');
    const link = stops.getByRole('form', { name: 'Link a division' });
    await link
      .getByLabel('Division of one of your tournaments', { exact: true })
      .selectOption(`${stop.tournamentId}:${stop.divisionId}`);
    await link.getByRole('button', { name: 'Link it', exact: true }).click();
    await expect
      .poll(async () => (await tournamentCircuitRow(circuitId))?.stopDivisionIds, {
        timeout: 30_000,
      })
      .toEqual([stop.divisionId]);
    const unlink = organizer
      .getByTestId('circuit-stops')
      .filter({ visible: true })
      .getByRole('button', { name: `Unlink ${stop.title} · Open`, exact: true });
    await expect(unlink).toBeVisible({ timeout: 30_000 });
    await expectAccessible(organizer);

    // …and unlink it.
    await unlink.click();
    await expect
      .poll(async () => (await tournamentCircuitRow(circuitId))?.stopDivisionIds, {
        timeout: 30_000,
      })
      .toEqual([]);
    await expect(
      organizer
        .getByTestId('circuit-stops')
        .filter({ visible: true })
        .getByText('No stop is linked yet.', { exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    // The league is still the one saved: unlinking a stop changes nothing else.
    expect((await tournamentCircuitRow(circuitId))?.venueLeagueId).toBe(league.leagueId);
  });

  test('a stop’s league week: an unbooked week refused, a booked week named with its courts, then cleared', async () => {
    // Case 1 plants the league; a retried worker re-runs `beforeAll` only.
    league ??= await plantVenueLeague(organizerId, `${PREFIX} League night ${RUN}`);
    leagueWeek ??= await plantLeagueWeekBooking(league, `${PREFIX} Courts ${RUN}`);
    const division = await pickleballTournament({
      name: 'Week stop',
      division: { name: 'Open', entryKind: 'singles', format: 'round_robin', capacity: 8 },
      players: [],
      draw: false,
    });
    const circuit = (await api('POST', '/tournament-circuits', organizerToken, {
      name: `${CIRCUIT} weeks`,
      description: null,
      points: { places: [100, 60, 30], participation: 5, bestOf: null },
      venueLeagueId: league.leagueId,
    })) as { id: string };
    const linked = (await api('POST', `/tournament-circuits/${circuit.id}/stops`, organizerToken, {
      tournamentId: division.tournamentId,
      divisionId: division.divisionId,
    })) as { stops: { id: string }[] };
    const stopId = linked.stops[0]?.id ?? '';
    expect(stopId).not.toBe('');

    await open(organizer, `/tournaments/circuits/${circuit.id}/manage`);
    await hydrated(organizer, '[data-testid="league-week-form"] button[type="submit"]');
    const weekForm = (): Locator =>
      organizer
        .getByRole('form', { name: `League week for ${division.title} · Open`, exact: true })
        .filter({ visible: true });
    await expect(
      weekForm().getByText('Not played in a league week.', { exact: true }),
    ).toBeVisible();
    await expect(
      weekForm().getByRole('button', { name: 'No league week', exact: true }),
    ).toHaveCount(0);

    // Week 2 is one of the league's four, but the venue has not booked it.
    await fill(weekForm(), 'League week', '2');
    await weekForm().getByRole('button', { name: 'Name the week', exact: true }).click();
    await expect(weekForm().getByTestId('league-week-refusal')).toHaveText(
      'The venue has not booked that week, so its courts and times are unknown.',
      { timeout: 30_000 },
    );
    await expect(weekForm().getByLabel('League week', { exact: true })).toHaveValue('2');
    expect(await circuitStopLeagueWeek(stopId)).toBeNull();

    // Week 1 is booked and accepted on two courts.
    await fill(weekForm(), 'League week', '1');
    await weekForm().getByRole('button', { name: 'Name the week', exact: true }).click();
    await expect.poll(async () => circuitStopLeagueWeek(stopId), { timeout: 30_000 }).toBe(1);
    const booking = weekForm().getByTestId('league-week-booking');
    await expect(booking).toContainText('Week 1: Court 1, Court 2 · ', { timeout: 30_000 });
    // The stop's tournament is in UTC, so its window is written in UTC.
    await expect(booking).toContainText('(UTC)');
    await expect(weekForm().getByLabel('League week', { exact: true })).toHaveValue('1');
    await expectAccessible(organizer);

    // …and cleared.
    await weekForm().getByRole('button', { name: 'No league week', exact: true }).click();
    await expect.poll(async () => circuitStopLeagueWeek(stopId), { timeout: 30_000 }).toBeNull();
    await expect(weekForm().getByText('Not played in a league week.', { exact: true })).toBeVisible(
      {
        timeout: 30_000,
      },
    );
    await expect(weekForm().getByTestId('league-week-booking')).toHaveCount(0);
  });

  test('offline-score conflicts: one applied with a reason, one dismissed', async () => {
    const ana = await registerByApi('Ana');
    const players = [ana, await registerByApi('Ben'), await registerByApi('Cy')];
    const { tournamentId } = await pickleballTournament({
      name: 'Offline',
      division: { name: 'Open', entryKind: 'singles', format: 'round_robin', capacity: 8 },
      players,
    });

    // Ana plays two of the three matches: she reports each as hers…
    const mine = (
      (await api('GET', `/tournaments/${tournamentId}/matches`, ana.token)) as MatchView[]
    ).filter((match) => match.viewer.side !== null);
    expect(mine).toHaveLength(2);
    for (const match of mine) {
      await api(
        'POST',
        `/tournaments/${tournamentId}/matches/${match.id}/report`,
        ana.token,
        twoNil(match.viewer.side ?? 'a'),
      );
    }
    // …then her phone replays two scores it queued offline before it saw those
    // reports, each saying the other side won: both are kept as conflicts.
    const replay = (await api('POST', `/tournaments/${tournamentId}/offline-scores`, ana.token, {
      items: mine.map((match) => ({
        clientId: crypto.randomUUID(),
        matchId: match.id,
        seenResultId: null,
        entryA: match.entryA?.id,
        entryB: match.entryB?.id,
        report: twoNil(other(match.viewer.side)),
        recordedAt: new Date(Date.now() - 600_000).toISOString(),
      })),
    })) as { results: { status: string; conflict: string | null }[] };
    expect(replay.results.map((result) => [result.status, result.conflict])).toEqual([
      ['conflict', 'stale_version'],
      ['conflict', 'stale_version'],
    ]);
    const queued = async (status: string): Promise<QueuedScore[]> =>
      (await api(
        'GET',
        `/tournaments/${tournamentId}/offline-scores?status=${status}`,
        organizerToken,
      )) as QueuedScore[];
    const conflicts = await queued('conflict');
    expect(conflicts).toHaveLength(2);
    const [toApply, toDismiss] = mine.map((match) => {
      const score = conflicts.find((row) => row.matchId === match.id);
      expect(score, `a conflict for match ${match.id}`).toBeDefined();
      return { match, scoreId: score?.id ?? '' };
    });
    if (toApply === undefined || toDismiss === undefined) throw new Error('two conflicts');
    const matchRow = async (matchId: string) =>
      (await tournamentMatchesOf(tournamentId)).find((row) => row.id === matchId);

    await open(organizer, `/tournaments/${tournamentId}/manage`);
    const panel = organizer.getByTestId('manage-offline-conflicts').filter({ visible: true });
    await expect(panel.getByTestId('offline-conflict')).toHaveCount(2, { timeout: 30_000 });
    await hydrated(organizer, '[data-testid="offline-conflict"] button[type="submit"]');
    const conflict = (scoreId: string): Locator =>
      organizer
        .getByTestId('manage-offline-conflicts')
        .filter({ visible: true })
        .getByTestId('offline-conflict')
        .filter({ has: organizer.locator(`input[name="scoreId"][value="${scoreId}"]`) });

    // Apply: a ruling on the waiting report, so the match is final on the queued score.
    const applying = conflict(toApply.scoreId);
    await fill(
      applying,
      'Why this score replaces the match’s result',
      'The scorer’s sheet shows the queued score.',
    );
    await applying.getByRole('button', { name: 'Apply this score', exact: true }).click();
    await expect
      .poll(async () => (await queued('resolved')).map((row) => row.id), { timeout: 30_000 })
      .toEqual([toApply.scoreId]);
    expect(await matchRow(toApply.match.id)).toMatchObject({
      status: 'final',
      winnerSide: other(toApply.match.viewer.side),
    });
    await expect(conflict(toApply.scoreId)).toHaveCount(0, { timeout: 30_000 });

    // Dismiss: the queued score is closed and the match keeps Ana's report.
    await conflict(toDismiss.scoreId)
      .getByRole('button', { name: 'Dismiss it', exact: true })
      .click();
    await expect
      .poll(async () => (await queued('dismissed')).map((row) => row.id), { timeout: 30_000 })
      .toEqual([toDismiss.scoreId]);
    expect(await matchRow(toDismiss.match.id)).toMatchObject({
      status: 'awaiting_confirmation',
      winnerSide: toDismiss.match.viewer.side,
    });
    expect(await queued('conflict')).toEqual([]);
    await expect(
      organizer
        .getByTestId('manage-offline-conflicts')
        .filter({ visible: true })
        .getByText('No queued score is waiting for a decision.', { exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    await expectAccessible(organizer);
  });

  test('a rotating-partner division: the organizer generates round 1', async () => {
    // A ruleset offers `rotating_partners` only once an administrator publishes a version naming it.
    const rulesetId = await publishRotatingRuleset(`${RULESET_PREFIX}${RUN}`);
    const players: ApiAccount[] = [];
    for (const name of ['Dee', 'Eve', 'Fay', 'Gus']) players.push(await registerByApi(name));
    const { tournamentId, divisionId } = await pickleballTournament({
      name: 'Mixer',
      rulesetId,
      division: {
        name: 'Mixer',
        entryKind: 'singles',
        format: 'rotating_partners',
        rotating: { rounds: 2, courts: null },
        capacity: 8,
      },
      players,
    });
    const rotating = async (): Promise<{
      roundsPaired: number;
      schedule: { round: number; games: unknown[] }[];
    }> =>
      (await api('GET', `/tournaments/${tournamentId}/divisions/${divisionId}/rotating`, null)) as {
        roundsPaired: number;
        schedule: { round: number; games: unknown[] }[];
      };
    expect((await rotating()).roundsPaired).toBe(0);

    await open(organizer, `/tournaments/${tournamentId}`);
    const panel = organizer.getByTestId('tournament-rotating').filter({ visible: true });
    await expect(panel.getByTestId('rotating-rounds')).toHaveText('Round 0 of 2 generated', {
      timeout: 30_000,
    });
    await hydrated(
      organizer,
      'form[aria-label="Generate the next round of Mixer"] button[type="submit"]',
    );
    await panel
      .getByRole('form', { name: 'Generate the next round of Mixer' })
      .getByRole('button', { name: 'Generate round 1', exact: true })
      .click();
    // Four players: one game of four, nobody sitting out.
    await expect
      .poll(
        async () => {
          const view = await rotating();
          return [view.roundsPaired, view.schedule.map((round) => round.games.length)];
        },
        { timeout: 30_000 },
      )
      .toEqual([1, [1]]);

    const after = organizer.getByTestId('tournament-rotating').filter({ visible: true });
    await expect(after.getByTestId('rotating-rounds')).toHaveText('Round 1 of 2 generated', {
      timeout: 30_000,
    });
    await expect(after.getByTestId('rotating-game')).toHaveCount(1);
    // Round 2 waits until the game is final.
    await expect(
      after.getByText('The next round can be generated once every game of this round is final.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(after.getByRole('button', { name: /^Generate round/u })).toHaveCount(0);
    await expectAccessible(organizer);
  });
});
