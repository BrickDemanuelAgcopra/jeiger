/**
 * `toViewState` — the room's absolute state, seen from one seat (P62 · TASK-062).
 *
 * One table per phase, both seats where the seat changes the answer. Every
 * outcome asserted here is read off the room's `winner`; the test never names
 * which hand beats which, and neither does the code under test.
 */

import { describe, expect, it } from 'vitest';
import type {
  GameView,
  RpsRoomResolvedCycle,
  RpsRoomStateSnapshot,
  RpsSeat,
} from '@jeiger/contracts';
import {
  cosmeticsLookup,
  RPS_LOSER_PERCENT,
  RPS_WINNER_PERCENT,
  RpsViewStateSchema,
} from '@jeiger/contracts';

import { toResolution, toViewState, type ArenaPresentation } from '@/lib/game/view-state';

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const EVENT = '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10';

const RULES = { renderMode: '3d', reminders: [10, 1], outageGraceMinutes: 60 } as const;

function game(overrides: Partial<GameView> = {}): GameView {
  return {
    id: GAME,
    eventId: EVENT,
    state: 'InProgress',
    seat: 'challenger',
    bestOf: 3,
    myScore: 0,
    opponentScore: 0,
    currentCycle: {
      cycleNo: 1,
      opensAt: '2026-09-17T10:00:00.000Z',
      closesAt: '2026-09-17T10:30:00.000Z',
      committed: false,
      revealed: false,
    },
    rules: RULES,
    ...overrides,
  };
}

function presentation(seat: RpsSeat): ArenaPresentation {
  return {
    seat,
    me: { name: 'Ava' },
    opponent: { name: 'Ravi' },
    eventTitle: 'Ramen',
    stake: { amount: 7_200, currency: 'USD' },
  };
}

const seatState = { connected: true, committed: false, revealed: false, arenaSkin: 'default' };

function snapshot(overrides: Partial<RpsRoomStateSnapshot> = {}): RpsRoomStateSnapshot {
  return {
    gameId: GAME,
    gameState: 'InProgress',
    phase: 'commit',
    cycleNo: 1,
    bestOf: 3,
    opensAt: '2026-09-17T10:00:00.000Z',
    closesAt: '2026-09-17T10:30:00.000Z',
    challengerScore: 0,
    challengeeScore: 0,
    challenger: { ...seatState },
    challengee: { ...seatState },
    cycles: [],
    winner: null,
    forfeitedBy: null,
    fallbackReason: null,
    syncedAt: '2026-09-17T10:00:01.000Z',
    ...overrides,
  };
}

const CYCLE_1: RpsRoomResolvedCycle = {
  cycleNo: 1,
  challengerPick: 'rock',
  challengeePick: 'scissors',
  kind: 'played',
  reason: 'played',
  winner: 'challenger',
  resolvedAt: '2026-09-17T10:05:00.000Z',
  // P84c's trash-talk line. Null is the shipped state and the only one this
  // projection has an opinion about — it carries the field and draws nothing.
  banter: null,
};

const LOOKUP = cosmeticsLookup([
  {
    sku: 'phobos',
    kind: 'arena_theme',
    name: 'Phobos',
    assets: { floor: '#140b0b', grid: '#3d1f1f', accent: '#f59e0b' },
  },
  { sku: 'ember', kind: 'skin', name: 'Ember', assets: { glow: '#ff3d5a' } },
  { sku: 'crown', kind: 'badge', name: 'Crown', assets: { glyph: '👑' } },
]);

function project(
  seat: RpsSeat,
  input: Partial<Parameters<typeof toViewState>[0]> = {},
): ReturnType<typeof toViewState> {
  const view = toViewState(
    {
      game: game({ seat }),
      snapshot: snapshot(),
      presentation: presentation(seat),
      renderMode: '2d',
      announced: null,
      decided: null,
      localPick: null,
      ...input,
    },
    LOOKUP,
  );
  // Whatever the phase, the result is a valid design-layer state.
  expect(RpsViewStateSchema.safeParse(view).success).toBe(true);
  return view;
}

describe('toViewState — before the room answers', () => {
  it('draws the API view alone: the window, the score and my own progress', () => {
    const view = project('challengee', {
      snapshot: null,
      game: game({
        seat: 'challengee',
        myScore: 1,
        currentCycle: {
          cycleNo: 2,
          opensAt: '2026-09-17T10:31:00.000Z',
          closesAt: '2026-09-17T11:01:00.000Z',
          committed: true,
          revealed: false,
        },
      }),
    });
    expect(view.phase).toBe('commit');
    expect(view.cycleNo).toBe(2);
    expect(view.closesAt).toBe('2026-09-17T11:01:00.000Z');
    expect(view.myCommit).toBe('committed');
    expect(view.scores).toStrictEqual({ me: 1, opponent: 0 });
    expect(view.opponentConnected).toBe(false);
    expect(view.opponentCommitted).toBe(false);
  });

  it('treats a snapshot from before the first sync as no snapshot', () => {
    const view = project('challenger', {
      snapshot: snapshot({ gameState: null, cycleNo: 0, bestOf: 0 }),
    });
    expect(view.phase).toBe('commit');
    expect(view.cycleNo).toBe(1);
    expect(view.bestOf).toBe(3);
  });
});

describe('toViewState — the live phases', () => {
  it('Created is the waiting room, with no clock', () => {
    const view = project('challenger', {
      game: game({ state: 'Created', currentCycle: undefined }),
      snapshot: snapshot({ gameState: 'Created', cycleNo: 0, opensAt: null, closesAt: null }),
    });
    expect(view.phase).toBe('waiting');
    expect(view.closesAt).toBeNull();
    expect(view.cycleNo).toBe(0);
  });

  it('commit: the window is the server’s closesAt and the opponent’s progress is the room’s', () => {
    const view = project('challenger', {
      snapshot: snapshot({ challengee: { ...seatState, committed: true, connected: false } }),
    });
    expect(view.phase).toBe('commit');
    expect(view.closesAt).toBe('2026-09-17T10:30:00.000Z');
    expect(view.opponentCommitted).toBe(true);
    expect(view.opponentConnected).toBe(false);
    expect(view.myCommit).toBe('none');
  });

  it('reveal: both committed, from either seat', () => {
    for (const seat of ['challenger', 'challengee'] as const) {
      const view = project(seat, {
        snapshot: snapshot({
          phase: 'reveal',
          challenger: { ...seatState, committed: true },
          challengee: { ...seatState, committed: true, revealed: seat === 'challengee' },
        }),
      });
      expect(view.phase).toBe('reveal');
      expect(view.myCommit).toBe(seat === 'challengee' ? 'revealed' : 'committed');
      expect(view.lastCycleResult).toBeUndefined();
    }
  });

  it('cycle_result: the announced cycle, projected for the seat, from the room’s winner', () => {
    const asChallenger = project('challenger', { announced: CYCLE_1 });
    expect(asChallenger.phase).toBe('cycle_result');
    expect(asChallenger.lastCycleResult).toStrictEqual({
      cycleNo: 1,
      myPick: 'rock',
      opponentPick: 'scissors',
      outcome: 'win',
      reason: 'played',
    });

    const asChallengee = project('challengee', { announced: CYCLE_1 });
    expect(asChallengee.lastCycleResult).toStrictEqual({
      cycleNo: 1,
      myPick: 'scissors',
      opponentPick: 'rock',
      outcome: 'loss',
      reason: 'played',
    });
  });

  it('cycle_result: a forfeit names the reason, and a draw is a draw', () => {
    const forfeit = project('challengee', {
      announced: { ...CYCLE_1, challengeePick: null, kind: 'forfeit', reason: 'forfeit' },
    });
    expect(forfeit.lastCycleResult).toMatchObject({
      outcome: 'loss',
      reason: 'forfeit',
      myPick: null,
    });

    const draw = project('challenger', {
      announced: { ...CYCLE_1, challengeePick: 'rock', winner: null },
    });
    expect(draw.lastCycleResult?.outcome).toBe('draw');
  });

  it('history comes from the record, not from the announcement', () => {
    const view = project('challenger', {
      snapshot: snapshot({
        cycleNo: 2,
        challengerScore: 1,
        cycles: [{ ...CYCLE_1 }],
      }),
    });
    expect(view.phase).toBe('commit');
    expect(view.cycles).toHaveLength(1);
    expect(view.cycles?.[0]?.outcome).toBe('win');
    expect(view.scores).toStrictEqual({ me: 1, opponent: 0 });
    expect(view.lastCycleResult).toBeUndefined();
  });
});

describe('toViewState — the end of a match (RPS-5)', () => {
  it('Finished: the outcome is the room’s winner against my seat, the percentages the contract’s', () => {
    const finished = snapshot({
      gameState: 'Finished',
      phase: 'resolved',
      cycleNo: 2,
      opensAt: null,
      closesAt: null,
      challengerScore: 2,
      winner: 'challenger',
      cycles: [CYCLE_1, { ...CYCLE_1, cycleNo: 2 }],
    });
    const winner = project('challenger', { snapshot: finished, game: game({ state: 'Finished' }) });
    expect(winner.phase).toBe('match_result');
    expect(winner.finalResult).toStrictEqual({
      outcome: 'win',
      myPercent: RPS_WINNER_PERCENT,
      opponentPercent: RPS_LOSER_PERCENT,
    });
    const loser = project('challengee', {
      snapshot: finished,
      game: game({ state: 'Finished', seat: 'challengee' }),
    });
    expect(loser.finalResult).toStrictEqual({
      outcome: 'loss',
      myPercent: RPS_LOSER_PERCENT,
      opponentPercent: RPS_WINNER_PERCENT,
    });
    expect(loser.scores).toStrictEqual({ me: 0, opponent: 2 });
  });

  it('a match_decided message ends the match before the snapshot catches up', () => {
    const view = project('challengee', {
      decided: { winner: 'challengee', forfeitedBy: 'challenger' },
    });
    expect(view.phase).toBe('match_result');
    expect(view.finalResult?.outcome).toBe('win');
  });

  it('with no snapshot, a decided API view still names the outcome', () => {
    const view = project('challenger', {
      snapshot: null,
      game: game({ state: 'Finished', outcome: 'loss', currentCycle: undefined }),
    });
    expect(view.phase).toBe('match_result');
    expect(view.finalResult?.outcome).toBe('loss');
  });

  it('Cancelled and Fallback are their own phases, with the fallback reason', () => {
    expect(project('challenger', { snapshot: snapshot({ gameState: 'Cancelled' }) }).phase).toBe(
      'cancelled',
    );
    const fallback = project('challenger', {
      snapshot: snapshot({ gameState: 'Fallback', fallbackReason: 'server_outage' }),
    });
    expect(fallback.phase).toBe('fallback');
    expect(fallback.closesAt).toBeNull();
    expect(fallback.fallbackReason).toBe('server_outage');
  });
});

describe('toViewState — presentation', () => {
  it('carries the names, the title, the stake, the render mode and the seat’s skin', () => {
    const view = project('challenger', {
      renderMode: '3d',
      snapshot: snapshot({ challenger: { ...seatState, arenaSkin: 'phobos' } }),
    });
    expect(view.me.name).toBe('Ava');
    expect(view.opponent.name).toBe('Ravi');
    expect(view.eventTitle).toBe('Ramen');
    expect(view.stake).toStrictEqual({ amount: 7_200, currency: 'USD' });
    expect(view.renderMode).toBe('3d');
    expect(view.skins.arena).toBe('phobos');
  });

  it('falls back to the default arena for a skin this build does not know', () => {
    const view = project('challenger', {
      snapshot: snapshot({ challenger: { ...seatState, arenaSkin: 'ultra_rare_2099' } }),
    });
    expect(view.skins.arena).toBe('default');
  });

  it('resolves both seats’ glow and badge against the catalogue, unknown ones as none (P102c)', () => {
    const view = project('challengee', {
      snapshot: snapshot({
        challenger: { ...seatState, skin: 'ember', badge: 'crown' },
        challengee: { ...seatState, skin: 'retired', badge: 'retired' },
      }),
    });
    expect(view.skins.glow).toStrictEqual({ me: null, opponent: 'ember' });
    expect(view.opponent.badge).toStrictEqual({ glyph: '👑', label: 'Crown' });
    expect(view.me.badge).toBeUndefined();
  });
});

describe('toResolution', () => {
  it('restores each of the five kinds', () => {
    expect(toResolution({ kind: 'played', winner: null, reason: 'played' })).toStrictEqual({
      kind: 'played',
      winner: null,
      reason: 'played',
    });
    expect(
      toResolution({ kind: 'forfeit', winner: 'challengee', reason: 'forfeit' }),
    ).toStrictEqual({
      kind: 'forfeit',
      winner: 'challengee',
      reason: 'forfeit',
    });
    expect(toResolution({ kind: 'replay', winner: null, reason: 'double_no_pick' })).toStrictEqual({
      kind: 'replay',
      reason: 'double_no_pick',
    });
    expect(toResolution({ kind: 'cancel', winner: null, reason: 'double_no_pick' })).toStrictEqual({
      kind: 'cancel',
      reason: 'double_no_pick',
    });
    expect(
      toResolution({ kind: 'match_forfeit', winner: 'challenger', reason: 'double_no_pick' }),
    ).toStrictEqual({ kind: 'match_forfeit', winner: 'challenger', reason: 'double_no_pick' });
  });
});
