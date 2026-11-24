/**
 * TASK-243g (`BIZ-10`, ADR-181 §5): the venue booking page a venue may send
 * organizers to. Only `https:` to a host name; never an address, a local name,
 * credentials before the host, a space or a control character. The property
 * test holds "admitted ⇒ WHATWG reads it as https on the same host".
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { VENUE_HOLD_REFUSALS, VenueHoldOptionsSchema } from '../src/venue-units.js';
import { VenueBookingUrlSchema, VenueOfferSchema, vetVenueBookingUrl } from '../src/venue-types.js';

describe('vetVenueBookingUrl', () => {
  it('admits a booking page and trims it', () => {
    for (const good of [
      'https://book.example-lanes.ph',
      'https://book.example-lanes.ph/',
      'https://Golf.Club.co.uk/tee-times?date=2027-03-01&players=4#top',
      'https://lanes.ph:8443/reserve',
    ]) {
      expect(vetVenueBookingUrl(good)).toBe(good);
    }
    expect(vetVenueBookingUrl('  https://lanes.ph/book \n')).toBe('https://lanes.ph/book');
  });

  it('refuses what is not a public https page', () => {
    for (const bad of [
      '',
      'lanes.ph/book',
      'http://lanes.ph/book',
      'javascript:alert(1)',
      'data:text/html,hi',
      'https://lanes',
      'https://localhost/book',
      'https://192.168.1.4/book',
      'https://[::1]/book',
      'https://user:pw@lanes.ph/book',
      'https://lanes.ph@evil.example.com/book',
      'https://lanes.local/book',
      'https://lanes.invalid/book',
      'https://lanes.ph/bo ok',
      `https://lanes.ph/book${String.fromCharCode(0)}`,
      `https://lanes.ph/${'a'.repeat(500)}`,
      'https://-lanes.ph/book',
      'https://lanes.ph\\@evil.example.com',
    ]) {
      expect(vetVenueBookingUrl(bad)).toBeNull();
    }
  });

  it('admits only what WHATWG reads as https on the same host', () => {
    fc.assert(
      fc.property(
        fc.webUrl({ validSchemes: ['https', 'http'], withQueryParameters: true }),
        (raw) => {
          const vetted = vetVenueBookingUrl(raw);
          if (vetted === null) return;
          const parsed = new URL(vetted);
          expect(parsed.protocol).toBe('https:');
          expect(parsed.username).toBe('');
          expect(parsed.password).toBe('');
          const host = vetted.slice('https://'.length).split(/[/?#:]/u)[0] ?? '';
          expect(parsed.hostname).toBe(host.toLowerCase());
        },
      ),
      { seed: 2437, numRuns: 500 },
    );
  });

  it('is the schema’s rule, on an offer and on the hold options', () => {
    expect(VenueBookingUrlSchema.safeParse('https://lanes.ph/book').success).toBe(true);
    expect(VenueBookingUrlSchema.safeParse(' https://lanes.ph/book').success).toBe(false);
    const offer = {
      venueTypeId: '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c',
      units: 8,
      details: {},
    };
    expect(VenueOfferSchema.safeParse({ ...offer, externalBookingUrl: null }).success).toBe(true);
    expect(
      VenueOfferSchema.safeParse({ ...offer, externalBookingUrl: 'http://lanes.ph' }).success,
    ).toBe(false);
    expect(VENUE_HOLD_REFUSALS).toContain('external');
    expect(
      VenueHoldOptionsSchema.safeParse({
        available: false,
        refusal: 'external',
        holdMinutes: 10,
        unitsRequested: 1,
        freeUnits: [],
        hold: null,
        externalBookingUrl: 'https://lanes.ph/book',
      }).success,
    ).toBe(true);
  });
});
