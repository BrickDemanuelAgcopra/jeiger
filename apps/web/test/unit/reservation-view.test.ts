/**
 * The consumer restaurant pages' own pure parts (P81b · `RST-1`).
 *
 * The *rules* are in `@jeiger/contracts` and are tested there. What is left
 * here is this app's: reading its own query string — which is where the
 * interesting mistakes are, because every value in it is something a person
 * can hand-edit — and the two paths the API's already-seeded copy links to.
 */

import { describe, expect, it } from 'vitest';
import {
  RESTAURANT_DEEP_LINK_TEMPLATES,
  bookingLinkPath,
  reservationPath,
  waitlistPartyPath,
  waitlistStatusPath,
} from '@jeiger/contracts';

import {
  MY_RESERVATIONS_PATH,
  MY_WAITLIST_PATH,
  joinWaitlistPath,
  minutesUntil,
  partySizeChoices,
  readReserveQuery,
  reservePath,
  reserveStepPath,
} from '@/lib/reservation-view';

const HOLD = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

describe('the paths the API already links to', () => {
  /*
   * `RestaurantAnnouncer` builds every reservation and waitlist message from
   * these, and the seeded push copy's deep links are the template form of the
   * same two. A page moved without them is every message already sent
   * pointing nowhere (PRD §12 q541).
   */
  it('are the routes this app serves', () => {
    expect(reservationPath(HOLD)).toBe(`/reservations/${HOLD}`);
    expect(waitlistPartyPath(HOLD)).toBe(`/waitlist/${HOLD}`);
    expect(waitlistStatusPath()).toBe('/waitlist/status');
    expect(bookingLinkPath('ABC123XYZ9')).toBe('/book/ABC123XYZ9');
  });

  it('agree with the seeded deep-link templates', () => {
    expect(RESTAURANT_DEEP_LINK_TEMPLATES.reservation.startsWith(MY_RESERVATIONS_PATH)).toBe(true);
    expect(RESTAURANT_DEEP_LINK_TEMPLATES.waitlistParty.startsWith(MY_WAITLIST_PATH)).toBe(true);
  });
});

describe('a restaurant’s pages', () => {
  it('are under the listing, with the slug escaped', () => {
    expect(reservePath('koya')).toBe('/biz/koya/reserve');
    expect(joinWaitlistPath('koya')).toBe('/biz/koya/waitlist');
    expect(reservePath('a/b')).toBe('/biz/a%2Fb/reserve');
  });
});

describe('the Reserve page’s query', () => {
  it('keeps values of the right shape', () => {
    expect(
      readReserveQuery({ date: '2026-06-10', partySize: '4', hold: HOLD, link: 'ABC123XYZ9' }),
    ).toEqual({ date: '2026-06-10', partySize: 4, hold: HOLD, linkCode: 'ABC123XYZ9' });
  });

  it('drops a value somebody hand-edited rather than erroring on it', () => {
    /*
     * The page falls back to its defaults. A URL is something anybody can
     * type, and a Reserve page that threw on `?partySize=lots` would be an
     * error page instead of a booking form.
     */
    const query = readReserveQuery({
      date: 'friday',
      partySize: 'lots',
      link: 'short',
    });
    expect(query).toEqual({
      date: undefined,
      partySize: undefined,
      hold: undefined,
      linkCode: undefined,
    });
  });

  it('refuses a party size that is not a plain number', () => {
    expect(readReserveQuery({ partySize: '-4' }).partySize).toBeUndefined();
    expect(readReserveQuery({ partySize: '4.5' }).partySize).toBeUndefined();
    expect(readReserveQuery({ partySize: '9999' }).partySize).toBeUndefined();
    expect(readReserveQuery({ partySize: '4' }).partySize).toBe(4);
  });

  it('refuses a link code that is not ten URL-safe characters', () => {
    expect(readReserveQuery({ link: 'ABC123XYZ9' }).linkCode).toBe('ABC123XYZ9');
    expect(readReserveQuery({ link: 'ABC 123XY9' }).linkCode).toBeUndefined();
    expect(readReserveQuery({ link: 'ABC123XYZ90' }).linkCode).toBeUndefined();
  });

  it('takes the first value when a parameter is repeated', () => {
    // A repeated parameter arrives as an array, and an array is not a value
    // this page can use — so it falls back rather than picking one at random.
    expect(readReserveQuery({ partySize: ['4', '8'] }).partySize).toBeUndefined();
  });

  it('round-trips through the step path', () => {
    const path = reserveStepPath('koya', { date: '2026-06-10', partySize: 4, hold: HOLD });
    expect(path.startsWith('/biz/koya/reserve?')).toBe(true);

    const query = Object.fromEntries(new URL(path, 'https://x.test').searchParams);
    expect(readReserveQuery(query)).toMatchObject({
      date: '2026-06-10',
      partySize: 4,
      hold: HOLD,
    });
  });

  it('carries no empty parameters', () => {
    expect(reserveStepPath('koya', {})).toBe('/biz/koya/reserve');
    expect(reserveStepPath('koya', { partySize: 2 })).toBe('/biz/koya/reserve?partySize=2');
  });
});

describe('the hold countdown', () => {
  it('counts whole minutes and never goes negative', () => {
    const now = new Date('2026-06-10T18:00:00.000Z');
    expect(minutesUntil('2026-06-10T18:05:00.000Z', now)).toBe(5);
    // Rounded up, so "1 min left" is shown for the last minute rather than a
    // zero that reads as "gone" while the table is still held.
    expect(minutesUntil('2026-06-10T18:00:30.000Z', now)).toBe(1);
    expect(minutesUntil('2026-06-10T18:00:00.000Z', now)).toBe(0);
    expect(minutesUntil('2026-06-10T17:50:00.000Z', now)).toBe(0);
  });
});

describe('the party-size picker', () => {
  it('offers exactly what the restaurant’s terms allow', () => {
    expect(partySizeChoices(2, 6)).toEqual([2, 3, 4, 5, 6]);
    expect(partySizeChoices(1, 1)).toEqual([1]);
  });

  it('never offers nothing, even for terms that make no sense', () => {
    // A restaurant cannot save this — the schema refuses it — but a page that
    // rendered an empty picker would be a form nobody could submit.
    expect(partySizeChoices(6, 2)).toEqual([6]);
  });
});
