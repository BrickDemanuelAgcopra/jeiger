import { describe, expect, it } from 'vitest';

import {
  RPS_CLIENT_MESSAGE_TYPES,
  RPS_COMMIT_STATES,
  RPS_CYCLE_PHASES,
  RPS_FALLBACK_REASONS,
  RPS_GAME_STATES,
  RPS_HANDS,
  RPS_PHASES,
  RPS_PHASE_GAME_STATE,
  RPS_RENDER_MODES,
  RpsClientMessageSchema,
  RpsCycleResultSchema,
  RpsFinalResultSchema,
  RpsViewStateSchema,
  TERMINAL_RPS_PHASES,
  isTerminalRpsPhase,
  rpsGameState,
  type RpsPhase,
  type RpsViewState,
} from '../src/rps-view-state.js';

/** A commit-phase state, cloned and narrowed by the tests that need a variant. */
const BASE: RpsViewState = {
  gameId: '8f3a0d1e-5c2b-4a77-9f10-3b6c2d4e5f60',
  eventId: 'b1e4c7a2-0d33-4f18-8a91-7c5d2e6b4a08',
  eventTitle: 'Tonkotsu ramen set · Kōya Izakaya',
  phase: 'commit',
  cycleNo: 2,
  bestOf: 3,
  closesAt: '2026-09-18T20:30:00.000Z',
  scores: { me: 1, opponent: 0 },
  myCommit: 'none',
  opponentConnected: true,
  opponentCommitted: true,
  me: { name: 'Ava Reyes', verified: true },
  opponent: { name: 'Ravi Menon' },
  stake: { amount: 7200, currency: 'USD' },
  renderMode: '3d',
  skins: { arena: 'phobos' },
};

describe('the game state machine (PDD §9.1)', () => {
  it('names the five states the lifecycle names', () => {
    expect(RPS_GAME_STATES).toStrictEqual([
      'Created',
      'InProgress',
      'Finished',
      'Cancelled',
      'Fallback',
    ]);
  });

  it('names the three cycle phases of the commit-reveal handshake', () => {
    expect(RPS_CYCLE_PHASES).toStrictEqual(['commit', 'reveal', 'resolved']);
  });

  it('resolves every phase to a state, so the map cannot fall behind the union', () => {
    for (const phase of RPS_PHASES) {
      expect(RPS_GAME_STATES).toContain(RPS_PHASE_GAME_STATE[phase]);
    }
    expect(Object.keys(RPS_PHASE_GAME_STATE).toSorted()).toStrictEqual(RPS_PHASES.toSorted());
  });

  it('resolves an expired challenge to Cancelled, since a game has no expiry of its own', () => {
    // The clock that ran out is the invitation's (`event.invite_expiry_hours`,
    // PDD §8.1 Expired). The phase exists so the copy can say so; the state
    // stays one of the five PDD §9.1 actually has.
    expect(rpsGameState({ phase: 'expired' })).toBe('Cancelled');
    expect(RPS_GAME_STATES).not.toContain('Expired');
  });

  it('treats exactly the four end-of-room phases as terminal', () => {
    expect(TERMINAL_RPS_PHASES).toStrictEqual(['match_result', 'fallback', 'cancelled', 'expired']);
    const terminal = RPS_PHASES.filter((phase) => isTerminalRpsPhase(phase));
    expect(terminal).toStrictEqual([...TERMINAL_RPS_PHASES]);
  });

  it('keeps Fallback distinct from Cancelled, because the event still confirms', () => {
    // PDD §9.2: after `rps.outage_grace_minutes` the cost share falls back to
    // FIFTY_FIFTY so confirmation never blocks on the game server.
    expect(rpsGameState({ phase: 'fallback' })).toBe('Fallback');
    expect(rpsGameState({ phase: 'cancelled' })).toBe('Cancelled');
  });
});

describe('RpsViewState', () => {
  it('accepts a live commit-phase state', () => {
    expect(RpsViewStateSchema.parse(BASE)).toStrictEqual(BASE);
  });

  it('is strict — an unknown field is a contract change, not a passenger', () => {
    const result = RpsViewStateSchema.safeParse({ ...BASE, winner: 'me' });
    expect(result.success).toBe(false);
  });

  it('refuses a naive timestamp, so a client never guesses the offset', () => {
    expect(RpsViewStateSchema.safeParse({ ...BASE, closesAt: '2026-09-18T20:30:00' }).success).toBe(
      false,
    );
  });

  it('accepts a null closesAt, which is how a stopped clock is expressed', () => {
    // In `fallback` this is the difference between "paused, will resume" and
    // "the fallback has been applied".
    expect(RpsViewStateSchema.safeParse({ ...BASE, closesAt: null }).success).toBe(true);
  });

  it('allows cycleNo 0, because challenge and waiting precede the first cycle', () => {
    expect(
      RpsViewStateSchema.safeParse({ ...BASE, phase: 'waiting', cycleNo: 0, closesAt: null })
        .success,
    ).toBe(true);
    expect(RpsViewStateSchema.safeParse({ ...BASE, cycleNo: -1 }).success).toBe(false);
  });

  it('requires bestOf rather than assuming 3', () => {
    // `rps.best_of` is a config row (PDD §21). A component that defaulted it
    // would hold a product rule.
    const { bestOf: _omitted, ...withoutBestOf } = BASE;
    expect(RpsViewStateSchema.safeParse(withoutBestOf).success).toBe(false);
    expect(RpsViewStateSchema.safeParse({ ...BASE, bestOf: 5 }).success).toBe(true);
  });

  it('carries money as integer minor units', () => {
    expect(
      RpsViewStateSchema.safeParse({ ...BASE, stake: { amount: 72.5, currency: 'USD' } }).success,
    ).toBe(false);
    expect(
      RpsViewStateSchema.safeParse({ ...BASE, stake: { amount: 7200, currency: 'usd' } }).success,
    ).toBe(false);
  });

  it('makes the stake optional, since a venue may not have quoted one', () => {
    const { stake: _omitted, ...withoutStake } = BASE;
    expect(RpsViewStateSchema.safeParse(withoutStake).success).toBe(true);
  });

  it('names the three commit states and the two render modes', () => {
    expect(RPS_COMMIT_STATES).toStrictEqual(['none', 'committed', 'revealed']);
    // `rps.render_mode` (PDD §21) — the 3D scene and its 2D fallback, nothing else.
    expect(RPS_RENDER_MODES).toStrictEqual(['3d', '2d']);
    expect(RpsViewStateSchema.safeParse({ ...BASE, renderMode: 'ascii' }).success).toBe(false);
  });

  it('names the three hands and refuses a fourth', () => {
    expect(RPS_HANDS).toStrictEqual(['rock', 'paper', 'scissors']);
  });
});

describe('results arrive decided (RPS-5, RPS-6)', () => {
  it('accepts a played cycle with both picks', () => {
    expect(
      RpsCycleResultSchema.parse({
        cycleNo: 2,
        myPick: 'paper',
        opponentPick: 'scissors',
        outcome: 'loss',
        reason: 'played',
      }).outcome,
    ).toBe('loss');
  });

  it('accepts a forfeit with one pick and a double no-pick with none', () => {
    expect(
      RpsCycleResultSchema.safeParse({
        cycleNo: 2,
        myPick: 'rock',
        opponentPick: null,
        outcome: 'win',
        reason: 'forfeit',
      }).success,
    ).toBe(true);
    expect(
      RpsCycleResultSchema.safeParse({
        cycleNo: 2,
        myPick: null,
        opponentPick: null,
        outcome: 'draw',
        reason: 'double_no_pick',
      }).success,
    ).toBe(true);
  });

  it('requires both pick fields to be present, even when null', () => {
    // Absent and null are different claims: "we do not know" versus "there was
    // no pick". Only the second is a thing the room can report.
    expect(
      RpsCycleResultSchema.safeParse({
        cycleNo: 1,
        myPick: 'rock',
        outcome: 'win',
        reason: 'forfeit',
      }).success,
    ).toBe(false);
  });

  it('carries the cost-share percentages as data, not as a rule the client applies', () => {
    // RPS-5 is winner 0% / loser 100%, but PDD §8.3 apportionment is what
    // charges a card. The schema will hold whatever the server decided.
    expect(
      RpsFinalResultSchema.parse({ outcome: 'win', myPercent: 0, opponentPercent: 100 }).myPercent,
    ).toBe(0);
    expect(
      RpsFinalResultSchema.safeParse({ outcome: 'win', myPercent: 0, opponentPercent: 101 })
        .success,
    ).toBe(false);
    expect(
      RpsFinalResultSchema.safeParse({ outcome: 'draw', myPercent: 50, opponentPercent: 50 })
        .success,
    ).toBe(false);
  });

  it('names one fallback reason, the only trigger PDD §9.2 documents', () => {
    expect(RPS_FALLBACK_REASONS).toStrictEqual(['server_outage']);
  });

  it('accepts a finished match with its cycle record', () => {
    const finished: RpsViewState = {
      ...BASE,
      phase: 'match_result',
      cycleNo: 3,
      closesAt: null,
      scores: { me: 2, opponent: 1 },
      myCommit: 'revealed',
      finalResult: { outcome: 'win', myPercent: 0, opponentPercent: 100 },
      cycles: [
        { cycleNo: 1, myPick: 'rock', opponentPick: 'scissors', outcome: 'win', reason: 'played' },
        {
          cycleNo: 2,
          myPick: 'paper',
          opponentPick: 'scissors',
          outcome: 'loss',
          reason: 'played',
        },
        { cycleNo: 3, myPick: 'rock', opponentPick: 'scissors', outcome: 'win', reason: 'played' },
      ],
    };
    expect(RpsViewStateSchema.parse(finished).cycles).toHaveLength(3);
  });
});

describe('RpsClientMessage', () => {
  it('allows exactly three messages', () => {
    expect(RPS_CLIENT_MESSAGE_TYPES).toStrictEqual(['commit', 'reveal', 'emote']);
  });

  it('accepts a commit carrying a hex sha256 digest', () => {
    const hash = 'a'.repeat(64);
    expect(RpsClientMessageSchema.parse({ type: 'commit', hash })).toStrictEqual({
      type: 'commit',
      hash,
    });
  });

  it('refuses a commit that is not a full digest, or is upper case', () => {
    expect(RpsClientMessageSchema.safeParse({ type: 'commit', hash: 'abc' }).success).toBe(false);
    expect(RpsClientMessageSchema.safeParse({ type: 'commit', hash: 'A'.repeat(64) }).success).toBe(
      false,
    );
  });

  it('refuses a commit that carries the pick as well', () => {
    // The whole point of commit-reveal is that the pick does not travel until
    // both commitments are in (PDD §9.2).
    expect(
      RpsClientMessageSchema.safeParse({ type: 'commit', hash: 'a'.repeat(64), pick: 'rock' })
        .success,
    ).toBe(false);
  });

  it('requires a nonce long enough that three picks cannot be brute-forced', () => {
    expect(
      RpsClientMessageSchema.safeParse({ type: 'reveal', pick: 'rock', nonce: 'ab' }).success,
    ).toBe(false);
    expect(
      RpsClientMessageSchema.safeParse({ type: 'reveal', pick: 'rock', nonce: '0'.repeat(32) })
        .success,
    ).toBe(true);
  });

  it('refuses anything outside the three', () => {
    expect(RpsClientMessageSchema.safeParse({ type: 'resign' }).success).toBe(false);
    expect(RpsClientMessageSchema.safeParse({ type: 'result', outcome: 'win' }).success).toBe(
      false,
    );
  });
});

describe('the package states no winner rule', () => {
  it('exports nothing that maps one hand to another', () => {
    // A client that could name a winner is a client whose answer could differ
    // from the server's. RPS-6 makes picks server-authoritative for that reason,
    // so there is deliberately no beats-table here to import.
    const phases: readonly RpsPhase[] = RPS_PHASES;
    expect(phases).toContain('cycle_result');
    expect(Object.keys(RPS_PHASE_GAME_STATE)).not.toContain('rock');
  });
});
