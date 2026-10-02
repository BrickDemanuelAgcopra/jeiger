/**
 * The synced state — what both players' clients receive (P59, ADR-067).
 *
 * The property that matters most is negative: the schema has **no field** a
 * commit hash, a nonce, a user id or an open cycle's pick could go into, and a
 * view copied onto it carries none of them.
 */

import type { RpsRoomView } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  applyCosmetics,
  applyView,
  DEFAULT_ARENA_SKIN,
  RpsRoomState,
} from '../src/rooms/rps-state.js';

const T0 = '2026-09-17T10:00:00.000Z';

function view(overrides: Partial<RpsRoomView> = {}): RpsRoomView {
  return {
    gameId: '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11',
    eventId: '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10',
    state: 'InProgress',
    bestOf: 3,
    score: { challenger: 1, challengee: 0 },
    openCycle: {
      cycleNo: 2,
      opensAt: T0,
      closesAt: '2026-09-17T10:30:00.000Z',
      challenger: { committed: true, revealed: true },
      challengee: { committed: true, revealed: false },
    },
    cycles: [
      {
        cycleNo: 1,
        challengerPick: 'paper',
        challengeePick: 'rock',
        kind: 'played',
        reason: 'played',
        winner: 'challenger',
        resolvedAt: T0,
        banter: null,
      },
    ],
    winner: null,
    forfeitedBy: null,
    fallbackReason: null,
    decidedAt: null,
    ...overrides,
  };
}

/** Every key a client is sent, nested — collected from the encoded shape, not guessed. */
function keysOf(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysOf(item, into);
  else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      keysOf(child, into);
    }
  }
  return into;
}

describe('RpsRoomState', () => {
  it('copies the view: seat-named progress, scores, the open window', () => {
    const state = new RpsRoomState();
    applyView(state, view(), new Date(T0));

    expect(state.gameState).toBe('InProgress');
    expect(state.phase).toBe('reveal');
    expect(state.cycleNo).toBe(2);
    expect(state.closesAt).toBe('2026-09-17T10:30:00.000Z');
    expect([state.challengerScore, state.challengeeScore]).toEqual([1, 0]);
    expect([state.challenger.committed, state.challenger.revealed]).toEqual([true, true]);
    expect([state.challengee.committed, state.challengee.revealed]).toEqual([true, false]);
    expect(state.challenger.arenaSkin).toBe(DEFAULT_ARENA_SKIN);
    expect(
      state.cycles.map((cycle) => [cycle.challengerPick, cycle.challengeePick, cycle.winner]),
    ).toEqual([['paper', 'rock', 'challenger']]);
  });

  it('never carries anything that could leak a pick, a hash, a nonce or a person', () => {
    const state = new RpsRoomState();
    applyView(state, view(), new Date(T0));
    const wire = JSON.stringify(state.toJSON());

    // The open cycle's challenger has revealed — the room must not know what.
    expect(wire).not.toMatch(/[0-9a-f]{64}/u);
    expect(wire).not.toContain('eventId');
    expect(wire).not.toContain('5f2d0a44');
    for (const name of keysOf(state.toJSON())) {
      expect(name).not.toMatch(/commit(Hash)?$|nonce|userId|email|token/iu);
    }
  });

  it('appends cycles without rewriting, and leaves connection flags to the room', () => {
    const state = new RpsRoomState();
    state.challengee.connected = true;
    applyView(state, view(), new Date(T0));
    applyView(state, view(), new Date(T0));
    expect(state.cycles).toHaveLength(1);
    expect(state.challengee.connected).toBe(true);
  });

  it('copies each seat’s equipped cosmetics, absent ones as the empty string (P102a)', () => {
    const state = new RpsRoomState();
    expect(state.challenger).toMatchObject({ arenaSkin: DEFAULT_ARENA_SKIN, skin: '', badge: '' });
    applyCosmetics(state, {
      challenger: {
        arenaSkin: 'tycho',
        skin: 'ember',
        victoryAnimation: 'fireworks',
        badge: 'founder',
        emotes: ['wave'],
      },
      challengee: {
        arenaSkin: 'default',
        skin: null,
        victoryAnimation: null,
        badge: null,
        emotes: [],
      },
    });
    expect(state.challenger).toMatchObject({
      arenaSkin: 'tycho',
      skin: 'ember',
      victoryAnimation: 'fireworks',
      badge: 'founder',
    });
    expect(state.challengee).toMatchObject({
      arenaSkin: 'default',
      skin: '',
      victoryAnimation: '',
      badge: '',
    });
    // The emote list is the room's to enforce, never synced to the opponent.
    expect(Object.keys(state.challenger.toJSON())).not.toContain('emotes');
  });

  describe('the trash-talk line (P84c)', () => {
    const withBanter = (banter: string | null): RpsRoomView => {
      const [cycle] = view().cycles;
      if (cycle === undefined) throw new Error('the fixture has no resolved cycle');
      return view({ cycles: [{ ...cycle, banter }] });
    };

    it('copies it onto a cycle that arrives with one', () => {
      const state = new RpsRoomState();
      applyView(state, withBanter('Rock, meet paper.'), new Date(T0));

      expect(state.cycles[0]?.banter).toBe('Rock, meet paper.');
    });

    it('is the empty string when the view carries none', () => {
      const state = new RpsRoomState();
      applyView(state, view(), new Date(T0));

      // Not `undefined`: a field a client reads before its first patch should
      // read as "nothing" rather than as a runtime error in a 3D scene.
      expect(state.cycles[0]?.banter).toBe('');
    });

    it('fills in a line that arrives after the cycle did', () => {
      // The job writes it once the decision has committed, so the read that
      // first showed the cycle may not have had it.
      const state = new RpsRoomState();
      applyView(state, view(), new Date(T0));
      expect(state.cycles[0]?.banter).toBe('');

      applyView(state, withBanter('Two of three.'), new Date(T0));
      expect(state.cycles[0]?.banter).toBe('Two of three.');
      expect(state.cycles).toHaveLength(1);
    });

    it('never replaces a line already on screen, or takes one away', () => {
      const state = new RpsRoomState();
      applyView(state, withBanter('Two of three.'), new Date(T0));

      // A different line would be the room changing what two people already
      // read; `null` is what an operator switching the feature off looks like,
      // and that stops the *next* line rather than retracting this one.
      applyView(state, withBanter('Something else entirely.'), new Date(T0));
      expect(state.cycles[0]?.banter).toBe('Two of three.');

      applyView(state, withBanter(null), new Date(T0));
      expect(state.cycles[0]?.banter).toBe('Two of three.');
    });
  });

  it('clears the window once the match is over', () => {
    const state = new RpsRoomState();
    applyView(state, view(), new Date(T0));
    applyView(
      state,
      view({ state: 'Finished', openCycle: null, winner: 'challenger', decidedAt: T0 }),
      new Date(T0),
    );
    expect(state.phase).toBe('resolved');
    expect(state.closesAt).toBe('');
    expect(state.cycleNo).toBe(1);
    expect(state.challenger.committed).toBe(false);
    expect(state.winner).toBe('challenger');
  });
});
