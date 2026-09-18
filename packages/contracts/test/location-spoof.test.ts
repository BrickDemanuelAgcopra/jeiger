/**
 * The location spoof heuristic (`GEO-3`, `TS-3`; P70 · TASK-070; ADR-078).
 *
 * The task's acceptance names "spoof heuristic unit tests": each signal as a
 * table over real places, the shipped weights (velocity alone flags, a VPN
 * alone does not), and properties — the same point raises nothing, speed is
 * symmetric in the two fixes, and the score is the weighted sum of the signals.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  assessLocationFix,
  configKey,
  DEFAULT_LOCATION_SPOOF_RULES,
  distanceKm,
  GpsFixSchema,
  LocationSpoofRulesSchema,
  type LocationFixInput,
} from '../src/index.js';

const BERLIN = { latitude: 52.52, longitude: 13.405 };
const POTSDAM = { latitude: 52.3906, longitude: 13.0645 };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };
const NEW_YORK = { latitude: 40.7128, longitude: -74.006 };

const now = new Date('2026-09-18T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const rules = DEFAULT_LOCATION_SPOOF_RULES;

function input(overrides: Partial<LocationFixInput> = {}): LocationFixInput {
  return {
    gps: { ...BERLIN, country: 'DE' },
    ip: { country: 'DE', coordinates: BERLIN },
    previous: null,
    now,
    ...overrides,
  };
}

describe('assessLocationFix — each signal', () => {
  it('raises nothing for a consistent fix', () => {
    expect(assessLocationFix(input(), rules)).toMatchObject({
      signals: [],
      score: 0,
      flagged: false,
    });
  });

  it('flags Berlin → New York in ten minutes on velocity alone', () => {
    const result = assessLocationFix(
      input({
        gps: { ...NEW_YORK, country: 'US' },
        ip: { country: 'US', coordinates: NEW_YORK },
        previous: { ...BERLIN, at: minutesAgo(10) },
      }),
      rules,
    );
    expect(result.signals).toEqual(['impossible_velocity']);
    expect(result.flagged).toBe(true);
    expect(result.speedKmh).toBeGreaterThan(30_000);
  });

  it('does not flag the same flight taken over nine hours', () => {
    const result = assessLocationFix(
      input({
        gps: { ...NEW_YORK, country: 'US' },
        ip: { country: 'US', coordinates: NEW_YORK },
        previous: { ...BERLIN, at: minutesAgo(9 * 60) },
      }),
      rules,
    );
    expect(result.signals).toEqual([]);
  });

  it('treats a short jump as GPS jitter, however quickly it happened', () => {
    const result = assessLocationFix(
      input({ gps: { ...POTSDAM, country: 'DE' }, previous: { ...BERLIN, at: minutesAgo(0.1) } }),
      rules,
    );
    expect(result.jumpKm).toBeLessThan(rules.velocityMinDistanceKm);
    expect(result.signals).toEqual([]);
  });

  it('treats a far jump at the same instant as impossible', () => {
    const result = assessLocationFix(
      input({
        gps: { ...PARIS, country: 'FR' },
        ip: { country: 'FR', coordinates: PARIS },
        previous: { ...BERLIN, at: now },
      }),
      rules,
    );
    expect(result.speedKmh).toBe(Number.POSITIVE_INFINITY);
    expect(result.signals).toEqual(['impossible_velocity']);
  });

  it('does not flag a VPN alone: a country mismatch is one point of two', () => {
    const result = assessLocationFix(input({ ip: { country: 'NL', coordinates: null } }), rules);
    expect(result.signals).toEqual(['ip_country_mismatch']);
    expect(result.flagged).toBe(false);
  });

  it('flags a fix far from the connection in another country', () => {
    const result = assessLocationFix(
      input({ ip: { country: 'US', coordinates: NEW_YORK } }),
      rules,
    );
    expect(result.signals).toEqual(['ip_country_mismatch', 'ip_distance']);
    expect(result.score).toBe(2);
    expect(result.flagged).toBe(true);
  });

  it('raises nothing on an unknown half of a comparison', () => {
    const result = assessLocationFix(
      input({ gps: { ...BERLIN, country: null }, ip: { country: null, coordinates: null } }),
      rules,
    );
    expect(result).toMatchObject({ signals: [], ipDistanceKm: null, speedKmh: null });
  });

  it('compares countries case-insensitively', () => {
    expect(
      assessLocationFix(input({ ip: { country: 'de', coordinates: null } }), rules).signals,
    ).toEqual([]);
  });

  it('honours the weights an administrator writes', () => {
    const strict = { ...rules, weights: { ...rules.weights, ipCountryMismatch: 2 } };
    expect(
      assessLocationFix(input({ ip: { country: 'NL', coordinates: null } }), strict).flagged,
    ).toBe(true);
    const silent = {
      ...rules,
      weights: { impossibleVelocity: 0, ipCountryMismatch: 0, ipDistance: 0 },
    };
    expect(
      assessLocationFix(input({ ip: { country: 'US', coordinates: NEW_YORK } }), silent).flagged,
    ).toBe(false);
  });
});

describe('assessLocationFix — properties', () => {
  const point = fc.record({
    latitude: fc.double({ min: -80, max: 80, noNaN: true }),
    longitude: fc.double({ min: -179, max: 179, noNaN: true }),
  });

  it('raises nothing when the fix, the previous fix and the connection agree', () => {
    fc.assert(
      fc.property(point, fc.integer({ min: 0, max: 10_000 }), (p, minutes) => {
        const result = assessLocationFix(
          input({
            gps: { ...p, country: 'DE' },
            ip: { country: 'DE', coordinates: p },
            previous: { ...p, at: minutesAgo(minutes) },
          }),
          rules,
        );
        expect(result.signals).toEqual([]);
      }),
    );
  });

  it('measures the same speed whichever fix came first', () => {
    fc.assert(
      fc.property(point, point, fc.integer({ min: 1, max: 100_000 }), (a, b, minutes) => {
        const forward = assessLocationFix(
          input({
            gps: { ...b, country: null },
            ip: { country: null, coordinates: null },
            previous: { ...a, at: minutesAgo(minutes) },
          }),
          rules,
        );
        const back = assessLocationFix(
          input({
            gps: { ...a, country: null },
            ip: { country: null, coordinates: null },
            previous: { ...b, at: minutesAgo(minutes) },
          }),
          rules,
        );
        expect(forward.speedKmh).toBeCloseTo(back.speedKmh ?? Number.NaN, 6);
        expect(forward.signals).toEqual(back.signals);
      }),
    );
  });

  it('scores the weighted sum of the signals, and flags exactly at flagAt', () => {
    fc.assert(
      fc.property(
        point,
        point,
        fc.integer({ min: 0, max: 600 }),
        fc.boolean(),
        (gps, ipPoint, minutes, sameCountry) => {
          const result = assessLocationFix(
            input({
              gps: { ...gps, country: 'DE' },
              ip: { country: sameCountry ? 'DE' : 'US', coordinates: ipPoint },
              previous: { ...BERLIN, at: minutesAgo(minutes) },
            }),
            rules,
          );
          const weight = { impossible_velocity: 2, ip_country_mismatch: 1, ip_distance: 1 };
          expect(result.score).toBe(result.signals.reduce((sum, s) => sum + weight[s], 0));
          expect(result.flagged).toBe(result.score >= rules.flagAt);
        },
      ),
    );
  });
});

describe('the rule row and the fix shape', () => {
  it('ships the working defaults, valid against their own schema', () => {
    expect(configKey('trust.location_spoof_rules')?.default).toEqual(DEFAULT_LOCATION_SPOOF_RULES);
    expect(LocationSpoofRulesSchema.safeParse(DEFAULT_LOCATION_SPOOF_RULES).success).toBe(true);
  });

  it('measures Berlin–Paris as the great circle does', () => {
    expect(distanceKm(BERLIN, PARIS)).toBeCloseTo(878, -1);
  });

  it('refuses a fix off the globe and an extra field', () => {
    expect(GpsFixSchema.safeParse({ latitude: 91, longitude: 0 }).success).toBe(false);
    expect(GpsFixSchema.safeParse({ ...BERLIN, country: 'DE' }).success).toBe(false);
    expect(GpsFixSchema.safeParse({ ...BERLIN, accuracyM: 12 }).success).toBe(true);
  });
});
