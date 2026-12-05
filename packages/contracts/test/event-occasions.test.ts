import { describe, expect, it } from 'vitest';

import {
  EventOccasionWriteSchema,
  GAME_SPORTS,
  OCCASION_CATEGORY_KINDS_DEFAULT,
  occasionsForVenue,
  sportFamilyOf,
  sportHintOf,
  venueKindOf,
  venueKindsFromSlugs,
} from '../src/event-occasions.js';

/** TASK-251 (PRD §12 q1479): which venues offer which entry, and what each form may hold. */

const party = {
  partyKind: 'birthday',
  waitlist: false,
  plusOnesPerGuest: 1,
  plusOneNamesRequired: false,
  guestApproval: false,
  allowMaybe: true,
  guestListVisibility: 'everyone',
  bringList: [],
  askDietary: true,
  payer: 'host',
  reminders: true,
} as const;

const game = {
  sport: 'pickleball',
  playersMin: 4,
  playersMax: 8,
  skill: 'intermediate',
  gender: 'any',
  waitlist: true,
  hostApproval: false,
  racket: { format: 'doubles', partner: 'rotate', courts: 2, ballsProvided: true },
} as const;

const pathsOf = (occasion: 'party' | 'game', details: object): string[] => {
  const result = EventOccasionWriteSchema.safeParse({ occasion, details });
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
};

describe('the venue entries', () => {
  it('offers a party at any venue and a game at a sports venue only (owner, 2026-12-01)', () => {
    expect(occasionsForVenue('hospitality')).toEqual(['party']);
    expect(occasionsForVenue('sport')).toEqual(['party', 'game']);
    expect(occasionsForVenue(null)).toEqual([]);
    expect(occasionsForVenue(undefined)).toEqual([]);
  });

  it('lets sport win, so a club with a function room still offers a game', () => {
    expect(venueKindOf(['hospitality', 'sport'])).toBe('sport');
    expect(venueKindOf(['hospitality'])).toBe('hospitality');
    expect(venueKindOf([])).toBeNull();
  });

  it('maps a business through its ancestors, never a bakery', () => {
    const map = OCCASION_CATEGORY_KINDS_DEFAULT;
    expect(venueKindsFromSlugs(['events-venues', 'function-rooms'], map)).toEqual(['hospitality']);
    expect(venueKindsFromSlugs(['sports-recreation', 'tennis-courts'], map)).toEqual(['sport']);
    expect(venueKindsFromSlugs(['food-drink', 'restaurants'], map)).toEqual(['hospitality']);
    expect(venueKindsFromSlugs(['food-drink', 'bakeries'], map)).toEqual([]);
  });

  it('opens the game on the sport a venue suggests', () => {
    expect(sportHintOf(['sports-recreation', 'tennis-courts'])).toBe('tennis');
    expect(sportHintOf(['golf-courses'])).toBe('golf');
    expect(sportHintOf(['events-venues'])).toBeNull();
  });

  it('gives every sport a family', () => {
    for (const sport of GAME_SPORTS) {
      expect(['racket', 'team', 'golf', 'bowling', 'other']).toContain(sportFamilyOf(sport));
    }
  });

  it('gives bowling its own family (TASK-261)', () => {
    expect(sportFamilyOf('bowling')).toBe('bowling');
    expect(sportFamilyOf('billiards')).toBe('other');
  });
});

describe('the party form', () => {
  it('takes a plain party', () => {
    expect(pathsOf('party', party)).toEqual([]);
  });

  it('refuses a chip-in amount when nobody chips in, and a waitlist with no cap', () => {
    expect(pathsOf('party', { ...party, chipInMinor: 1500 })).toContain('details.chipInMinor');
    expect(pathsOf('party', { ...party, payer: 'chip_in', chipInMinor: 1500 })).toEqual([]);
    expect(pathsOf('party', { ...party, waitlist: true })).toContain('details.waitlist');
  });
});

describe('the game form', () => {
  it('takes a doubles game', () => {
    expect(pathsOf('game', game)).toEqual([]);
  });

  it('needs the branch of its sport and no other', () => {
    expect(pathsOf('game', { ...game, racket: undefined })).toContain('details.racket');
    expect(
      pathsOf('game', { ...game, team: { sides: '5v5', courtSize: 'full', teams: 'on_site' } }),
    ).toContain('details.team');
  });

  it('refuses a top below the bottom, and a rating off its scale', () => {
    expect(pathsOf('game', { ...game, playersMin: 9 })).toContain('details.playersMax');
    expect(pathsOf('game', { ...game, rating: { system: 'dupr', min: 9 } })).toContain(
      'details.rating.min',
    );
    expect(pathsOf('game', { ...game, rating: { system: 'dupr', min: 4, max: 3.5 } })).toContain(
      'details.rating.max',
    );
  });

  it('keeps a golf contest on a hole the round has', () => {
    const golf = {
      ...game,
      sport: 'golf',
      racket: undefined,
      golf: {
        holes: 9,
        format: 'scramble',
        teeTimes: 2,
        teeIntervalMin: 10,
        groupSize: 4,
        useHandicaps: true,
        transport: 'cart',
        closestToPinHole: 7,
        includesGreenFee: true,
        includesCart: true,
        includesMeal: false,
      },
    };
    expect(pathsOf('game', golf)).toEqual([]);
    expect(pathsOf('game', { ...golf, golf: { ...golf.golf, longestDriveHole: 14 } })).toContain(
      'details.golf.longestDriveHole',
    );
  });
});

describe('enforcing the details (TASK-251b)', () => {
  it('lets the host invite one fewer than the most guests or players, and anyone without a cap', async () => {
    const { occasionInviteLimit } = await import('../src/event-occasions.js');
    expect(
      occasionInviteLimit({
        occasion: 'party',
        details: { ...party, bringList: [], capacity: 40 },
      }),
    ).toBe(39);
    expect(
      occasionInviteLimit({ occasion: 'party', details: { ...party, bringList: [] } }),
    ).toBeNull();
    expect(occasionInviteLimit({ occasion: 'game', details: game })).toBe(7);
  });

  it('calls a game off only inside its window and only while it is short', async () => {
    const { gameCallOffDue } = await import('../src/event-occasions.js');
    const startsAt = new Date('2026-12-05T18:00:00Z');
    const details = { ...game, autoCancelHours: 3 };
    const at = (iso: string, accepted: number) =>
      gameCallOffDue({ details, startsAt, now: new Date(iso), accepted });
    expect(at('2026-12-05T14:59:59Z', 0)).toBe(false); // before the window
    expect(at('2026-12-05T15:00:00Z', 2)).toBe(true); // host + 2 = 3 < 4
    expect(at('2026-12-05T16:00:00Z', 3)).toBe(false); // host + 3 = 4
    expect(at('2026-12-05T18:00:00Z', 0)).toBe(false); // already started
    expect(
      gameCallOffDue({
        details: game,
        startsAt,
        now: new Date('2026-12-05T17:00:00Z'),
        accepted: 0,
      }),
    ).toBe(false);
  });
});
