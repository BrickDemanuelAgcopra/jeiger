/**
 * Rate-limit buckets, and the decorators that apply the strict ones.
 *
 * CLAUDE.md requires "stricter [limits] on `/auth/*`, OTP, invitations,
 * `/games`". Two things shape how that is expressed here:
 *
 * **One registered throttler, overridden per route.** `@nestjs/throttler`
 * applies *every* named throttler to *every* route, so registering `auth`,
 * `otp`, `invitation` and `game` as named throttlers would subject the masonry
 * feed to the OTP limit. Instead one throttler named `default` is registered
 * (see `throttling.module.ts`) and the strict routes override its `limit`/`ttl`
 * through `@Throttle({ default: … })`.
 *
 * **The decorators exist before their controllers do.** `/auth/*` arrives in
 * P10 and `/games` later still. Defining the buckets now means the controller
 * author reaches for `@OtpThrottle()` rather than inventing a number, and the
 * limits are reviewable in one place instead of scattered across modules.
 *
 * These are a security control, not a product rule, so they are constants here
 * rather than PDD §21 `config` rows — an operator tightening a limit under
 * attack should not be waiting on a config write that a tenant could read.
 */

import { seconds, Throttle, minutes, hours } from '@nestjs/throttler';

export interface ThrottleBucket {
  readonly limit: number;
  readonly ttl: number;
}

export const THROTTLE_BUCKETS = {
  /** Ordinary browsing: generous enough that a masonry scroll never trips it. */
  default: { limit: 300, ttl: minutes(1) },
  /**
   * Login, register, refresh, password reset. Tight enough to make credential
   * stuffing expensive while leaving room for a person mistyping a password.
   */
  auth: { limit: 20, ttl: minutes(1) },
  /**
   * OTP issue and verify. The tightest bucket: every request here costs real
   * money (Twilio) and an unbounded one is both an SMS-pumping fraud vector and
   * a brute-force path against a six-digit code.
   */
  otp: { limit: 5, ttl: minutes(5) },
  /**
   * Invitation creation and token redemption (PDD §15: single-use, hashed,
   * expiring). Bounds invitation spam and token guessing, while staying above
   * what a legitimate organizer needs: PDD §21 caps a Meetup Event at
   * `event.max_participants` (default 50), so anything at or below that would
   * make inviting a full event impossible.
   */
  invitation: { limit: 120, ttl: hours(1) },
  /**
   * `/games`: challenge, accept, pick submission. Above a human's rate of play
   * but far below what a script would need to farm cycles.
   */
  game: { limit: 60, ttl: seconds(60) },
} as const satisfies Record<string, ThrottleBucket>;

export type ThrottleBucketName = keyof typeof THROTTLE_BUCKETS;

/** Override the `default` throttler on a controller or handler. */
const applyBucket = (
  name: Exclude<ThrottleBucketName, 'default'>,
): MethodDecorator & ClassDecorator => Throttle({ default: { ...THROTTLE_BUCKETS[name] } });

/** `/auth/*` — login, register, refresh, password reset. */
export const AuthThrottle = (): MethodDecorator & ClassDecorator => applyBucket('auth');

/** OTP issue and verify. */
export const OtpThrottle = (): MethodDecorator & ClassDecorator => applyBucket('otp');

/** Invitation creation and redemption. */
export const InvitationThrottle = (): MethodDecorator & ClassDecorator => applyBucket('invitation');

/** `/games` — challenge, accept, pick. */
export const GameThrottle = (): MethodDecorator & ClassDecorator => applyBucket('game');
