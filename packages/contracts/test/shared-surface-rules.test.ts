/**
 * Four small rules the web and the phone both apply, held here so neither
 * surface can decide differently (TASK-328, TASK-336, TASK-338): what a deal
 * saves, how a distance is rounded, what an album says it cost, and which
 * media item is a video a page may play.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  organizationDistanceKm,
  playableVideoOf,
  portfolioCostRange,
  voucherSavingPercent,
} from '../src/index.js';

describe('voucherSavingPercent', () => {
  it('is the discount in whole percent, rounded down, and nothing for a gift certificate', () => {
    expect(voucherSavingPercent(3000, 5000)).toBe(40);
    expect(voucherSavingPercent(3333, 5000)).toBe(33);
    expect(voucherSavingPercent(5000, 5000)).toBe(0);
    expect(voucherSavingPercent(6000, 5000)).toBe(0);
    expect(voucherSavingPercent(100, 0)).toBe(0);
  });

  it('never promises more than the deal gives', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (paid, face) => {
          const saving = voucherSavingPercent(paid, face);
          expect(Number.isInteger(saving)).toBe(true);
          expect(saving).toBeGreaterThanOrEqual(0);
          expect(saving).toBeLessThan(100);
          // Rounded down: the percent claimed, applied to the face value, is at most what is saved.
          expect((saving * face) / 100).toBeLessThanOrEqual(Math.max(0, face - paid));
        },
      ),
    );
  });
});

describe('organizationDistanceKm', () => {
  it('keeps one decimal under ten kilometres and none above', () => {
    expect(organizationDistanceKm(450)).toBe(0.5);
    expect(organizationDistanceKm(9_940)).toBe(9.9);
    expect(organizationDistanceKm(12_400)).toBe(12);
    expect(organizationDistanceKm(0)).toBe(0);
  });
});

describe('portfolioCostRange', () => {
  const none = { costMinMinor: null, costMaxMinor: null, costCurrency: null };

  it('says nothing without a currency or without an amount', () => {
    expect(portfolioCostRange(none)).toBeNull();
    expect(portfolioCostRange({ ...none, costMinMinor: 5000 })).toBeNull();
    expect(portfolioCostRange({ ...none, costCurrency: 'USD' })).toBeNull();
  });

  it('is both bounds, or one figure twice when only one is set', () => {
    expect(
      portfolioCostRange({ costMinMinor: 20_000, costMaxMinor: 40_000, costCurrency: 'USD' }),
    ).toEqual({ lowMinor: 20_000, highMinor: 40_000, currency: 'USD' });
    expect(portfolioCostRange({ ...none, costMinMinor: 5000, costCurrency: 'USD' })).toEqual({
      lowMinor: 5000,
      highMinor: 5000,
      currency: 'USD',
    });
    expect(portfolioCostRange({ ...none, costMaxMinor: 7000, costCurrency: 'EUR' })).toEqual({
      lowMinor: 7000,
      highMinor: 7000,
      currency: 'EUR',
    });
    // A free job is a cost of nothing, not no cost.
    expect(portfolioCostRange({ ...none, costMinMinor: 0, costCurrency: 'USD' })).toEqual({
      lowMinor: 0,
      highMinor: 0,
      currency: 'USD',
    });
  });
});

describe('playableVideoOf', () => {
  const mp4 = { url: 'https://cdn.test/v.mp4', width: 1280, height: 720 };
  const poster = { url: 'https://cdn.test/v.jpg', width: 1280, height: 720 };
  const video = { status: 'approved', sensitive: false, variants: { mp4, poster } };

  it('is the transcoded file and its poster, for an approved item that is not sensitive', () => {
    expect(playableVideoOf(video)).toEqual({
      url: mp4.url,
      posterUrl: poster.url,
      width: 1280,
      height: 720,
    });
    expect(playableVideoOf({ ...video, variants: { mp4 } })?.posterUrl).toBeUndefined();
  });

  it('reads a signed address where there is no public one', () => {
    const signed = { signedUrl: 'https://private.test/v.mp4?sig=1' };
    expect(playableVideoOf({ ...video, variants: { mp4: signed } })).toEqual({
      url: signed.signedUrl,
      posterUrl: undefined,
      width: undefined,
      height: undefined,
    });
  });

  it('plays nothing that is pending, rejected, sensitive, or not a video', () => {
    for (const status of ['pending', 'rejected', 'removed']) {
      expect(playableVideoOf({ ...video, status })).toBeUndefined();
    }
    expect(playableVideoOf({ ...video, sensitive: true })).toBeUndefined();
    // Absent reads as sensitive: a safety control fails towards covering.
    expect(playableVideoOf({ status: 'approved', variants: { mp4, poster } })).toBeUndefined();
    expect(playableVideoOf({ ...video, variants: { small: mp4 } })).toBeUndefined();
    expect(
      playableVideoOf({ ...video, variants: { mp4: { width: 10, height: 10 } } }),
    ).toBeUndefined();
  });
});
