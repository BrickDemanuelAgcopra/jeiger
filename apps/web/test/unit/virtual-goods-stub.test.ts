/**
 * The catalogue stub P102 replaces (P62 · TASK-062; PDD §9.4).
 */

import { describe, expect, it } from 'vitest';
import { RpsRoomEmoteSchema } from '@jeiger/contracts';

import {
  ARENA_SKINS,
  arenaSkinOf,
  DEFAULT_ARENA_SKIN_ID,
  EMOTES,
  emoteOf,
} from '@/lib/game/virtual-goods-stub';

describe('the arena skins', () => {
  it('always include the default the room reports today (PRD §12 q337)', () => {
    expect(ARENA_SKINS[DEFAULT_ARENA_SKIN_ID]).toBeDefined();
    expect(arenaSkinOf(undefined).id).toBe(DEFAULT_ARENA_SKIN_ID);
    expect(arenaSkinOf(null).id).toBe(DEFAULT_ARENA_SKIN_ID);
    expect(arenaSkinOf('nope').id).toBe(DEFAULT_ARENA_SKIN_ID);
    expect(arenaSkinOf('phobos').id).toBe('phobos');
  });

  it('are colours only — nothing here changes a hand', () => {
    for (const skin of Object.values(ARENA_SKINS)) {
      for (const value of [skin.floor, skin.grid, skin.glow, skin.accent]) {
        expect(value).toMatch(/^#[0-9a-f]{6}$/u);
      }
    }
  });
});

describe('the emotes', () => {
  it('are ids the room relays (PRD §12 q340), and an unknown id renders nothing', () => {
    expect(EMOTES.length).toBeGreaterThan(0);
    for (const emote of EMOTES) {
      expect(RpsRoomEmoteSchema.safeParse({ emote: emote.id }).success).toBe(true);
      expect(emoteOf(emote.id)).toBe(emote);
    }
    expect(emoteOf('call me on 555 0100')).toBeUndefined();
  });
});
