/**
 * Offline attribution's rules (P101d · `ADS-3`; ADR-144): when a conversion
 * belongs to a click, the report's shape, and the tracking number a unit may
 * carry.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AD_CONVERSION_CLOCK_SKEW_SECONDS,
  AdConversionReportSchema,
  AdTrackingSchema,
  AdUnitSchema,
  AdsOfflineAttributionRulesSchema,
  DEFAULT_OFFLINE_ATTRIBUTION_RULES,
  conversionTiming,
} from '../src/index.js';

const HOUR = 3_600_000;
const CLICK = new Date('2026-11-10T12:00:00Z');
const after = (hours: number) => new Date(CLICK.getTime() + hours * HOUR);
const timing = (occurredHours: number, receivedHours: number, lag = 72) =>
  conversionTiming({
    clickedAt: CLICK,
    occurredAt: after(occurredHours),
    receivedAt: after(receivedHours),
    windowHours: 24,
    reportLagHours: lag,
  });

describe('conversionTiming', () => {
  it('names each reason a conversion does not belong to the click', () => {
    expect(timing(1, 2)).toBe('ok');
    expect(timing(0, 0)).toBe('ok');
    expect(timing(-0.001, 1)).toBe('before_click');
    expect(timing(24, 25)).toBe('ok');
    expect(timing(24.001, 25)).toBe('outside_window');
    expect(timing(2, 1)).toBe('in_future');
    expect(timing(1 + AD_CONVERSION_CLOCK_SKEW_SECONDS / 3600, 1)).toBe('ok');
    expect(timing(2, 24 + 72)).toBe('ok');
    expect(timing(2, 24 + 72.001)).toBe('late');
    expect(timing(2, 24.5, 0)).toBe('late');
  });

  it('accepts exactly the conversions inside the window that arrived within the lag', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -48 * 60, max: 200 * 60 }),
        fc.integer({ min: -48 * 60, max: 200 * 60 }),
        fc.integer({ min: 1, max: 720 }),
        fc.integer({ min: 0, max: 720 }),
        (occurredMinutes, receivedMinutes, windowHours, lagHours) => {
          const occurred = occurredMinutes * 60_000;
          const received = receivedMinutes * 60_000;
          const verdict = conversionTiming({
            clickedAt: CLICK,
            occurredAt: new Date(CLICK.getTime() + occurred),
            receivedAt: new Date(CLICK.getTime() + received),
            windowHours,
            reportLagHours: lagHours,
          });
          const ok =
            occurred >= 0 &&
            occurred <= windowHours * HOUR &&
            occurred <= received + AD_CONVERSION_CLOCK_SKEW_SECONDS * 1000 &&
            received <= (windowHours + lagHours) * HOUR;
          expect(verdict === 'ok').toBe(ok);
        },
      ),
    );
  });
});

describe('the Conversion API report', () => {
  const report = {
    unitId: 'AbCdEfGhIjKlMnOpQrStUv',
    conversionId: 'order-1234',
    occurredAt: '2026-11-10T13:00:00Z',
  };

  it('takes a unit id, the advertiser’s id and an instant, and nothing else', () => {
    expect(AdConversionReportSchema.parse(report)).toEqual(report);
    expect(AdConversionReportSchema.safeParse({ ...report, email: 'a@b.c' }).success).toBe(false);
    expect(AdConversionReportSchema.safeParse({ ...report, unitId: 'short' }).success).toBe(false);
    expect(
      AdConversionReportSchema.safeParse({ ...report, conversionId: 'has space' }).success,
    ).toBe(false);
    expect(
      AdConversionReportSchema.safeParse({ ...report, conversionId: 'x'.repeat(129) }).success,
    ).toBe(false);
    expect(
      AdConversionReportSchema.safeParse({ ...report, occurredAt: '2026-11-10' }).success,
    ).toBe(false);
  });

  it('ships rules that are a fixed point of their schema', () => {
    expect(AdsOfflineAttributionRulesSchema.parse(DEFAULT_OFFLINE_ATTRIBUTION_RULES)).toEqual(
      DEFAULT_OFFLINE_ATTRIBUTION_RULES,
    );
  });
});

describe('a unit’s tracking number', () => {
  it('is optional on a unit and on a card’s tracking, and always E.164', () => {
    const tracking = { impressionId: 'AbCdEfGhIjKlMnOpQrStUv' };
    expect(AdTrackingSchema.parse(tracking)).toEqual(tracking);
    expect(AdTrackingSchema.parse({ ...tracking, trackingPhone: '+442071230001' })).toEqual({
      ...tracking,
      trackingPhone: '+442071230001',
    });
    expect(
      AdTrackingSchema.safeParse({ ...tracking, trackingPhone: '020 7123 0001' }).success,
    ).toBe(false);
    expect(AdUnitSchema.shape.trackingPhone.safeParse(undefined).success).toBe(true);
  });
});

describe('the tracking number list (P101j)', () => {
  it('is the items alone', async () => {
    const { AdTrackingNumberListSchema } = await import('../src/index.js');
    expect(AdTrackingNumberListSchema.safeParse({ items: [] }).success).toBe(true);
    expect(AdTrackingNumberListSchema.safeParse({ items: [], total: 0 }).success).toBe(false);
  });
});

describe('the conversion key list (P101k)', () => {
  it('is the items alone, never a secret', async () => {
    const { AdConversionKeyListSchema } = await import('../src/index.js');
    const key = {
      id: '11111111-2222-4333-8444-555555555555',
      organizationId: '11111111-2222-4333-8444-555555555555',
      hint: 'acsec_ab',
      createdAt: '2026-10-01T10:00:00.000Z',
      lastUsedAt: null,
      revokedAt: null,
    };
    expect(AdConversionKeyListSchema.safeParse({ items: [key] }).success).toBe(true);
    expect(AdConversionKeyListSchema.safeParse({ items: [{ ...key, secret: 'x' }] }).success).toBe(
      false,
    );
  });
});

describe('counter codes (q987, TASK-101p)', () => {
  it('reads what a till typed as a code, never guessing a letter the alphabet leaves out', async () => {
    const { counterCodeOf, formatCounterCode } = await import('../src/index.js');
    expect(counterCodeOf('abcd-2345')).toBe('ABCD2345');
    expect(counterCodeOf(' AB CD 23 45 ')).toBe('ABCD2345');
    expect(counterCodeOf('ABCD-234')).toBeUndefined();
    expect(counterCodeOf('ABCD23456')).toBeUndefined();
    // O, 0, I, 1, L and U are not in the alphabet: wrong, not corrected.
    for (const lookAlike of ['O', '0', 'I', '1', 'L', 'U']) {
      expect(counterCodeOf(`ABC${lookAlike}2345`)).toBeUndefined();
    }
    expect(formatCounterCode('ABCD2345')).toBe('ABCD-2345');
  });

  it('round-trips every code through its display form', async () => {
    const { AD_COUNTER_CODE_ALPHABET, counterCodeOf, formatCounterCode } =
      await import('../src/index.js');
    const letter = fc.constantFrom(...AD_COUNTER_CODE_ALPHABET.split(''));
    fc.assert(
      fc.property(fc.array(letter, { minLength: 8, maxLength: 8 }), (letters) => {
        const code = letters.join('');
        expect(counterCodeOf(formatCounterCode(code).toLowerCase())).toBe(code);
      }),
    );
  });

  it('answers a code and its expiry, nothing else', async () => {
    const { AdCounterCodeSchema, AdAttributionFiguresSchema } = await import('../src/index.js');
    const code = { code: 'ABCD2345', expiresAt: '2026-11-11T12:00:00.000Z' };
    expect(AdCounterCodeSchema.safeParse(code).success).toBe(true);
    expect(AdCounterCodeSchema.safeParse({ ...code, unitId: 'x' }).success).toBe(false);
    expect(
      AdAttributionFiguresSchema.safeParse({
        apiConversions: 1,
        storeVisits: 0,
        counterRedemptions: 2,
        calls: 0,
      }).success,
    ).toBe(true);
  });
});
