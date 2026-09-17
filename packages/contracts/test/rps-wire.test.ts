/**
 * The player-facing wire (`RPS-2`, `RPS-6`; P62 · TASK-062).
 *
 * Two properties: every shape a client parses is closed, so a field the API
 * adds is a visible failure rather than a silently drawn arena; and the room
 * snapshot turns the wire's `''` into `null` exactly where `rps-state.ts` says
 * an absent value is written that way.
 */

import { describe, expect, it } from 'vitest';

import {
  CommitAcceptedSchema,
  GameViewSchema,
  RevealAcceptedSchema,
  RoomTokenSchema,
  RpsClientMessageSchema,
  RpsClientRulesSchema,
  RpsEmoteIdSchema,
  RpsRoomEmoteRelaySchema,
  RpsRoomEmoteSchema,
  RpsRoomFallbackMessageSchema,
  RpsRoomMatchDecidedSchema,
  RpsRoomStateSnapshotSchema,
  type GameView,
} from '../src/index.js';

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const EVENT = '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10';

const RULES = { renderMode: '3d', reminders: [10, 1], outageGraceMinutes: 60 } as const;

function gameView(overrides: Partial<GameView> = {}): GameView {
  return {
    id: GAME,
    eventId: EVENT,
    state: 'InProgress',
    seat: 'challenger',
    bestOf: 3,
    myScore: 1,
    opponentScore: 0,
    currentCycle: {
      cycleNo: 2,
      opensAt: '2026-09-17T10:00:00.000Z',
      closesAt: '2026-09-17T10:30:00.000Z',
      committed: true,
      revealed: false,
    },
    rules: RULES,
    ...overrides,
  };
}

describe('GameViewSchema — GET /games/:gameId', () => {
  it('parses a game in progress and a decided one', () => {
    expect(GameViewSchema.parse(gameView())).toStrictEqual(gameView());
    const decided = gameView({ state: 'Finished', outcome: 'loss', currentCycle: undefined });
    expect(GameViewSchema.safeParse(decided).success).toBe(true);
  });

  it('is closed: an unexpected field fails the parse', () => {
    expect(GameViewSchema.safeParse({ ...gameView(), commit: 'a'.repeat(64) }).success).toBe(
      false,
    );
  });

  it('requires the rules the client renders by', () => {
    const { rules: _rules, ...withoutRules } = gameView();
    expect(GameViewSchema.safeParse(withoutRules).success).toBe(false);
    expect(RpsClientRulesSchema.safeParse({ ...RULES, renderMode: 'vr' }).success).toBe(false);
    expect(RpsClientRulesSchema.safeParse({ ...RULES, reminders: [0] }).success).toBe(false);
  });
});

describe('the move answers and the room token', () => {
  it('parse what P58 returns and nothing more', () => {
    expect(CommitAcceptedSchema.parse({ cycleNo: 1, bothCommitted: false })).toStrictEqual({
      cycleNo: 1,
      bothCommitted: false,
    });
    expect(RevealAcceptedSchema.parse({ cycleNo: 1, resolved: true })).toStrictEqual({
      cycleNo: 1,
      resolved: true,
    });
    expect(
      RoomTokenSchema.safeParse({
        token: 'eyJ.abc.def',
        expiresAt: '2026-09-17T10:05:00.000Z',
        url: 'ws://colyseus.jeiger.svc:2567',
      }).success,
    ).toBe(true);
    expect(RoomTokenSchema.safeParse({ token: '', expiresAt: 'soon', url: '' }).success).toBe(
      false,
    );
    expect(
      CommitAcceptedSchema.safeParse({ cycleNo: 1, bothCommitted: false, commit: 'x' }).success,
    ).toBe(false);
  });
});

describe('RpsRoomStateSnapshotSchema — the room as a client reads it', () => {
  const seat = { connected: true, committed: false, revealed: false, arenaSkin: 'default' };
  const snapshot = {
    gameId: GAME,
    gameState: 'InProgress',
    phase: 'commit',
    cycleNo: 2,
    bestOf: 3,
    opensAt: '2026-09-17T10:00:00.000Z',
    closesAt: '2026-09-17T10:30:00.000Z',
    challengerScore: 1,
    challengeeScore: 0,
    challenger: { ...seat, committed: true },
    challengee: { ...seat, connected: false },
    cycles: [
      {
        cycleNo: 1,
        challengerPick: 'rock',
        challengeePick: 'scissors',
        kind: 'played',
        reason: 'played',
        winner: 'challenger',
        resolvedAt: '2026-09-17T09:59:00.000Z',
      },
    ],
    winner: '',
    forfeitedBy: '',
    fallbackReason: '',
    syncedAt: '2026-09-17T10:00:01.000Z',
  };

  it("turns the wire's '' into null where rps-state.ts writes an absent value that way", () => {
    const parsed = RpsRoomStateSnapshotSchema.parse(snapshot);
    expect(parsed.winner).toBeNull();
    expect(parsed.forfeitedBy).toBeNull();
    expect(parsed.fallbackReason).toBeNull();
    expect(parsed.gameState).toBe('InProgress');
    expect(parsed.cycles[0]?.winner).toBe('challenger');
  });

  it('reads a room before its first sync', () => {
    const parsed = RpsRoomStateSnapshotSchema.parse({
      ...snapshot,
      gameState: '',
      cycleNo: 0,
      bestOf: 0,
      opensAt: '',
      closesAt: '',
      cycles: [],
      syncedAt: '',
    });
    expect(parsed.gameState).toBeNull();
    expect(parsed.opensAt).toBeNull();
    expect(parsed.closesAt).toBeNull();
  });

  it('refuses a pick, a seat or a state the catalogue does not name', () => {
    expect(
      RpsRoomStateSnapshotSchema.safeParse({
        ...snapshot,
        cycles: [{ ...snapshot.cycles[0], challengerPick: 'lizard' }],
      }).success,
    ).toBe(false);
    expect(RpsRoomStateSnapshotSchema.safeParse({ ...snapshot, winner: 'me' }).success).toBe(
      false,
    );
    expect(RpsRoomStateSnapshotSchema.safeParse({ ...snapshot, gameState: 'Won' }).success).toBe(
      false,
    );
  });

  it('strips a decoder detail rather than refusing the whole snapshot', () => {
    const parsed = RpsRoomStateSnapshotSchema.parse({ ...snapshot, $changes: {} });
    expect('$changes' in parsed).toBe(false);
  });
});

describe('what the room broadcasts', () => {
  it('parses the three decided-shape messages', () => {
    expect(RpsRoomMatchDecidedSchema.parse({ winner: 'challengee', forfeitedBy: null })).toEqual({
      winner: 'challengee',
      forfeitedBy: null,
    });
    expect(RpsRoomFallbackMessageSchema.parse({ reason: null })).toEqual({ reason: null });
    expect(RpsRoomFallbackMessageSchema.parse({ reason: 'server_outage' })).toEqual({
      reason: 'server_outage',
    });
    expect(RpsRoomEmoteRelaySchema.parse({ seat: 'challenger', emote: 'wave' })).toEqual({
      seat: 'challenger',
      emote: 'wave',
    });
  });
});

describe('an emote is an id on both sides (PRD §12 q340)', () => {
  it('the component contract and the room contract are one rule', () => {
    for (const emote of ['wave', 'gg', 'a', 'x'.repeat(32), 'nice_one_2']) {
      expect(RpsEmoteIdSchema.safeParse(emote).success).toBe(true);
      expect(RpsClientMessageSchema.safeParse({ type: 'emote', emote }).success).toBe(true);
      expect(RpsRoomEmoteSchema.safeParse({ emote }).success).toBe(true);
    }
    for (const emote of ['', 'call me on 555 0100', 'Wave', 'x'.repeat(33), 'gg!']) {
      expect(RpsClientMessageSchema.safeParse({ type: 'emote', emote }).success).toBe(false);
      expect(RpsRoomEmoteSchema.safeParse({ emote }).success).toBe(false);
    }
  });
});
