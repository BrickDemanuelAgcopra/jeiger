import { describe, expect, it } from 'vitest';

import { gameVenueDefaults } from '../src/event-game-venue.js';
import type { GameDetails } from '../src/event-occasions.js';
import {
  venueDetailsProblems,
  VENUE_TYPE_SEED,
  VENUE_TYPE_SEED_GOLF_BOWLING,
} from '../src/venue-types.js';

/** TASK-264 (`EVT-24`, q1486): the booking step opens with the game's own units. */
const fieldsOf = (key: string) => {
  const seed = [...VENUE_TYPE_SEED, ...VENUE_TYPE_SEED_GOLF_BOWLING].find((t) => t.key === key);
  if (seed === undefined) throw new Error(key);
  return seed.eventFields;
};

const base = {
  playersMin: 2,
  playersMax: 8,
  skill: 'any',
  gender: 'any',
  waitlist: false,
  hostApproval: false,
} as const;

describe('gameVenueDefaults', () => {
  it('fills courts and doubles from a racket game', () => {
    const game = {
      ...base,
      sport: 'pickleball',
      racket: { format: 'round_robin', partner: 'rotate', courts: 2, ballsProvided: true },
    } as unknown as GameDetails;
    const fields = fieldsOf('pickleball-court');
    const out = gameVenueDefaults(game, fields);
    expect(out).toEqual({ courts: 2, play: 'doubles' });
    expect(venueDetailsProblems(fields, out).filter((p) => p.code !== 'required')).toEqual([]);
  });

  it('fills lanes, bowlers and shoes from a bowling night', () => {
    const game = {
      ...base,
      sport: 'bowling',
      bowling: { lanes: 2, perLane: 4, length: 'games', games: 3, shoes: true, format: 'standard' },
    } as unknown as GameDetails;
    expect(gameVenueDefaults(game, fieldsOf('bowling-center'))).toEqual({
      lanes: 2,
      bowlers: 8,
      shoe_rentals: 8,
    });
  });

  it('fills players and tee times for a round of golf', () => {
    const game = { ...base, sport: 'golf', playersMax: 6 } as unknown as GameDetails;
    expect(gameVenueDefaults(game, fieldsOf('golf-course'))).toMatchObject({
      players: 6,
      tee_times: 2,
    });
  });

  it('fills nothing a venue type does not ask for', () => {
    const game = { ...base, sport: 'golf' } as unknown as GameDetails;
    expect(gameVenueDefaults(game, fieldsOf('pickleball-court'))).toEqual({});
  });
});
