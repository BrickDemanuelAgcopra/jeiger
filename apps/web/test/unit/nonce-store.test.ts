/**
 * The sealed pick between commit and reveal (P62 · TASK-062; PRD §12 q352).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  forgetAllSealed,
  forgetSealed,
  recallSealed,
  rememberSealed,
} from '@/lib/game/nonce-store';

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const SEALED = { pick: 'paper', nonce: 'c'.repeat(64) } as const;

describe('nonce-store', () => {
  beforeEach(() => {
    forgetAllSealed();
    window.sessionStorage.clear();
    window.localStorage.clear();
  });
  afterEach(() => forgetAllSealed());

  it('remembers a pick per game and cycle, and forgets it once revealed', () => {
    rememberSealed(GAME, 1, SEALED);
    expect(recallSealed(GAME, 1)).toStrictEqual(SEALED);
    expect(recallSealed(GAME, 2)).toBeUndefined();
    forgetSealed(GAME, 1);
    expect(recallSealed(GAME, 1)).toBeUndefined();
  });

  it('survives a reload through sessionStorage, and never touches localStorage', () => {
    rememberSealed(GAME, 3, SEALED);
    forgetAllSealed(); // the page reloaded: memory is gone
    expect(recallSealed(GAME, 3)).toStrictEqual(SEALED);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(1);
  });

  it('ignores a stored value that is not a sealed pick', () => {
    window.sessionStorage.setItem(`jeiger:rps:${GAME}:4`, JSON.stringify({ pick: 'lizard' }));
    expect(recallSealed(GAME, 4)).toBeUndefined();
    window.sessionStorage.setItem(`jeiger:rps:${GAME}:5`, 'not json');
    expect(recallSealed(GAME, 5)).toBeUndefined();
  });

  it('keeps the memory copy when storage throws', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      rememberSealed(GAME, 6, SEALED);
      expect(recallSealed(GAME, 6)).toStrictEqual(SEALED);
      forgetSealed(GAME, 6);
      expect(recallSealed(GAME, 6)).toBeUndefined();
    } finally {
      if (original !== undefined) Object.defineProperty(window, 'sessionStorage', original);
    }
  });
});
