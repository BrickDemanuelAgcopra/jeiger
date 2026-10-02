/**
 * `toViewState` and `poseFor` — the room's absolute state seen from one seat,
 * and the scene drawn for it (P62 · TASK-062, shared by P63 · TASK-063).
 *
 * One table per phase, both seats where the seat changes the answer. Every
 * outcome asserted here is read off the room's `winner`; the test never names
 * which hand beats which, and neither does the code under test.
 */

import { describe, expect, it } from 'vitest';

import {
  chooseRenderMode,
  DEFAULT_ARENA_SKIN_ID,
  poseFor,
  ringFraction,
  RPS_LOSER_PERCENT,
  RPS_RENDER_MODES,
  RPS_WINNER_PERCENT,
  RpsViewStateSchema,
  toResolution,
  toViewState,
  type ArenaPresentation,
  type GameView,
  type RpsRoomResolvedCycle,
  type RpsRoomStateSnapshot,
  type RpsSeat,
  type RpsViewState,
} from '../src/index.js';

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
  banter: null,
};

function project(
  seat: RpsSeat,
  input: Partial<Parameters<typeof toViewState>[0]> = {},
): ReturnType<typeof toViewState> {
  const view = toViewState({
    game: game({ seat }),
    snapshot: snapshot(),
    presentation: presentation(seat),
    renderMode: '2d',
    announced: null,
    decided: null,
    localPick: null,
    ...input,
  });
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

describe('toViewState — the trash-talk line (AI-1, P84c)', () => {
  const LINE = 'Rock again. Bold.';

  it('is absent on every cycle that has none, which is the shipped state', () => {
    const view = project('challenger', { announced: CYCLE_1 });
    expect(view.lastCycleResult?.banter).toBeUndefined();
    expect('banter' in (view.lastCycleResult ?? {})).toBe(false);
  });

  it('rides the announced cycle when the message already carried one', () => {
    const view = project('challenger', { announced: { ...CYCLE_1, banter: LINE } });
    expect(view.lastCycleResult?.banter).toBe(LINE);
  });

  it('is taken from the record when the announcement went out before it was written', () => {
    // ADR-098: the line is written by a job *after* the decision committed, so
    // the `cycle_resolved` message very often has none and the room fills one
    // into its synced `cycles` a moment later. Reading only the message would
    // mean the line never reached a reader at all.
    const view = project('challenger', {
      announced: CYCLE_1,
      snapshot: snapshot({ cycles: [{ ...CYCLE_1, banter: LINE }] }),
    });
    expect(view.lastCycleResult?.banter).toBe(LINE);
  });

  it('never lets the record overwrite a line the announcement already carried', () => {
    const view = project('challenger', {
      announced: { ...CYCLE_1, banter: LINE },
      snapshot: snapshot({ cycles: [{ ...CYCLE_1, banter: 'a different line' }] }),
    });
    expect(view.lastCycleResult?.banter).toBe(LINE);
  });

  it('matches the announced cycle by number, never by position', () => {
    const view = project('challenger', {
      announced: { ...CYCLE_1, cycleNo: 2 },
      snapshot: snapshot({
        cycles: [
          { ...CYCLE_1, banter: 'about cycle one' },
          { ...CYCLE_1, cycleNo: 2, banter: LINE },
        ],
      }),
    });
    expect(view.lastCycleResult?.banter).toBe(LINE);
  });

  it('is both seats’ line, because nobody composed it', () => {
    const announced = { ...CYCLE_1, banter: LINE };
    expect(project('challenger', { announced }).lastCycleResult?.banter).toBe(LINE);
    expect(project('challengee', { announced }).lastCycleResult?.banter).toBe(LINE);
  });

  it('reaches the match sheet through the record, and stays on every history row', () => {
    const finished = snapshot({
      gameState: 'Finished',
      phase: 'resolved',
      cycleNo: 2,
      opensAt: null,
      closesAt: null,
      challengerScore: 2,
      winner: 'challenger',
      cycles: [CYCLE_1, { ...CYCLE_1, cycleNo: 2, banter: LINE }],
    });
    const view = project('challenger', { snapshot: finished, game: game({ state: 'Finished' }) });
    expect(view.lastCycleResult?.banter).toBe(LINE);
    // The record keeps it; whether a chip or a history page says it out loud is
    // the surface's call, and PRD §12 q595 says it does not.
    expect(view.cycles?.[0]?.banter).toBeUndefined();
    expect(view.cycles?.[1]?.banter).toBe(LINE);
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

  it('asks the client which skins it can draw, and defaults an empty id', () => {
    const known = new Set(['default', 'tycho']);
    const resolve = (id: string | null): string =>
      id !== null && known.has(id) ? id : DEFAULT_ARENA_SKIN_ID;
    const unknown = project('challenger', {
      arenaSkinOf: resolve,
      snapshot: snapshot({ challenger: { ...seatState, arenaSkin: 'ultra_rare_2099' } }),
    });
    expect(unknown.skins.arena).toBe(DEFAULT_ARENA_SKIN_ID);
    const empty = project('challenger', {
      snapshot: snapshot({ challenger: { ...seatState, arenaSkin: '' } }),
    });
    expect(empty.skins.arena).toBe(DEFAULT_ARENA_SKIN_ID);
    const offline = project('challenger', { snapshot: null });
    expect(offline.skins.arena).toBe(DEFAULT_ARENA_SKIN_ID);
  });
});

describe('toViewState — each seat’s cosmetics (RPS-8, P102c)', () => {
  const badges: Record<string, { glyph: string; label: string }> = {
    crown: { glyph: '👑', label: 'Crown' },
  };
  const resolvers = {
    glowOf: (sku: string | null): string | null => (sku === 'ember' ? 'ember' : null),
    badgeOf: (sku: string | null) => (sku === null ? undefined : badges[sku]),
  };
  const dressed = snapshot({
    challenger: { ...seatState, skin: 'ember', badge: 'crown', victoryAnimation: 'fireworks' },
    challengee: { ...seatState, skin: 'retired_glow', badge: 'nope', victoryAnimation: 'confetti' },
  });

  it('projects both seats’ glow and badge from the viewer’s side, unknown ones as none', () => {
    const challenger = project('challenger', { ...resolvers, snapshot: dressed });
    expect(challenger.skins.glow).toStrictEqual({ me: 'ember', opponent: null });
    expect(challenger.me.badge).toStrictEqual(badges['crown']);
    expect(challenger.opponent.badge).toBeUndefined();

    const challengee = project('challengee', { ...resolvers, snapshot: dressed });
    expect(challengee.skins.glow).toStrictEqual({ me: null, opponent: 'ember' });
    expect(challengee.opponent.badge).toStrictEqual(badges['crown']);
    expect(challengee.me.badge).toBeUndefined();
  });

  it('projects no glow and no badge when the client resolves none', () => {
    const view = project('challenger', { snapshot: dressed });
    expect(view.skins.glow).toBeUndefined();
    expect(view.me.badge).toBeUndefined();
    expect(view.me).toStrictEqual({ name: 'Ava' });
  });

  it('plays the winner’s animation to both seats, at the end of the match only', () => {
    const finished = { ...dressed, gameState: 'Finished' as const, winner: 'challengee' as const };
    expect(project('challenger', { snapshot: finished }).victory).toBe('confetti');
    expect(project('challengee', { snapshot: finished }).victory).toBe('confetti');
    expect(project('challenger', { snapshot: dressed }).victory).toBeUndefined();
    // A match_decided message names the winner before the snapshot catches up.
    expect(
      project('challengee', {
        snapshot: dressed,
        decided: { winner: 'challenger', forfeitedBy: null },
      }).victory,
    ).toBe('fireworks');
  });

  it('plays nothing for an animation this build does not know, none equipped, or no room', () => {
    const finished = (victoryAnimation: string | null) =>
      snapshot({
        gameState: 'Finished',
        winner: 'challenger',
        challenger: { ...seatState, victoryAnimation },
      });
    expect(project('challenger', { snapshot: finished('moonwalk') }).victory).toBeUndefined();
    expect(project('challenger', { snapshot: finished(null) }).victory).toBeUndefined();
    expect(
      project('challenger', {
        snapshot: null,
        game: game({ state: 'Finished', outcome: 'win', currentCycle: undefined }),
      }).victory,
    ).toBeUndefined();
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

/* ------------------------------------------------------------------ poseFor */

const NOW = Date.parse('2026-09-17T10:10:00.000Z');
const CYCLE_SECONDS = 30 * 60;

function viewState(overrides: Partial<RpsViewState> = {}): RpsViewState {
  return {
    gameId: GAME,
    eventId: EVENT,
    eventTitle: 'Ramen',
    phase: 'commit',
    cycleNo: 1,
    bestOf: 3,
    closesAt: '2026-09-17T10:30:00.000Z',
    scores: { me: 0, opponent: 0 },
    myCommit: 'none',
    opponentConnected: true,
    opponentCommitted: false,
    me: { name: 'Ava' },
    opponent: { name: 'Ravi' },
    cycles: [],
    renderMode: '3d',
    skins: { arena: 'default' },
    ...overrides,
  };
}

describe('poseFor', () => {
  it('waiting: two idle fists, no clock, the skin id passed through', () => {
    const pose = poseFor(viewState({ phase: 'waiting', closesAt: null }), CYCLE_SECONDS, NOW, null);
    expect(pose.mood).toBe('waiting');
    expect(pose.me).toStrictEqual({ kind: null, sealed: false, shown: false, lit: 'none' });
    expect(pose.opponent).toStrictEqual(pose.me);
    expect(pose.ring).toBeNull();
    expect(pose.skin).toBe('default');
    expect(pose.glow).toStrictEqual({ me: null, opponent: null });
  });

  it('carries each hand’s glow through every phase (P102c)', () => {
    const glow = { me: 'ember', opponent: null };
    for (const phase of ['waiting', 'commit', 'reveal', 'cycle_result', 'match_result'] as const) {
      const pose = poseFor(
        viewState({ phase, skins: { arena: 'tycho', glow } }),
        CYCLE_SECONDS,
        NOW,
        null,
      );
      expect(pose.glow).toStrictEqual(glow);
      expect(pose.skin).toBe('tycho');
    }
  });

  it('commit: the ring is the fraction of the server’s window left, from `now`', () => {
    const open = viewState();
    const pose = poseFor(open, CYCLE_SECONDS, NOW, 'paper');
    expect(pose.mood).toBe('commit');
    expect(pose.ring).toBeCloseTo(20 / 30, 5);
    expect(pose.urgent).toBe(false);
    expect(pose.me).toStrictEqual({ kind: 'paper', sealed: false, shown: false, lit: 'none' });

    const later = poseFor(open, CYCLE_SECONDS, Date.parse(open.closesAt ?? '') + 1, 'paper');
    expect(later.ring).toBe(0);
    expect(later.urgent).toBe(true);
  });

  it('commit: a sealed pick is a seal, and the opponent’s seal is the room’s word', () => {
    const pose = poseFor(
      viewState({ myCommit: 'committed', opponentCommitted: true }),
      CYCLE_SECONDS,
      NOW,
      'rock',
    );
    expect(pose.me.sealed).toBe(true);
    expect(pose.me.shown).toBe(false);
    expect(pose.opponent.sealed).toBe(true);
  });

  it('reveal: both sealed; mine shown only once revealed and held by this device', () => {
    const pending = poseFor(
      viewState({
        phase: 'reveal',
        closesAt: null,
        myCommit: 'committed',
        opponentCommitted: true,
      }),
      CYCLE_SECONDS,
      NOW,
      'rock',
    );
    expect(pending.mood).toBe('reveal');
    expect(pending.me.sealed).toBe(true);
    expect(pending.opponent.sealed).toBe(true);
    expect(pending.opponent.shown).toBe(false);

    const revealedState = viewState({ phase: 'reveal', closesAt: null, myCommit: 'revealed' });
    const revealed = poseFor(revealedState, CYCLE_SECONDS, NOW, 'rock');
    expect(revealed.me.shown).toBe(true);
    expect(revealed.me.kind).toBe('rock');
    const revealedElsewhere = poseFor(revealedState, CYCLE_SECONDS, NOW, null);
    expect(revealedElsewhere.me.shown).toBe(false);
  });

  it('cycle_result: the lit hand is the outcome’s, never a comparison of picks', () => {
    const result = {
      cycleNo: 1,
      myPick: 'rock',
      opponentPick: 'scissors',
      outcome: 'win',
      reason: 'played',
    } as const;
    const won = poseFor(
      viewState({ phase: 'cycle_result', closesAt: null, lastCycleResult: result }),
      CYCLE_SECONDS,
      NOW,
      null,
    );
    expect(won.mood).toBe('result');
    expect(won.me).toStrictEqual({ kind: 'rock', sealed: false, shown: true, lit: 'win' });
    expect(won.opponent).toStrictEqual({
      kind: 'scissors',
      sealed: false,
      shown: true,
      lit: 'loss',
    });

    // The same two picks with the server's opposite word light the other hand.
    const lost = poseFor(
      viewState({
        phase: 'cycle_result',
        closesAt: null,
        lastCycleResult: { ...result, outcome: 'loss' },
      }),
      CYCLE_SECONDS,
      NOW,
      null,
    );
    expect(lost.me.lit).toBe('loss');
    expect(lost.opponent.lit).toBe('win');

    const draw = poseFor(
      viewState({
        phase: 'cycle_result',
        closesAt: null,
        lastCycleResult: { ...result, opponentPick: 'rock', outcome: 'draw' },
      }),
      CYCLE_SECONDS,
      NOW,
      null,
    );
    expect(draw.me.lit).toBe('none');
    expect(draw.opponent.lit).toBe('none');
  });

  it('match_result: the mood is over and the light follows finalResult', () => {
    const pose = poseFor(
      viewState({
        phase: 'match_result',
        closesAt: null,
        lastCycleResult: {
          cycleNo: 2,
          myPick: 'paper',
          opponentPick: 'rock',
          outcome: 'win',
          reason: 'played',
        },
        finalResult: { outcome: 'loss', myPercent: 100, opponentPercent: 0 },
      }),
      CYCLE_SECONDS,
      NOW,
      null,
    );
    expect(pose.mood).toBe('over');
    // The match outcome, not the last cycle's, decides the light.
    expect(pose.me.lit).toBe('loss');
    expect(pose.opponent.lit).toBe('win');
  });

  it('fallback, cancelled and expired are idle and over', () => {
    for (const phase of ['fallback', 'cancelled', 'expired'] as const) {
      const pose = poseFor(viewState({ phase, closesAt: null }), CYCLE_SECONDS, NOW, 'rock');
      expect(pose.mood).toBe('over');
      expect(pose.me.kind).toBeNull();
      expect(pose.ring).toBeNull();
    }
  });
});

describe('ringFraction', () => {
  it('is null with no deadline, no window or an unparseable instant', () => {
    expect(ringFraction(null, CYCLE_SECONDS, NOW)).toBeNull();
    expect(ringFraction('2026-09-17T10:30:00.000Z', 0, NOW)).toBeNull();
    expect(ringFraction('not a date', CYCLE_SECONDS, NOW)).toBeNull();
  });

  it('clamps to [0, 1]', () => {
    expect(ringFraction('2026-09-17T10:30:00.000Z', 60, NOW)).toBe(1);
    expect(ringFraction('2026-09-17T10:00:00.000Z', CYCLE_SECONDS, NOW)).toBe(0);
  });
});

describe('chooseRenderMode', () => {
  it('draws 3D only when the rule, the device and the viewer all allow it', () => {
    const base = {
      rule: '3d',
      reducedMotion: false,
      glUnavailable: false,
      prefer2d: false,
    } as const;
    expect(chooseRenderMode(base)).toStrictEqual({ mode: '3d', canDraw3d: true });
    expect(chooseRenderMode({ ...base, rule: '2d' })).toStrictEqual({
      mode: '2d',
      canDraw3d: false,
    });
    expect(chooseRenderMode({ ...base, reducedMotion: true }).canDraw3d).toBe(false);
    expect(chooseRenderMode({ ...base, glUnavailable: true }).mode).toBe('2d');
    // The viewer's choice keeps the toggle: they can come back.
    expect(chooseRenderMode({ ...base, prefer2d: true })).toStrictEqual({
      mode: '2d',
      canDraw3d: true,
    });
  });

  it('always answers one of the contract’s two modes', () => {
    for (const rule of RPS_RENDER_MODES) {
      for (const reducedMotion of [true, false]) {
        for (const glUnavailable of [true, false]) {
          for (const prefer2d of [true, false]) {
            const choice = chooseRenderMode({ rule, reducedMotion, glUnavailable, prefer2d });
            expect(RPS_RENDER_MODES).toContain(choice.mode);
            if (choice.mode === '3d') expect(choice.canDraw3d).toBe(true);
          }
        }
      }
    }
  });
});
