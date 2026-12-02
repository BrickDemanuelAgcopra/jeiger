import { EventOccasionWriteSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { gameDetailsFromForm, occasionFieldPath, partyDetailsFromForm } from '@/lib/occasion-form';

/** TASK-251: what the party and game forms post becomes what the API takes. */

const values =
  (entries: Record<string, string>) =>
  (name: string): string | undefined =>
    entries[name];

describe('the party form', () => {
  it('builds a party the schema takes, with a chip-in in minor units', () => {
    const details = partyDetailsFromForm(
      values({
        partyKind: 'birthday',
        capacity: '40',
        waitlist: 'on',
        plusOnesPerGuest: '1',
        allowMaybe: 'on',
        guestListVisibility: 'count_only',
        bringList: 'Chips\n\n  Salsa  ',
        payer: 'chip_in',
        chipIn: '15.50',
        reminders: 'on',
      }),
    );
    expect(details).toMatchObject({
      capacity: 40,
      bringList: ['Chips', 'Salsa'],
      chipInMinor: 1550,
    });
    expect(EventOccasionWriteSchema.safeParse({ occasion: 'party', details }).success).toBe(true);
  });

  it('drops a chip-in typed before the payer went back to the host', () => {
    const details = partyDetailsFromForm(
      values({ partyKind: 'dinner', payer: 'host', chipIn: '10' }),
    );
    expect(details).not.toHaveProperty('chipInMinor');
  });
});

describe('the game form', () => {
  it('sends only the chosen sport branch', () => {
    const details = gameDetailsFromForm(
      values({
        sport: 'golf',
        playersMin: '4',
        playersMax: '12',
        'racket.format': 'doubles',
        'golf.holes': '9',
        'golf.format': 'stableford',
        'golf.teeTimes': '3',
        'golf.closestToPinHole': '4',
        'golf.useHandicaps': 'on',
        'rating.system': 'handicap',
        'rating.max': '24,5',
        costPerPlayer: '45',
      }),
    );
    expect(details).not.toHaveProperty('racket');
    expect(details).toMatchObject({
      golf: {
        holes: 9,
        format: 'stableford',
        teeTimes: 3,
        closestToPinHole: 4,
        useHandicaps: true,
      },
      rating: { system: 'handicap', max: 24.5 },
      costPerPlayerMinor: 4500,
    });
    expect(EventOccasionWriteSchema.safeParse({ occasion: 'game', details }).success).toBe(true);
  });

  it('leaves a box that is not a number for the schema to name', () => {
    const details = gameDetailsFromForm(
      values({ sport: 'basketball', playersMin: 'four', playersMax: '10' }),
    );
    const parsed = EventOccasionWriteSchema.safeParse({ occasion: 'game', details });
    expect(parsed.success).toBe(false);
    const paths = parsed.success
      ? []
      : parsed.error.issues.map((issue) => occasionFieldPath(issue.path.join('.')));
    expect(paths).toContain('playersMin');
  });
});

describe('signing in comes back to the occasion (TASK-251b)', () => {
  it('resumes ?create=party on the product page, and reads nothing else as one', async () => {
    const { occasionResumeOf, occasionSignInHref } = await import('@/lib/create-event-view');
    expect(occasionSignInHref('p-1', 'party')).toBe(
      `/login?next=${encodeURIComponent('/products/p-1?create=party')}`,
    );
    expect(occasionResumeOf('game')).toBe('game');
    expect(occasionResumeOf('meetup')).toBeUndefined();
    expect(occasionResumeOf(['party'])).toBeUndefined();
  });
});
