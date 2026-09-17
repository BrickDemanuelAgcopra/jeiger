/**
 * The RPS rules (`RPS-3`, `RPS-5`, `RPS-6`; PDD §9.1, §9.2).
 *
 * Two of the task's acceptance criteria are discharged here, and both are
 * swept rather than sampled: **every transition** of the game machine over
 * every state, and **every forfeit permutation** — which is the cross product
 * of who picked (both, challenger only, challengee only, neither) with the
 * three `rps.double_no_pick` policies, plus the replay budget on each side of
 * its boundary.
 */

import { describe, expect, it } from 'vitest';

import {
  beats,
  cycleResultFor,
  EMPTY_RPS_SCORE,
  isReplayed,
  isTerminalRpsGameState,
  matchWinner,
  nextRpsGameState,
  otherSeat,
  resolveCycle,
  RPS_DOUBLE_NO_PICK_POLICIES,
  RPS_DOUBLE_NO_PICK_REPLAY_BUDGET,
  RPS_GAME_STATES,
  RPS_GAME_TRIGGER_RULES,
  RPS_GAME_TRIGGERS,
  RPS_HANDS,
  RPS_LOSER_PERCENT,
  RPS_SEATS,
  RPS_WINNER_PERCENT,
  scoreAfter,
  winsNeeded,
  type RpsCycleResolution,
  type RpsDoubleNoPickPolicy,
  type RpsHandKind,
  type RpsSeat,
} from '../src/index.js';
import { rpsCommitHash, verifyRpsReveal } from '../src/rps-crypto.js';

const NONCE = 'a'.repeat(64);

describe('the game machine — every (state × trigger), PDD §9.1', () => {
  it('covers all 20 pairs, six of them allowed', () => {
    const allowed: string[] = [];
    const refused: string[] = [];

    for (const state of RPS_GAME_STATES) {
      for (const trigger of RPS_GAME_TRIGGERS) {
        const next = nextRpsGameState(state, trigger);
        (next === null ? refused : allowed).push(`${state}+${trigger}`);
      }
    }

    // Five states times four triggers, and the split is stated rather than counted.
    expect(allowed.length + refused.length).toBe(RPS_GAME_STATES.length * RPS_GAME_TRIGGERS.length);
    expect(allowed.toSorted()).toEqual([
      'Created+cancel',
      'Created+fall_back',
      'Created+start',
      'InProgress+cancel',
      'InProgress+decide',
      'InProgress+fall_back',
    ]);
    expect(refused).toHaveLength(14);
  });

  it('leaves Finished, Cancelled and Fallback with no way out', () => {
    for (const state of ['Finished', 'Cancelled', 'Fallback'] as const) {
      expect(isTerminalRpsGameState(state)).toBe(true);
      for (const trigger of RPS_GAME_TRIGGERS) {
        expect(nextRpsGameState(state, trigger), `${state}+${trigger}`).toBeNull();
      }
    }
  });

  it('will not un-fall-back or re-decide: a second answer would be a second bill', () => {
    expect(nextRpsGameState('Fallback', 'decide')).toBeNull();
    expect(nextRpsGameState('Fallback', 'start')).toBeNull();
    expect(nextRpsGameState('Finished', 'fall_back')).toBeNull();
  });

  it('only starts from Created, and only decides from InProgress', () => {
    expect(nextRpsGameState('Created', 'start')).toBe('InProgress');
    expect(nextRpsGameState('InProgress', 'start')).toBeNull();
    expect(nextRpsGameState('InProgress', 'decide')).toBe('Finished');
    expect(nextRpsGameState('Created', 'decide')).toBeNull();
  });

  it('every rule lands on a real state and leaves from real ones', () => {
    for (const trigger of RPS_GAME_TRIGGERS) {
      const rule = RPS_GAME_TRIGGER_RULES[trigger];
      expect(RPS_GAME_STATES).toContain(rule.to);
      expect(rule.from.length).toBeGreaterThan(0);
      for (const from of rule.from) expect(RPS_GAME_STATES).toContain(from);
    }
  });
});

describe('the hands', () => {
  it('is irreflexive: a hand never beats itself', () => {
    for (const hand of RPS_HANDS) expect(beats(hand, hand)).toBe(false);
  });

  it('is antisymmetric, and exactly one of each unordered pair wins', () => {
    for (const a of RPS_HANDS) {
      for (const b of RPS_HANDS) {
        if (a === b) continue;
        expect(beats(a, b) !== beats(b, a)).toBe(true);
      }
    }
  });

  it('is the cycle everybody already knows', () => {
    expect(beats('rock', 'scissors')).toBe(true);
    expect(beats('paper', 'rock')).toBe(true);
    expect(beats('scissors', 'paper')).toBe(true);
  });

  it('gives every hand exactly one it beats and one it loses to', () => {
    for (const hand of RPS_HANDS) {
      expect(RPS_HANDS.filter((other) => beats(hand, other))).toHaveLength(1);
      expect(RPS_HANDS.filter((other) => beats(other, hand))).toHaveLength(1);
    }
  });
});

describe('commit-reveal (PDD §9.2, RPS-6)', () => {
  it('a reveal of what was committed verifies', () => {
    for (const pick of RPS_HANDS) {
      expect(verifyRpsReveal({ commit: rpsCommitHash(pick, NONCE), pick, nonce: NONCE })).toBe(
        true,
      );
    }
  });

  it('REJECTS A FORGED REVEAL — a different pick against the same commit', () => {
    const commit = rpsCommitHash('rock', NONCE);
    for (const pick of ['paper', 'scissors'] as const) {
      expect(verifyRpsReveal({ commit, pick, nonce: NONCE })).toBe(false);
    }
  });

  it('rejects the right pick with the wrong nonce', () => {
    const commit = rpsCommitHash('rock', NONCE);
    expect(verifyRpsReveal({ commit, pick: 'rock', nonce: 'b'.repeat(64) })).toBe(false);
  });

  it('rejects a commit that is not a digest at all, rather than throwing', () => {
    for (const commit of ['', 'not-a-hash', 'A'.repeat(64), '0'.repeat(63)]) {
      expect(verifyRpsReveal({ commit, pick: 'rock', nonce: NONCE })).toBe(false);
    }
  });

  it('rejects a nonce outside what the client schema allows', () => {
    const short = 'ab';
    expect(
      verifyRpsReveal({ commit: rpsCommitHash('rock', short), pick: 'rock', nonce: short }),
    ).toBe(false);
  });

  it('no two (pick, nonce) pairs share a hash — the concatenation is unambiguous', () => {
    const seen = new Map<string, string>();
    for (const pick of RPS_HANDS) {
      for (const nonce of ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(32)]) {
        const hash = rpsCommitHash(pick, nonce);
        expect(seen.has(hash), `${pick}/${nonce} collided`).toBe(false);
        seen.set(hash, `${pick}/${nonce}`);
      }
    }
  });
});

/**
 * The acceptance criterion's "every forfeit permutation": four pick
 * combinations × three policies, and the replay budget on both sides.
 */
describe('resolving a cycle — every permutation (PDD §9.1)', () => {
  const both = { challenger: 'rock', challengee: 'scissors' } as const;

  const table: ReadonlyArray<{
    readonly name: string;
    readonly challenger: RpsHandKind | null;
    readonly challengee: RpsHandKind | null;
    readonly policy: RpsDoubleNoPickPolicy;
    readonly doubleNoPicksSoFar: number;
    readonly expected: RpsCycleResolution;
  }> = [
    {
      name: 'both pick, challenger wins',
      ...both,
      policy: 'replay',
      doubleNoPicksSoFar: 0,
      expected: { kind: 'played', winner: 'challenger', reason: 'played' },
    },
    {
      name: 'both pick, challengee wins',
      challenger: 'scissors',
      challengee: 'rock',
      policy: 'replay',
      doubleNoPicksSoFar: 0,
      expected: { kind: 'played', winner: 'challengee', reason: 'played' },
    },
    {
      name: 'both pick the same — a draw, which replays',
      challenger: 'paper',
      challengee: 'paper',
      policy: 'replay',
      doubleNoPicksSoFar: 0,
      expected: { kind: 'played', winner: null, reason: 'played' },
    },
    {
      name: 'only the challenger picks — the cycle forfeits to them',
      challenger: 'rock',
      challengee: null,
      policy: 'replay',
      doubleNoPicksSoFar: 0,
      expected: { kind: 'forfeit', winner: 'challenger', reason: 'forfeit' },
    },
    {
      name: 'only the challengee picks — the cycle forfeits to them',
      challenger: null,
      challengee: 'rock',
      policy: 'replay',
      doubleNoPicksSoFar: 0,
      expected: { kind: 'forfeit', winner: 'challengee', reason: 'forfeit' },
    },
    {
      name: 'neither picks, policy replay, budget unspent — replay',
      challenger: null,
      challengee: null,
      policy: 'replay',
      doubleNoPicksSoFar: 0,
      expected: { kind: 'replay', reason: 'double_no_pick' },
    },
    {
      name: 'neither picks, policy replay, budget spent — cancel',
      challenger: null,
      challengee: null,
      policy: 'replay',
      doubleNoPicksSoFar: RPS_DOUBLE_NO_PICK_REPLAY_BUDGET,
      expected: { kind: 'cancel', reason: 'double_no_pick' },
    },
    {
      name: 'neither picks, policy cancel — cancel on the first one',
      challenger: null,
      challengee: null,
      policy: 'cancel',
      doubleNoPicksSoFar: 0,
      expected: { kind: 'cancel', reason: 'double_no_pick' },
    },
    {
      name: 'neither picks, policy challengee_wins — the MATCH forfeits',
      challenger: null,
      challengee: null,
      policy: 'challengee_wins',
      doubleNoPicksSoFar: 0,
      expected: { kind: 'match_forfeit', winner: 'challengee', reason: 'double_no_pick' },
    },
  ];

  it.each(table)('$name', ({ challenger, challengee, policy, doubleNoPicksSoFar, expected }) => {
    expect(resolveCycle({ challenger, challengee, policy, doubleNoPicksSoFar })).toEqual(expected);
  });

  it('covers every pick combination against every policy', () => {
    const picks: ReadonlyArray<readonly [RpsHandKind | null, RpsHandKind | null]> = [
      ['rock', 'scissors'],
      ['rock', null],
      [null, 'rock'],
      [null, null],
    ];
    for (const [challenger, challengee] of picks) {
      for (const policy of RPS_DOUBLE_NO_PICK_POLICIES) {
        const resolution = resolveCycle({
          challenger,
          challengee,
          policy,
          doubleNoPicksSoFar: 0,
        });
        expect(resolution.reason).toBeDefined();
        // Only a double no-pick may consult the policy at all.
        if (challenger !== null || challengee !== null) {
          expect(resolution.reason).not.toBe('double_no_pick');
        }
      }
    }
  });

  it('a played cycle and a forfeit ignore the policy entirely', () => {
    for (const policy of RPS_DOUBLE_NO_PICK_POLICIES) {
      expect(resolveCycle({ ...both, policy, doubleNoPicksSoFar: 99 })).toEqual({
        kind: 'played',
        winner: 'challenger',
        reason: 'played',
      });
      expect(
        resolveCycle({ challenger: 'rock', challengee: null, policy, doubleNoPicksSoFar: 99 }),
      ).toEqual({ kind: 'forfeit', winner: 'challenger', reason: 'forfeit' });
    }
  });

  it('knows which resolutions are played again', () => {
    expect(isReplayed({ kind: 'replay', reason: 'double_no_pick' })).toBe(true);
    expect(isReplayed({ kind: 'played', winner: null, reason: 'played' })).toBe(true);
    expect(isReplayed({ kind: 'played', winner: 'challenger', reason: 'played' })).toBe(false);
    expect(isReplayed({ kind: 'forfeit', winner: 'challengee', reason: 'forfeit' })).toBe(false);
    expect(isReplayed({ kind: 'cancel', reason: 'double_no_pick' })).toBe(false);
  });
});

describe('the score and the match', () => {
  it('a replayed cycle scores nothing for either side', () => {
    for (const resolution of [
      { kind: 'replay', reason: 'double_no_pick' },
      { kind: 'played', winner: null, reason: 'played' },
      { kind: 'cancel', reason: 'double_no_pick' },
    ] as const) {
      expect(scoreAfter(EMPTY_RPS_SCORE, resolution)).toEqual(EMPTY_RPS_SCORE);
    }
  });

  it('a win and a forfeit both score one', () => {
    expect(
      scoreAfter(EMPTY_RPS_SCORE, { kind: 'played', winner: 'challenger', reason: 'played' }),
    ).toEqual({ challenger: 1, challengee: 0 });
    expect(
      scoreAfter(EMPTY_RPS_SCORE, { kind: 'forfeit', winner: 'challengee', reason: 'forfeit' }),
    ).toEqual({ challenger: 0, challengee: 1 });
  });

  it('best-of-3 is won at two, best-of-5 at three', () => {
    expect(winsNeeded(3)).toBe(2);
    expect(winsNeeded(5)).toBe(3);
    expect(matchWinner({ challenger: 1, challengee: 1 }, 3)).toBeNull();
    expect(matchWinner({ challenger: 2, challengee: 1 }, 3)).toBe('challenger');
    expect(matchWinner({ challenger: 0, challengee: 2 }, 3)).toBe('challengee');
    expect(matchWinner({ challenger: 2, challengee: 2 }, 5)).toBeNull();
  });

  it('seats are opposites', () => {
    expect(otherSeat('challenger')).toBe('challengee');
    expect(otherSeat('challengee')).toBe('challenger');
    for (const seat of RPS_SEATS) expect(otherSeat(otherSeat(seat))).toBe(seat);
  });
});

describe('RPS-5 — what the winner and loser pay', () => {
  it('is 0 and 100, from the requirement rather than from a service', () => {
    expect(RPS_WINNER_PERCENT).toBe(0);
    expect(RPS_LOSER_PERCENT).toBe(100);
    expect(RPS_WINNER_PERCENT + RPS_LOSER_PERCENT).toBe(100);
  });
});

describe('projecting a decided cycle onto a viewer', () => {
  const cycle = {
    cycleNo: 2,
    challengerPick: 'rock' as RpsHandKind,
    challengeePick: 'scissors' as RpsHandKind,
    resolution: { kind: 'played', winner: 'challenger', reason: 'played' } as RpsCycleResolution,
  };

  it('shows each side its own hand and the right outcome', () => {
    expect(cycleResultFor('challenger', cycle)).toEqual({
      cycleNo: 2,
      myPick: 'rock',
      opponentPick: 'scissors',
      outcome: 'win',
      reason: 'played',
    });
    expect(cycleResultFor('challengee', cycle)).toEqual({
      cycleNo: 2,
      myPick: 'scissors',
      opponentPick: 'rock',
      outcome: 'loss',
      reason: 'played',
    });
  });

  it('a draw is a draw from both sides', () => {
    const drawn = {
      ...cycle,
      challengeePick: 'rock' as RpsHandKind,
      resolution: { kind: 'played', winner: null, reason: 'played' } as RpsCycleResolution,
    };
    for (const seat of RPS_SEATS) expect(cycleResultFor(seat, drawn).outcome).toBe('draw');
  });

  it('a forfeited cycle keeps the missing hand null rather than inventing one', () => {
    const forfeited = {
      cycleNo: 1,
      challengerPick: 'paper' as RpsHandKind,
      challengeePick: null,
      resolution: {
        kind: 'forfeit',
        winner: 'challenger',
        reason: 'forfeit',
      } as RpsCycleResolution,
    };
    expect(cycleResultFor('challengee', forfeited)).toEqual({
      cycleNo: 1,
      myPick: null,
      opponentPick: 'paper',
      outcome: 'loss',
      reason: 'forfeit',
    });
  });

  it('a double no-pick shows neither hand', () => {
    const neither = {
      cycleNo: 3,
      challengerPick: null,
      challengeePick: null,
      resolution: { kind: 'replay', reason: 'double_no_pick' } as RpsCycleResolution,
    };
    for (const seat of RPS_SEATS) {
      const result = cycleResultFor(seat, neither);
      expect(result.myPick).toBeNull();
      expect(result.opponentPick).toBeNull();
      expect(result.outcome).toBe('draw');
      expect(result.reason).toBe('double_no_pick');
    }
  });
});

/** Play a scripted sequence of cycles and report where it ended. */
function play(
  cycles: ReadonlyArray<readonly [RpsHandKind | null, RpsHandKind | null]>,
  bestOf = 3,
  policy: RpsDoubleNoPickPolicy = 'replay',
): { winner: RpsSeat | null; played: number; cancelled: boolean } {
  let score = EMPTY_RPS_SCORE;
  let doubleNoPicks = 0;
  let played = 0;

  for (const [challenger, challengee] of cycles) {
    played += 1;
    const resolution = resolveCycle({
      challenger,
      challengee,
      policy,
      doubleNoPicksSoFar: doubleNoPicks,
    });
    if (resolution.reason === 'double_no_pick') doubleNoPicks += 1;
    if (resolution.kind === 'cancel') return { winner: null, played, cancelled: true };
    if (resolution.kind === 'match_forfeit') {
      return { winner: resolution.winner, played, cancelled: false };
    }
    score = scoreAfter(score, resolution);
    const winner = matchWinner(score, bestOf);
    if (winner !== null) return { winner, played, cancelled: false };
  }
  return { winner: null, played, cancelled: false };
}

describe('a match played end to end', () => {
  it('two straight wins take a best-of-3 in two cycles', () => {
    expect(
      play([
        ['rock', 'scissors'],
        ['rock', 'scissors'],
      ]),
    ).toEqual({
      winner: 'challenger',
      played: 2,
      cancelled: false,
    });
  });

  it('a draw costs a cycle and no points', () => {
    expect(
      play([
        ['rock', 'rock'],
        ['rock', 'scissors'],
        ['paper', 'rock'],
      ]),
    ).toEqual({ winner: 'challenger', played: 3, cancelled: false });
  });

  it('two no-shows in a row cancel the match under the default policy', () => {
    expect(
      play([
        [null, null],
        [null, null],
      ]),
    ).toEqual({ winner: null, played: 2, cancelled: true });
  });

  it('a forfeit counts toward the match like a win', () => {
    expect(
      play([
        ['rock', null],
        [null, 'paper'],
        ['scissors', null],
      ]),
    ).toEqual({ winner: 'challenger', played: 3, cancelled: false });
  });

  it('challengee_wins ends it on the first double no-pick', () => {
    expect(play([[null, null]], 3, 'challengee_wins')).toEqual({
      winner: 'challengee',
      played: 1,
      cancelled: false,
    });
  });
});
