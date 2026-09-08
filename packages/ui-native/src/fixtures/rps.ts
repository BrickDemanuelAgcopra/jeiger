import type { RpsCycleResult, RpsPhase, RpsViewState } from '@jeiger/contracts';

/**
 * One `RpsViewState` per screen of the imported design, so every state in the
 * PDD §9.1 inventory can be rendered without a server.
 *
 * **Fixed timestamps, never `Date.now()`.** Every component that shows a clock
 * takes `now` as a prop for exactly this reason: a fixture whose deadline moved
 * with the wall clock would give a different snapshot on every CI run, and a
 * story of "the last minute of the window" would be unrepeatable. `RPS_NOW` is
 * the instant the fixtures are written from; pass it as `now` and the countdowns
 * land where they are meant to.
 *
 * `packages/ui/src/fixtures/rps.ts` is the web's copy of this set. They are
 * separate files on purpose — the precedent set by `consumer-kit.ts` and
 * `stories/fixtures.ts` — and a test in each package asserts that the set covers
 * every member of `RPS_PHASES`, so neither can quietly fall behind the union.
 *
 * **No app imports this.** It is reachable only through the story screen.
 */

/** The instant every fixture is written from: 2026-09-18T20:04:40Z. */
export const RPS_NOW = Date.parse('2026-09-18T20:04:40.000Z');

const ME = { name: 'Ava Reyes', verified: true } as const;
const OPPONENT = { name: 'Ravi Menon' } as const;
const STAKE = { amount: 7_200, currency: 'USD' } as const;

/** The common half of every fixture — the same match, at nine different moments. */
const MATCH = {
  gameId: '8f3a0d1e-5c2b-4a77-9f10-3b6c2d4e5f60',
  eventId: 'b1e4c7a2-0d33-4f18-8a91-7c5d2e6b4a08',
  eventTitle: 'Tonkotsu ramen set · Kōya Izakaya',
  bestOf: 3,
  me: ME,
  opponent: OPPONENT,
  stake: STAKE,
  renderMode: '2d',
  skins: { arena: 'phobos' },
} as const satisfies Partial<RpsViewState>;

const CYCLE_1_WIN: RpsCycleResult = {
  cycleNo: 1,
  myPick: 'rock',
  opponentPick: 'scissors',
  outcome: 'win',
  reason: 'played',
};

const CYCLE_2_LOSS: RpsCycleResult = {
  cycleNo: 2,
  myPick: 'paper',
  opponentPick: 'scissors',
  outcome: 'loss',
  reason: 'played',
};

const CYCLE_3_WIN: RpsCycleResult = {
  cycleNo: 3,
  myPick: 'rock',
  opponentPick: 'scissors',
  outcome: 'win',
  reason: 'played',
};

const CYCLE_2_FORFEIT: RpsCycleResult = {
  cycleNo: 2,
  myPick: 'rock',
  opponentPick: null,
  outcome: 'win',
  reason: 'forfeit',
};

const CYCLE_2_NOBODY: RpsCycleResult = {
  cycleNo: 2,
  myPick: null,
  opponentPick: null,
  outcome: 'draw',
  reason: 'double_no_pick',
};

/** A challenge sent and not yet answered — the Play dashboard's third row. */
export const challengeSent: RpsViewState = {
  ...MATCH,
  phase: 'challenge',
  cycleNo: 0,
  // `event.invite_expiry_hours` out, not a cycle window.
  closesAt: '2026-09-21T12:04:40.000Z',
  scores: { me: 0, opponent: 0 },
  myCommit: 'none',
  opponentConnected: false,
  opponentCommitted: false,
};

/** Accepted; the room is open and the opponent has not joined it yet. */
export const waitingForOpponent: RpsViewState = {
  ...MATCH,
  phase: 'waiting',
  cycleNo: 0,
  closesAt: null,
  scores: { me: 0, opponent: 0 },
  myCommit: 'none',
  opponentConnected: false,
  opponentCommitted: false,
};

/** The pick window, twenty-five minutes left, opponent already committed. */
export const cycleOpen: RpsViewState = {
  ...MATCH,
  phase: 'commit',
  cycleNo: 2,
  closesAt: '2026-09-18T20:30:00.000Z',
  scores: { me: 1, opponent: 0 },
  myCommit: 'none',
  opponentConnected: true,
  opponentCommitted: true,
  cycles: [CYCLE_1_WIN],
};

/** The same window with sixty seconds left — the T-1 reminder's moment (`RPS-4`). */
export const cycleClosing: RpsViewState = {
  ...cycleOpen,
  closesAt: '2026-09-18T20:05:40.000Z',
};

/** Committed, waiting for the room. The tiles are locked. */
export const committedWaiting: RpsViewState = {
  ...cycleOpen,
  myCommit: 'committed',
};

/** The opponent has dropped mid-cycle; `allowReconnection` is in flight. */
export const opponentReconnecting: RpsViewState = {
  ...cycleOpen,
  opponentConnected: false,
  opponentCommitted: false,
};

/** Both commitments in; neither seal broken yet. */
export const revealPending: RpsViewState = {
  ...MATCH,
  phase: 'reveal',
  cycleNo: 2,
  closesAt: null,
  scores: { me: 1, opponent: 0 },
  myCommit: 'committed',
  opponentConnected: true,
  opponentCommitted: true,
  cycles: [CYCLE_1_WIN],
};

/** Both hands open, the server's verdict attached. */
export const revealed: RpsViewState = {
  ...revealPending,
  myCommit: 'revealed',
  lastCycleResult: CYCLE_2_LOSS,
};

/** The cycle resolved on a played pair. */
export const cycleResult: RpsViewState = {
  ...MATCH,
  phase: 'cycle_result',
  cycleNo: 2,
  closesAt: null,
  scores: { me: 1, opponent: 1 },
  myCommit: 'revealed',
  opponentConnected: true,
  opponentCommitted: true,
  lastCycleResult: CYCLE_2_LOSS,
  cycles: [CYCLE_1_WIN, CYCLE_2_LOSS],
};

/** The cycle resolved because the opponent never picked (`RPS-3`). */
export const cycleForfeit: RpsViewState = {
  ...cycleResult,
  scores: { me: 2, opponent: 0 },
  lastCycleResult: CYCLE_2_FORFEIT,
  cycles: [CYCLE_1_WIN, CYCLE_2_FORFEIT],
};

/** Neither player picked — `rps.double_no_pick` decides what happens next. */
export const cycleDoubleNoPick: RpsViewState = {
  ...cycleResult,
  scores: { me: 1, opponent: 0 },
  myCommit: 'none',
  opponentCommitted: false,
  lastCycleResult: CYCLE_2_NOBODY,
  cycles: [CYCLE_1_WIN, CYCLE_2_NOBODY],
};

/** The match is decided and bound to the cost share: loser pays 100% (`RPS-5`). */
export const matchWon: RpsViewState = {
  ...MATCH,
  phase: 'match_result',
  cycleNo: 3,
  closesAt: null,
  scores: { me: 2, opponent: 1 },
  myCommit: 'revealed',
  opponentConnected: true,
  opponentCommitted: true,
  lastCycleResult: CYCLE_3_WIN,
  cycles: [CYCLE_1_WIN, CYCLE_2_LOSS, CYCLE_3_WIN],
  finalResult: { outcome: 'win', myPercent: 0, opponentPercent: 100 },
};

/** The same match from the other side of the table. */
export const matchLost: RpsViewState = {
  ...matchWon,
  scores: { me: 1, opponent: 2 },
  lastCycleResult: { ...CYCLE_3_WIN, outcome: 'loss', myPick: 'paper', opponentPick: 'scissors' },
  cycles: [
    CYCLE_1_WIN,
    CYCLE_2_LOSS,
    { cycleNo: 3, myPick: 'paper', opponentPick: 'scissors', outcome: 'loss', reason: 'played' },
  ],
  finalResult: { outcome: 'loss', myPercent: 100, opponentPercent: 0 },
};

/** The game server is down and the grace clock is running (PDD §9.2). */
export const outageGrace: RpsViewState = {
  ...MATCH,
  phase: 'fallback',
  cycleNo: 2,
  closesAt: '2026-09-18T20:49:40.000Z',
  scores: { me: 1, opponent: 0 },
  myCommit: 'committed',
  opponentConnected: false,
  opponentCommitted: false,
  fallbackReason: 'server_outage',
  cycles: [CYCLE_1_WIN],
};

/** The grace expired: the cost share fell back to `FIFTY_FIFTY` so the event could confirm. */
export const fiftyFiftyFallback: RpsViewState = {
  ...outageGrace,
  closesAt: null,
};

/** `rps.double_no_pick = 'cancel'` — the match ended deciding nothing. */
export const cancelled: RpsViewState = {
  ...MATCH,
  phase: 'cancelled',
  cycleNo: 2,
  closesAt: null,
  scores: { me: 1, opponent: 0 },
  myCommit: 'none',
  opponentConnected: false,
  opponentCommitted: false,
  cycles: [CYCLE_1_WIN, CYCLE_2_NOBODY],
};

/** Nobody answered the challenge inside `event.invite_expiry_hours`. */
export const expired: RpsViewState = {
  ...MATCH,
  phase: 'expired',
  cycleNo: 0,
  closesAt: null,
  scores: { me: 0, opponent: 0 },
  myCommit: 'none',
  opponentConnected: false,
  opponentCommitted: false,
};

/**
 * Every fixture, keyed by the story name that renders it.
 *
 * The key order is the order the story screen lists them in — the happy path
 * first, then the ways it goes wrong.
 */
export const RPS_FIXTURES = {
  challengeSent,
  waitingForOpponent,
  cycleOpen,
  cycleClosing,
  committedWaiting,
  opponentReconnecting,
  revealPending,
  revealed,
  cycleResult,
  cycleForfeit,
  cycleDoubleNoPick,
  matchWon,
  matchLost,
  outageGrace,
  fiftyFiftyFallback,
  cancelled,
  expired,
} as const satisfies Readonly<Record<string, RpsViewState>>;

export type RpsFixtureName = keyof typeof RPS_FIXTURES;

/** Every phase the fixture set covers, for the coverage test. */
export const RPS_FIXTURE_PHASES: readonly RpsPhase[] = Object.values(RPS_FIXTURES).map(
  (state) => state.phase,
);

/** A few finished matches for the history list (`RPS-7`). */
export const RPS_HISTORY: readonly { state: RpsViewState; when: string }[] = [
  { state: matchWon, when: 'Fri 18 Sep' },
  { state: matchLost, when: '12 Sep' },
  {
    // Decided on a forfeit: two cycles, one of them unplayed, so the score is 2 – 0.
    state: {
      ...matchWon,
      scores: { me: 2, opponent: 0 },
      cycleNo: 2,
      lastCycleResult: CYCLE_2_FORFEIT,
      cycles: [CYCLE_1_WIN, CYCLE_2_FORFEIT],
    },
    when: '4 Sep',
  },
  { state: fiftyFiftyFallback, when: '28 Aug' },
];
