import { describe, expect, it } from 'vitest';

import { gameRatingInputOf } from '../src/event-game-results.js';

/** TASK-262b (`EVT-24`, q1486): what the rating takes from a confirmed game result. */
const A = '0b1c2d3e-4f50-4617-8829-3a4b5c6d7e80';
const B = '1c2d3e4f-5061-4728-893a-4b5c6d7e8f90';
const side = (userIds: string[]) => ({ label: 'x', userIds });

describe('gameRatingInputOf', () => {
  it('rates the higher score the winner, and the lower in golf', () => {
    expect(
      gameRatingInputOf('pickleball', { sides: [side([A]), side([B])], score: [11, 7] }),
    ).toMatchObject({ sport: 'pickleball', winner: 'a' });
    expect(
      gameRatingInputOf('golf', { sides: [side([A]), side([B])], score: [72, 80] }),
    ).toMatchObject({ winner: 'a' });
    expect(
      gameRatingInputOf('bowling', { sides: [side([A]), side([B])], score: [150, 190] }),
    ).toMatchObject({ winner: 'b' });
  });

  it('rates nothing it cannot', () => {
    const ok: Parameters<typeof gameRatingInputOf>[1] = {
      sides: [side([A]), side([B])],
      score: [11, 7],
    };
    expect(gameRatingInputOf('padel', ok)).toBeNull();
    expect(gameRatingInputOf('pickleball', { ...ok, score: [9, 9] })).toBeNull();
    expect(gameRatingInputOf('pickleball', { ...ok, sides: [side([]), side([B])] })).toBeNull();
    expect(gameRatingInputOf('pickleball', { ...ok, sides: [side([A]), side([A, B])] })).toBeNull();
  });
});
