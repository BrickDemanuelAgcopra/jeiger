/**
 * The room's wire contract (`RPS-2`, `RPS-6`; P59).
 *
 * Two properties matter more than the shapes: the view the room is handed can
 * never carry a commit hash or a pick from an open cycle, and the phase the
 * room shows is a function of that view alone.
 */

import { describe, expect, it } from 'vitest';

import {
  RPS_BANTER_HARD_MAX,
  RPS_GAME_STATES,
  RPS_ROOM_CLIENT_MESSAGES,
  RPS_ROOM_ROUTING_PARAM,
  RPS_ROOM_TOKEN_AUDIENCE,
  RPS_ROOM_TOKEN_TYPE,
  RpsRoomEmoteSchema,
  RpsRoomNudgeSchema,
  RpsRoomResolvedCycleSchema,
  RpsRoomViewSchema,
  rpsRoomPhase,
  type RpsRoomView,
} from '../src/index.js';

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const EVENT = '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10';

function view(overrides: Partial<RpsRoomView> = {}): RpsRoomView {
  return {
    gameId: GAME,
    eventId: EVENT,
    state: 'InProgress',
    bestOf: 3,
    score: { challenger: 0, challengee: 0 },
    openCycle: {
      cycleNo: 1,
      opensAt: '2026-09-17T10:00:00.000Z',
      closesAt: '2026-09-17T10:30:00.000Z',
      challenger: { committed: false, revealed: false },
      challengee: { committed: false, revealed: false },
    },
    cycles: [],
    winner: null,
    forfeitedBy: null,
    fallbackReason: null,
    decidedAt: null,
    ...overrides,
  };
}

describe('RpsRoomViewSchema', () => {
  it('accepts a well-formed view', () => {
    expect(RpsRoomViewSchema.parse(view())).toEqual(view());
  });

  it('refuses a commit hash or a pick on the open cycle', () => {
    const open = view().openCycle;
    expect(
      RpsRoomViewSchema.safeParse(
        view({
          openCycle: {
            ...open!,
            challenger: { committed: true, revealed: false, commit: 'a'.repeat(64) } as never,
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      RpsRoomViewSchema.safeParse(
        view({ openCycle: { ...open!, challengerPick: 'rock' } as never }),
      ).success,
    ).toBe(false);
  });

  it('carries picks of resolved cycles only', () => {
    const decided = view({
      cycles: [
        {
          cycleNo: 1,
          challengerPick: 'rock',
          challengeePick: 'scissors',
          kind: 'played',
          reason: 'played',
          winner: 'challenger',
          resolvedAt: '2026-09-17T10:05:00.000Z',
          banter: null,
        },
      ],
    });
    expect(RpsRoomViewSchema.parse(decided).cycles[0]?.winner).toBe('challenger');
  });

  /*
   * P84c. This object is two things at once: the API's response, and the
   * payload of the room's `cycle_resolved` **message**. A client one release
   * ahead of a room parses the second, and on a `.strict()` schema a missing
   * field fails the *whole* parse — so the resolution sheet would stop
   * appearing for the length of a rolling deploy, over a line of decoration.
   */
  it('reads a resolved cycle with no banter at all as having none', () => {
    const decided = view({
      cycles: [
        {
          cycleNo: 1,
          challengerPick: 'rock',
          challengeePick: 'scissors',
          kind: 'played',
          reason: 'played',
          winner: 'challenger',
          resolvedAt: '2026-09-17T10:05:00.000Z',
        } as never,
      ],
    });

    const parsed = RpsRoomResolvedCycleSchema.parse(decided.cycles[0]);
    expect(parsed.banter).toBeNull();
    expect(RpsRoomViewSchema.parse(decided).cycles[0]?.banter).toBeNull();
  });

  it('still refuses a banter line longer than the hard maximum', () => {
    expect(
      RpsRoomResolvedCycleSchema.safeParse({
        cycleNo: 1,
        challengerPick: 'rock',
        challengeePick: 'scissors',
        kind: 'played',
        reason: 'played',
        winner: 'challenger',
        resolvedAt: '2026-09-17T10:05:00.000Z',
        banter: 'x'.repeat(RPS_BANTER_HARD_MAX + 1),
      }).success,
    ).toBe(false);
  });
});

const seat = (committed: boolean) => ({ committed, revealed: false });

describe('rpsRoomPhase', () => {
  it('is resolved for every terminal state and nothing else', () => {
    for (const state of RPS_GAME_STATES) {
      const terminal = state === 'Finished' || state === 'Cancelled' || state === 'Fallback';
      expect(rpsRoomPhase({ state, openCycle: null }) === 'resolved').toBe(terminal);
    }
  });

  it('is reveal only when both seats have committed', () => {
    const open = view().openCycle!;
    for (const a of [false, true]) {
      for (const b of [false, true]) {
        const phase = rpsRoomPhase({
          state: 'InProgress',
          openCycle: { ...open, challenger: seat(a), challengee: seat(b) },
        });
        expect(phase).toBe(a && b ? 'reveal' : 'commit');
      }
    }
  });

  it('is commit before the first window opens', () => {
    expect(rpsRoomPhase({ state: 'Created', openCycle: null })).toBe('commit');
  });
});

describe('client messages', () => {
  it('a nudge carries a cycle number and nothing else — no pick, no nonce, no hash', () => {
    expect(RpsRoomNudgeSchema.safeParse({ cycleNo: 2 }).success).toBe(true);
    expect(RpsRoomNudgeSchema.safeParse({ cycleNo: 2, pick: 'rock' }).success).toBe(false);
    expect(RpsRoomNudgeSchema.safeParse({ cycleNo: 2, hash: 'a'.repeat(64) }).success).toBe(false);
    expect(RpsRoomNudgeSchema.safeParse({ cycleNo: -1 }).success).toBe(false);
  });

  it('an emote is an id, never text — the room is not a chat channel', () => {
    expect(RpsRoomEmoteSchema.safeParse({ emote: 'wave' }).success).toBe(true);
    expect(RpsRoomEmoteSchema.safeParse({ emote: 'thumbs_up_2' }).success).toBe(true);
    for (const emote of ['', 'x'.repeat(33), 'call me 555-0100', 'Wave', 'https://x.test', '👋']) {
      expect(RpsRoomEmoteSchema.safeParse({ emote }).success, emote).toBe(false);
    }
  });

  it('names exactly the three messages P12b designed', () => {
    expect(RPS_ROOM_CLIENT_MESSAGES).toEqual(['commit', 'reveal', 'emote']);
  });
});

describe('names shared with apps/api, apps/game and the ingress', () => {
  it('are stable', () => {
    expect(RPS_ROOM_ROUTING_PARAM).toBe('game');
    expect(RPS_ROOM_TOKEN_AUDIENCE).toBe('rps-room');
    expect(RPS_ROOM_TOKEN_TYPE).toBe('rps-room+jwt');
  });
});
