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
  ClientPlatform,
  RegistrationDenyReason,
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
  /** The session this request authenticated with; what `revoke` acts on. */
  readonly sessionId: string;
  /** P13. Empty until then, and `AdminGuard` treats empty as "no admin". */
  readonly roles: readonly string[];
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
    readonly reason: 'status' | 'email_unverified',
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
    readonly reason: 'unknown' | 'expired' | 'revoked' | 'reused',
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
