/**
 * Location spoof detection — `GEO-3`, `TS-3` "location spoofing" (P70 ·
 * TASK-070, ADR-078).
 *
 * Feature map §4 gives Travel Mode's Super Admin column "spoof detection"; the
 * P70 prompt names the three signals: **GPS vs IP vs velocity**. Travel Mode is
 * the paid way to appear somewhere else, and a GPS-spoofing app is the free
 * one, so the check compares what the device claims with two things it cannot
 * easily fake together:
 *
 * - `impossible_velocity` — the device's previous fix is too far away for the
 *   time between them. Only past `velocityMinDistanceKm`, because two fixes a
 *   few hundred metres apart seconds after each other are GPS jitter, not a
 *   teleport.
 * - `ip_country_mismatch` — the fix is in one country and the connection in
 *   another. Weak on its own: a VPN or a roaming SIM does exactly this.
 * - `ip_distance` — the edge put the connection further from the fix than
 *   `ipDistanceKm`. City-level IP geolocation is coarse, hence a large default.
 *
 * Each signal carries a weight and the fix is **flagged** when the sum reaches
 * `flagAt`. The shipped weights make velocity sufficient on its own and the two
 * IP signals sufficient only together — so a VPN user is never flagged for the
 * VPN alone. A flag is a Trust & Safety **case**, never an action: the same
 * posture `rps.cheat_rules` takes, which is why these are working defaults
 * rather than keys without one.
 *
 * Pure, and every number is `trust.location_spoof_rules`.
 */

import { z } from 'zod';
import { haversineMetres } from './business.js';

export const LOCATION_SPOOF_SIGNALS = [
  'impossible_velocity',
  'ip_country_mismatch',
  'ip_distance',
] as const;
export const LocationSpoofSignalSchema = z.enum(LOCATION_SPOOF_SIGNALS);
export type LocationSpoofSignal = z.infer<typeof LocationSpoofSignalSchema>;

/** `trust.location_spoof_rules`. */
export const LocationSpoofRulesSchema = z
  .object({
    /** Faster than this between two fixes is not travel. */
    maxSpeedKmh: z.int().min(50).max(20_000),
    /** Jumps shorter than this are never a velocity signal. */
    velocityMinDistanceKm: z.number().min(0).max(1_000),
    /** A fix further than this from the connection's located point is a signal. */
    ipDistanceKm: z.int().min(1).max(20_000),
    weights: z
      .object({
        impossibleVelocity: z.int().min(0).max(10),
        ipCountryMismatch: z.int().min(0).max(10),
        ipDistance: z.int().min(0).max(10),
      })
      .strict(),
    /** A fix whose signals weigh this much or more is flagged. */
    flagAt: z.int().min(1).max(30),
    /**
     * How long the device's last fix is kept for the next velocity check —
     * and only where `privacy.location_history_lawful_basis` allows keeping
     * it at all. One point, overwritten by the next, gone after this.
     */
    fixRetentionHours: z.int().min(1).max(168),
  })
  .strict();
export type LocationSpoofRules = z.infer<typeof LocationSpoofRulesSchema>;

export const DEFAULT_LOCATION_SPOOF_RULES: LocationSpoofRules = {
  // A commercial jet cruises under 1,000 km/h; nothing a dater does is faster.
  maxSpeedKmh: 1_000,
  velocityMinDistanceKm: 50,
  ipDistanceKm: 500,
  weights: { impossibleVelocity: 2, ipCountryMismatch: 1, ipDistance: 1 },
  flagAt: 2,
  // A day covers the longest flight; nothing older can say anything about speed.
  fixRetentionHours: 24,
};

/** What the device reported, as the phone's GPS gives it. */
export const GpsFixSchema = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    /** The device's own accuracy radius, when it reports one. */
    accuracyM: z.number().min(0).max(100_000).optional(),
  })
  .strict();
export type GpsFix = z.infer<typeof GpsFixSchema>;

interface Point {
  readonly latitude: number;
  readonly longitude: number;
}

export interface LocationFixInput {
  /** The fix, and the country the hierarchy puts it in (`null`: at sea, unimported). */
  readonly gps: Point & { readonly country: string | null };
  /** What the edge said about the connection. Either half may be unknown. */
  readonly ip: { readonly country: string | null; readonly coordinates: Point | null };
  /** The device's previous fix, when one was kept. */
  readonly previous: (Point & { readonly at: Date }) | null;
  readonly now: Date;
}

export interface LocationFixAssessment {
  readonly signals: readonly LocationSpoofSignal[];
  readonly score: number;
  readonly flagged: boolean;
  /** Between the previous fix and this one; `null` without a previous fix. */
  readonly speedKmh: number | null;
  readonly jumpKm: number | null;
  /** Between the fix and the connection's point; `null` when the edge gave none. */
  readonly ipDistanceKm: number | null;
}

export function distanceKm(from: Point, to: Point): number {
  return haversineMetres(from, to) / 1_000;
}

/**
 * Assess one fix. An unknown half of any comparison raises nothing: the check
 * reports what it can see, and "the edge sent no country" is not evidence.
 */
export function assessLocationFix(
  input: LocationFixInput,
  rules: LocationSpoofRules,
): LocationFixAssessment {
  const signals: LocationSpoofSignal[] = [];

  let speedKmh: number | null = null;
  let jumpKm: number | null = null;
  if (input.previous !== null) {
    jumpKm = distanceKm(input.previous, input.gps);
    const hours = (input.now.getTime() - input.previous.at.getTime()) / 3_600_000;
    // A second fix at the same instant (or a clock that went backwards) has no
    // finite speed; any jump that far is then impossible by definition.
    speedKmh = hours > 0 ? jumpKm / hours : jumpKm > 0 ? Number.POSITIVE_INFINITY : 0;
    if (jumpKm >= rules.velocityMinDistanceKm && speedKmh > rules.maxSpeedKmh) {
      signals.push('impossible_velocity');
    }
  }

  if (
    input.gps.country !== null &&
    input.ip.country !== null &&
    input.gps.country.toUpperCase() !== input.ip.country.toUpperCase()
  ) {
    signals.push('ip_country_mismatch');
  }

  let ipDistanceKm: number | null = null;
  if (input.ip.coordinates !== null) {
    ipDistanceKm = distanceKm(input.ip.coordinates, input.gps);
    if (ipDistanceKm > rules.ipDistanceKm) signals.push('ip_distance');
  }

  const weightOf: Record<LocationSpoofSignal, number> = {
    impossible_velocity: rules.weights.impossibleVelocity,
    ip_country_mismatch: rules.weights.ipCountryMismatch,
    ip_distance: rules.weights.ipDistance,
  };
  const score = signals.reduce((sum, signal) => sum + weightOf[signal], 0);

  return {
    signals,
    score,
    flagged: signals.length > 0 && score >= rules.flagAt,
    speedKmh,
    jumpKm,
    ipDistanceKm,
  };
}

/** `POST /me/location/fixes` answer: whether the fix was recorded, never what was found. */
export const LocationFixReceiptSchema = z
  .object({
    accepted: z.literal(true),
  })
  .strict();
export type LocationFixReceipt = z.infer<typeof LocationFixReceiptSchema>;
