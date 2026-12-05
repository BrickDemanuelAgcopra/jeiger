import { describe, expect, it } from 'vitest';

import { gameDetailsFromForm } from '../src/event-occasion-form.js';
import { EventOccasionWriteSchema, GameDetailsSchema } from '../src/event-occasions.js';

/** TASK-261 (`EVT-24`, q1486): bowling, casual golf, racket scoring, competitive. */

const from = (values: Record<string, string>) => (name: string) => values[name];

const base = { playersMin: '2', playersMax: '8', skill: 'any', gender: 'any' };

describe('gameDetailsFromForm (TASK-261)', () => {
  it('builds a bowling game with games, shoes and a USBC handicap', () => {
    const details = gameDetailsFromForm(
      from({
        ...base,
        sport: 'bowling',
        'bowling.lanes': '2',
        'bowling.perLane': '5',
        'bowling.length': 'games',
        'bowling.games': '3',
        'bowling.shoes': 'on',
        'bowling.format': 'no_tap',
        'bowling.useHandicap': 'on',
      }),
    );
    const parsed = GameDetailsSchema.safeParse(details);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.bowling).toEqual({
      lanes: 2,
      perLane: 5,
      length: 'games',
      games: 3,
      shoes: true,
      format: 'no_tap',
      handicap: { basis: 220, pct: 100 },
    });
  });

  it('builds an hourly bowling booking with no handicap', () => {
    const details = gameDetailsFromForm(
      from({ ...base, sport: 'bowling', 'bowling.length': 'hours', 'bowling.hours': '2' }),
    );
    const parsed = GameDetailsSchema.parse(details);
    expect(parsed.bowling).toMatchObject({ length: 'hours', hours: 2, shoes: false });
    expect(parsed.bowling?.games).toBeUndefined();
    expect(parsed.bowling?.handicap).toBeUndefined();
  });

  it('marks a competitive game, and leaves a friendly one unsaid', () => {
    const racket = { ...base, sport: 'pickleball', 'racket.format': 'mexicano' };
    expect(gameDetailsFromForm(from({ ...racket, competitive: 'on' }))).toMatchObject({
      competitive: true,
    });
    expect('competitive' in gameDetailsFromForm(from(racket))).toBe(false);
  });

  it('takes the new racket formats and scoring, and a casual golf round', () => {
    const racket = GameDetailsSchema.parse(
      gameDetailsFromForm(
        from({
          ...base,
          sport: 'padel',
          'racket.format': 'king_of_court',
          'racket.scoring': 'rally',
        }),
      ),
    );
    expect(racket.racket).toMatchObject({ format: 'king_of_court', scoring: 'rally' });
    const golf = GameDetailsSchema.parse(
      gameDetailsFromForm(
        from({
          ...base,
          playersMax: '4',
          sport: 'golf',
          'golf.format': 'nassau',
          'golf.pairWithStrangers': 'on',
        }),
      ),
    );
    expect(golf.golf).toMatchObject({ format: 'nassau', pairWithStrangers: true, teeTimes: 1 });
  });

  it('still reads a bowling game saved before TASK-261, with no branch', () => {
    const old = {
      occasion: 'game',
      details: {
        sport: 'bowling',
        playersMin: 2,
        playersMax: 6,
        skill: 'any',
        gender: 'any',
        waitlist: true,
        hostApproval: false,
      },
    };
    expect(EventOccasionWriteSchema.safeParse(old).success).toBe(true);
  });
});

describe('partyDetailsFromForm (TASK-260)', () => {
  it('keeps the address from a Maybe only when asked', async () => {
    const { partyDetailsFromForm } = await import('../src/event-occasion-form.js');
    const { PartyDetailsSchema } = await import('../src/event-occasions.js');
    const asked = PartyDetailsSchema.parse(
      partyDetailsFromForm(from({ partyKind: 'birthday', addressGoingOnly: 'on' })),
    );
    expect(asked.addressGoingOnly).toBe(true);
    const unasked = partyDetailsFromForm(from({ partyKind: 'birthday' }));
    expect('addressGoingOnly' in unasked).toBe(false);
  });
});

describe('guests inviting friends (TASK-260)', () => {
  it('writes the cap only when guests may invite', async () => {
    const { partyDetailsFromForm } = await import('../src/event-occasion-form.js');
    const { PartyDetailsSchema } = await import('../src/event-occasions.js');
    const on = PartyDetailsSchema.parse(
      partyDetailsFromForm(
        from({ partyKind: 'birthday', guestsCanInvite: 'on', guestInviteMax: '5' }),
      ),
    );
    expect(on).toMatchObject({ guestsCanInvite: true, guestInviteMax: 5 });
    const off = partyDetailsFromForm(from({ partyKind: 'birthday', guestInviteMax: '5' }));
    expect('guestInviteMax' in off).toBe(false);
  });
});
