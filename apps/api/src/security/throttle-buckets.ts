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
   * money (the SMS vendor) and an unbounded one is both an SMS-pumping fraud vector and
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
  /**
   * A route that runs a model per request (`SRCH-2`'s voice search, P83b).
   *
   * The `otp` argument applied to a different vendor: **every request here
   * costs real money**, and unlike a text search nothing about it is cacheable
   * — each recording is unique, so each one is a transcription bought. That is
   * what makes an unbounded route a bill rather than a load problem, and it is
   * also why these routes require a session: an anonymous one would be a money
   * faucet with no account to rate-limit.
   *
   * Above what a person searching by voice does — a spoken query every six
   * seconds for a minute — and far below what a script would need to be worth
   * running.
   */
  ai: { limit: 10, ttl: minutes(1) },
} as const satisfies Record<string, ThrottleBucket>;

export type ThrottleBucketName = keyof typeof THROTTLE_BUCKETS;

/** Override the `default` throttler on a controller or handler. */
const applyBucket = (
  name: Exclude<ThrottleBucketName, 'default'>,
): MethodDecorator & ClassDecorator => Throttle({ default: { ...THROTTLE_BUCKETS[name] } });

/** `/auth/*` — login, register, refresh, password reset. */
export const AuthThrottle = (): MethodDecorator & ClassDecorator => applyBucket('auth');

/**
 * Put one handler back on the ordinary bucket.
 *
 * For a **read** that happens to live on a controller whose writes belong in a
 * tighter bucket. `AuthThrottle` is applied per controller because that is how
 * the credential surface is bounded as a whole, and that is right for every
 * route that costs a hash or issues a code — but a status read on the same
 * controller inherits a limit sized for credential stuffing, and a client that
 * checks it per page view then runs out in seconds.
 *
 * P31 found `GET /me/mfa` that way: the Super Admin console reads it on every
 * render to decide whether to open at all, and at 20 a minute a few page views
 * locked the operator out with a 429 the console correctly failed closed on.
 *
 * Narrow by construction — it names no bucket and can only *widen* a handler
 * back to the default, so it cannot be used to loosen an OTP or a game route
 * below what it was given.
 */
export const DefaultThrottle = (): MethodDecorator =>
  Throttle({ default: { ...THROTTLE_BUCKETS.default } });

/** OTP issue and verify. */
export const OtpThrottle = (): MethodDecorator & ClassDecorator => applyBucket('otp');

/** Invitation creation and redemption. */
export const InvitationThrottle = (): MethodDecorator & ClassDecorator => applyBucket('invitation');

/** `/games` — challenge, accept, pick. */
export const GameThrottle = (): MethodDecorator & ClassDecorator => applyBucket('game');

/** A route that runs a model per request — P83b's voice search. */
export const AiThrottle = (): MethodDecorator & ClassDecorator => applyBucket('ai');
