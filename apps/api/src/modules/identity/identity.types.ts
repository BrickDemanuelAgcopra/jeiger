/**
 * The `identity` module's own vocabulary, plus the ports it depends on.
 *
 * Two kinds of thing live here. The **principal** is what authentication
 * produces and every other module consumes — it is the shape `request.user`
 * takes, and it is deliberately the union of what the three existing readers
 * already expect (`AdminGuard`, `buildFlagContext`, `current-user.ts`) rather
 * than a fourth shape they would each have to be taught. The **errors** are
 * domain failures, mapped to HTTP by the controllers so that services stay
 * usable from a worker or a test without a `ForbiddenException` in the way.
 */

import type {
  AccountLifecycleDenyReason,
  ClientPlatform,
  MfaDenyReason,
  OauthDenyReason,
  OtpDenyReason,
  RegistrationDenyReason,
  UserMode,
  UserStatus,
  UserType,
} from '@jeiger/contracts';

/*
 * ---------------------------------------------------------------------------
 * The principal
 * ---------------------------------------------------------------------------
 */

/**
 * What `JwtAuthGuard` attaches to `request.user`.
 *
 * Every field is one the guard can establish from a verified token plus a
 * cheap lookup, and no field is one that goes stale invisibly. In particular
 * `roles` is present and empty: `AdminGuard` has read `request.user.roles`
 * since P07 and P13 is the prompt that fills it, so the shape is right today
 * and the behaviour — every `@AdminOnly()` route answers 403 — stays exactly
 * what it was.
 */
export interface Principal {
  readonly id: string;
  readonly userType: UserType;
  readonly status: UserStatus;
  readonly emailVerified: boolean;
  /**
   * `AUTH-2`'s precondition for Date Mode, on the principal rather than behind
   * a lookup.
   *
   * It is here because the `profile` module owns the toggle and must not read
   * `users` (CLAUDE.md, Backend). Putting the fact on `request.user` — which
   * the guard already builds from the row it already read — is the service
   * interface, and costs nothing: the guard loads the account on every
   * authenticated request regardless.
   *
   * It shares the property every other field here has: it cannot go stale
   * invisibly. Verifying a phone is a mutation on this account, so the very
   * next request carries the new value.
   */
  readonly phoneVerified: boolean;
  /** The session this request authenticated with; what `revoke` acts on. */
  readonly sessionId: string;
  /**
   * The role keys this account holds, at every scope (`CFG-2`, P13).
   *
   * Read per request from `RbacService`, which answers from Redis for the
   * overwhelming majority of accounts that hold none. It is *not* a token claim
   * for the reason no other authorisation fact is one: a revoked role has to
   * take effect on the next request, not when an access token happens to lapse.
   *
   * A lookup that fails resolves to an empty list — fail closed, because a role
   * grants power and an unreachable store must not hand any out.
   */
  readonly roles: readonly string[];
  /**
   * The administrator acting as this account, when the session is an
   * impersonation (`AUTH-7`); `null` for every ordinary session.
   *
   * On the principal because three things need it and none of them should have
   * to look it up: `RolesGuard` refuses every gated route to an impersonated
   * session, the activity trail attributes what happens next, and a client
   * renders the banner feature map §1 requires.
   */
  readonly impersonatedBy: string | null;
  /**
   * TASK-107b · the white-label brand the account belongs to, `null` for the
   * core (ADR-170). Read from the row `authenticate` already loads, so
   * `JwtAuthGuard` can refuse a session on another brand's storefront with no
   * second query. Optional only so the many hand-built principals in tests
   * keep compiling; `authenticate` always sets it.
   */
  readonly homeBrandId?: string | null;
}

/**
 * What the transport knows about a request, independent of who is making it.
 *
 * Assembled once per request by the controller and passed down, so no service
 * below takes an `express.Request` — which is what lets every one of them be
 * driven from a unit test with an object literal.
 */
export interface RequestContext {
  readonly ip: string | undefined;
  readonly userAgent: string | undefined;
  readonly deviceId: string | undefined;
  readonly platform: ClientPlatform | undefined;
  /** ISO-3166-1 alpha-2, when the caller stated one. P15 resolves it properly. */
  readonly country: string | undefined;
  readonly locale: string | undefined;
  /**
   * TASK-107b · the white-label brand the request resolved to (its id), `null`
   * for the core, and absent when nothing was resolved because `white_label` is
   * off. An account created by this request belongs to it, and a session may
   * only be opened or refreshed by a request for the account's own brand
   * (`sessionBrandAllowed`, ADR-170 §2).
   */
  readonly brand?: string | null | undefined;
}

/*
 * ---------------------------------------------------------------------------
 * Failures
 * ---------------------------------------------------------------------------
 */

/**
 * Registration is closed to this caller (feature map §1).
 *
 * Carries the coarse reason so a web form can say something useful, and no
 * more: naming the country list would publish the platform's rollout plan.
 */
export class RegistrationClosedError extends Error {
  constructor(readonly reason: RegistrationDenyReason) {
    super(`Registration is not available (${reason}).`);
    this.name = 'RegistrationClosedError';
  }
}

/** The address is already registered. */
export class EmailAlreadyRegisteredError extends Error {
  constructor() {
    super('That email address is already registered.');
    this.name = 'EmailAlreadyRegisteredError';
  }
}

/**
 * The number is already registered (`AUTH-1` phone path, `AUTH-2`).
 *
 * A separate error rather than a shared "identifier taken" so the client can
 * highlight the field the user must change. It is reached from two places — a
 * phone registration and adding a number to an existing account — and both are
 * behind either a completed OTP or a session, so unlike the email 409 it is not
 * a cheap enumeration oracle: proving you can receive the code is the price of
 * asking the question.
 */
export class PhoneAlreadyRegisteredError extends Error {
  constructor() {
    super('That phone number is already registered.');
    this.name = 'PhoneAlreadyRegisteredError';
  }
}

/**
 * Login failed.
 *
 * One error for "no such account" and for "wrong password", carrying no
 * distinguishing detail, because two errors — or one error with two messages —
 * is an account-existence oracle. `PasswordHasher.verifyAgainstDummy` closes
 * the timing half of the same hole.
 */
export class InvalidCredentialsError extends Error {
  constructor() {
    super('Email address or password is incorrect.');
    this.name = 'InvalidCredentialsError';
  }
}

/** The account cannot sign in: suspended, banned, deleted, or unverified. */
export class AccountNotUsableError extends Error {
  constructor(
    // `other_brand` (TASK-107b): the account belongs to another storefront. Only
    // ever raised once the credentials were proved, so it tells nobody else
    // that the account exists.
    readonly reason: 'status' | 'email_unverified' | 'other_brand',
    message: string,
  ) {
    super(message);
    this.name = 'AccountNotUsableError';
  }
}

/**
 * A refresh token was rejected.
 *
 * `familyRevoked` says whether this rejection *also* killed the session, which
 * is the reuse-detection case — the controller does not branch on it, but the
 * log line and the integration test both do.
 */
export class RefreshRejectedError extends Error {
  constructor(
    readonly reason: 'unknown' | 'expired' | 'revoked' | 'reused' | 'other_brand',
    readonly familyRevoked: boolean,
  ) {
    super('The refresh token is not valid.');
    this.name = 'RefreshRejectedError';
  }
}

/** A verification or reset link was rejected. */
export class SingleUseTokenRejectedError extends Error {
  constructor(readonly reason: 'unknown' | 'expired' | 'consumed') {
    super('That link is no longer valid.');
    this.name = 'SingleUseTokenRejectedError';
  }
}

/**
 * A one-time code was refused (`AUTH-2`).
 *
 * One error type for seven reasons, and the reason *is* returned to the caller
 * — unlike a refresh token or a verification link, where telling "expired" from
 * "never existed" would confirm a guess. Here the caller already proved they
 * asked for this challenge (they hold its id), and the difference between "the
 * digits are wrong", "it expired" and "you are out of attempts" decides whether
 * the right next action is to retype, to resend or to start again. Withholding
 * it would produce a UI that can only say "something went wrong".
 *
 * `retryAfterSeconds` is present exactly for `cooldown` and `throttled`.
 */
export class OtpRejectedError extends Error {
  constructor(
    readonly reason: OtpDenyReason,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'OtpRejectedError';
  }
}

/**
 * A CAPTCHA was required and was not satisfied (`AUTH-4`).
 *
 * `unavailable` is the provider being unreachable or misconfigured, and it is
 * still a refusal — see `captcha/captcha.service.ts` for why this fails closed.
 */
export class CaptchaRejectedError extends Error {
  constructor(readonly reason: 'missing' | 'invalid' | 'unavailable') {
    super('The bot check was not completed.');
    this.name = 'CaptchaRejectedError';
  }
}

/** A social sign-in, link or unlink was refused. See `OAUTH_DENY_REASONS`. */
export class OauthRejectedError extends Error {
  constructor(
    readonly reason: OauthDenyReason,
    message: string,
  ) {
    super(message);
    this.name = 'OauthRejectedError';
  }
}

/**
 * Date Mode cannot be turned on yet (`AUTH-5`).
 *
 * Declared here rather than in `modules/profile` because it maps to the PDD §6
 * `mode` deny reason, and `auth-error.mapper.ts` is the single place this
 * codebase decides which domain failure is which HTTP status. The `profile`
 * module throws it; nothing about that makes it identity's *data*.
 */
export class ModeUnavailableError extends Error {
  constructor(
    readonly mode: UserMode,
    readonly blockedReason: 'phone_unverified' | 'selfie_unverified',
    message: string,
  ) {
    super(message);
    this.name = 'ModeUnavailableError';
  }
}

/**
 * A second-factor step was refused (`AUTH-4`).
 *
 * The reason **is** returned, for the reason `OtpRejectedError`'s is: the
 * caller reached this step by proving they hold the password, and "those digits
 * are wrong", "the challenge expired" and "you are out of attempts" call for
 * three different next actions — retype, sign in again, use a recovery code. A
 * single opaque failure produces a screen that can only say "something went
 * wrong" to somebody locked out of their own account.
 *
 * It carries no hint about *which* factors the account holds beyond what the
 * challenge already published, and never names a passkey: the account's list of
 * devices is not something a password alone should reveal.
 */
export class MfaRejectedError extends Error {
  constructor(
    readonly reason: MfaDenyReason,
    message: string,
  ) {
    super(message);
    this.name = 'MfaRejectedError';
  }
}

/**
 * A deletion or a restore could not happen (`AUTH-6`).
 *
 * Every reason here is a statement about the account's own lifecycle that its
 * owner already knows or is entitled to know — "you already asked for this on
 * the 4th", "the 28 days are up" — so all four reach the caller. There is no
 * enumeration risk: reaching this code needs a session for the account.
 */
export class AccountLifecycleError extends Error {
  constructor(
    readonly reason: AccountLifecycleDenyReason,
    message: string,
  ) {
    super(message);
    this.name = 'AccountLifecycleError';
  }
}

/**
 * A data-subject request was refused (`AUTH-6`).
 *
 * - `cooldown` — `privacy.export_cooldown_hours` has not elapsed. GDPR
 *   Art. 12(5) permits refusing repeated requests, and an export is a full read
 *   of every store; `retryAfterSeconds` says when to come back.
 * - `not_found` — no such request for this caller. Also the answer for another
 *   user's request id, so the route is not an existence oracle.
 * - `not_ready` — the job has not finished building it yet.
 * - `expired` — the download window has closed and the object has been deleted.
 */
export class DataRequestRejectedError extends Error {
  constructor(
    readonly reason: 'cooldown' | 'not_found' | 'not_ready' | 'expired',
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'DataRequestRejectedError';
  }
}
