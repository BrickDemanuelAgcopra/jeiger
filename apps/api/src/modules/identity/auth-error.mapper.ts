/**
 * Domain error → HTTP status, in one place.
 *
 * The services throw plain domain errors so they can be called from a worker, a
 * WebSocket gateway (P24) or a test without a `ForbiddenException` in the way.
 * The translation lives here rather than in each controller because the choice
 * of status is a *contract* decision — a client branches on it — and three
 * controllers making it independently is how `/auth/login` and
 * `/auth/refresh` come to answer differently for the same situation.
 *
 * The statuses, and why each one:
 *
 * | Error                        | Status | Why                                                     |
 * |------------------------------|--------|---------------------------------------------------------|
 * | `RegistrationClosedError`    | 403    | The request is well-formed and refused by policy.       |
 * | `EmailAlreadyRegisteredError`| 409    | A conflict with existing state. See the note below.     |
 * | `PasswordPolicyError`        | 400    | The body is invalid; the message names the minimum.     |
 * | `BreachedPasswordError`      | 400    | A known-breached password (ASVS 2.1.7); choose another. |
 * | `DisplayNameRevealsPasswordError` | 400 | The name contains the password; `fieldErrors` names it. |
 * | `InvalidCredentialsError`    | 401    | One status and one message for both halves of a login.  |
 * | `AccountNotUsableError`      | 403    | Authenticated, then refused — not an authentication failure. |
 * | `RefreshRejectedError`       | 401    | Every reason, including reuse. Never says which.        |
 * | `SingleUseTokenRejectedError`| 410    | The link existed and is gone: expired, spent, or unknown.|
 * | `PhoneAlreadyRegisteredError`| 409    | Same conflict as an address; see the note below.        |
 * | `OtpRejectedError`           | 400 / 429 | The reason **is** returned; `throttled` is a 429.     |
 * | `CaptchaRejectedError`       | 400    | The bot check was not satisfied.                        |
 * | `OauthRejectedError`         | 403 / 409 | `already_linked` conflicts; the rest are refusals.   |
 * | `ModeUnavailableError`       | 403    | PDD §6 `mode`: a precondition, not a plan.              |
 * | `MfaRejectedError`           | 401 / 403 / 409 | The reason **is** returned; see below.          |
 * | `AccountLifecycleError`      | 409 / 410 | `window_expired` is 410: it existed and is gone.     |
 * | `DataRequestRejectedError`   | 404 / 409 / 410 / 429 | `cooldown` carries `retryAfterSeconds`.  |
 *
 * **The OTP reason is returned, unlike every other reason here.** A refresh
 * token or a verification link tells the caller nothing, because "expired" and
 * "never existed" told apart is a probe. A one-time code is different: the
 * caller already proved they asked for this challenge by holding its id, and
 * "wrong digits", "expired" and "out of attempts" call for three different next
 * actions. Hiding them produces a form that can only say "something went wrong".
 *
 * **The MFA reason is returned too, and for the same argument.** A caller at
 * the second-factor step has already proved they hold the password, so
 * "expired" told apart from "wrong" confirms nothing they could not confirm by
 * trying again — and the three reasons call for three different next actions.
 * The split of statuses is by *kind* of failure rather than by reason: a
 * challenge that did not verify is a 401 (authentication did not complete), a
 * capability switched off for the brand is a 403, and a request that conflicts
 * with the account's current enrolment is a 409.
 *
 * **429 for a throttled OTP.** The rate limiter's own 429s come from
 * `@nestjs/throttler`; this one is the per-phone and per-IP ceiling of PDD §15,
 * and it carries `retryAfterSeconds` in the body — a client that has to guess
 * when to retry retries immediately. In the body rather than a `Retry-After`
 * header because this mapper builds an exception and never touches a response
 * object, and the browser clients read the JSON either way.
 *
 * **409 on registration is an account-existence oracle, and it is the right
 * trade.** The alternative — answering 201 and quietly sending "someone tried
 * to register with your address" — is the privacy-preserving design, and it
 * makes every genuine typo'd registration a silent failure the user cannot
 * diagnose. Registration is also rate-limited by `@AuthThrottle()` and requires
 * a CAPTCHA from P11, which is where enumeration at scale is actually stopped.
 * The endpoints that have no such excuse — `/auth/password/forgot` and
 * `/auth/verify-email/resend` — answer 202 for every address precisely because
 * they *are* the cheap oracle.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  BreachedPasswordError,
  DisplayNameRevealsPasswordError,
  PasswordPolicyError,
} from './crypto/password-hasher.js';
import {
  AccountLifecycleError,
  AccountNotUsableError,
  CaptchaRejectedError,
  DataRequestRejectedError,
  EmailAlreadyRegisteredError,
  InvalidCredentialsError,
  MfaRejectedError,
  ModeUnavailableError,
  OauthRejectedError,
  OtpRejectedError,
  PhoneAlreadyRegisteredError,
  RefreshRejectedError,
  RegistrationClosedError,
  SingleUseTokenRejectedError,
} from './identity.types.js';

/**
 * A 429 whose body says how long to wait, in whole seconds.
 *
 * `HttpException` rather than `ThrottlerException`: the latter belongs to
 * `@nestjs/throttler` and reusing it would make this mapper depend on that
 * library's internals for an entirely different limit.
 */
function tooManyRequests(
  message: string,
  reason: string,
  retryAfterSeconds?: number,
): HttpException {
  return new HttpException(
    { message, reason, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/**
 * Map a domain error, or return `undefined` when it is not one of ours — in
 * which case the caller rethrows and the global exception filter turns it into
 * a 500, which is the correct answer for an error nobody anticipated.
 */
export function toHttpException(error: unknown): HttpException | undefined {
  if (error instanceof RegistrationClosedError) {
    // The reason is coarse by construction (`disabled | country | platform`)
    // and carries no list; see `RegistrationClosedError`.
    return new ForbiddenException({
      message: 'Registration is not available.',
      reason: error.reason,
    });
  }

  if (error instanceof EmailAlreadyRegisteredError) return new ConflictException(error.message);

  if (error instanceof PhoneAlreadyRegisteredError) return new ConflictException(error.message);

  if (error instanceof PasswordPolicyError) return new BadRequestException(error.message);

  if (error instanceof BreachedPasswordError) {
    return new BadRequestException({ message: error.message, reason: 'breached_password' });
  }

  if (error instanceof DisplayNameRevealsPasswordError) {
    return new BadRequestException({
      message: error.message,
      reason: 'display_name_is_password',
      fieldErrors: [
        {
          field: 'displayName',
          path: 'displayName',
          code: 'display_name_is_password',
          message: error.message,
        },
      ],
    });
  }

  if (error instanceof InvalidCredentialsError) return new UnauthorizedException(error.message);

  if (error instanceof AccountNotUsableError) {
    return new ForbiddenException({ message: error.message, reason: error.reason });
  }

  if (error instanceof RefreshRejectedError) {
    // Not `error.reason`: telling a caller that their token was *reused* rather
    // than merely unknown confirms it was once valid, which is the one fact the
    // party who stole it does not already have.
    return new UnauthorizedException(error.message);
  }

  if (error instanceof SingleUseTokenRejectedError) return new GoneException(error.message);

  if (error instanceof OtpRejectedError) {
    // `throttled` and `cooldown` are "come back later", which is a 429 with a
    // header; everything else is "this code is no good", which is a 400. Both
    // carry `reason`, and the OTP reasons are the one set in this file that
    // reaches the caller — see the header.
    if (error.reason === 'throttled' || error.reason === 'cooldown') {
      return tooManyRequests(error.message, error.reason, error.retryAfterSeconds);
    }
    return new BadRequestException({ message: error.message, reason: error.reason });
  }

  if (error instanceof CaptchaRejectedError) {
    return new BadRequestException({ message: error.message, reason: error.reason });
  }

  if (error instanceof OauthRejectedError) {
    // A 409 for the one reason that is a conflict with existing state — this
    // provider account already belongs to someone else — and a 403 for the
    // rest, which are policy refusals of a well-formed request.
    return error.reason === 'already_linked'
      ? new ConflictException({ message: error.message, reason: error.reason })
      : new ForbiddenException({ message: error.message, reason: error.reason });
  }

  if (error instanceof ModeUnavailableError) {
    // `reason: 'mode'` is the PDD §6 deny reason, so a client that already
    // renders `can()` decisions handles this with no new branch. The narrower
    // `blockedReason` says which precondition is missing.
    return new ForbiddenException({
      message: error.message,
      reason: 'mode',
      mode: error.mode,
      blockedReason: error.blockedReason,
    });
  }

  if (error instanceof MfaRejectedError) {
    // Three statuses for one error type, split by what the caller should do
    // about it rather than by which check failed — see the header.
    if (error.reason === 'unavailable') {
      return new ForbiddenException({ message: error.message, reason: error.reason });
    }
    if (
      error.reason === 'not_enrolled' ||
      error.reason === 'already_enrolled' ||
      error.reason === 'last_factor'
    ) {
      return new ConflictException({ message: error.message, reason: error.reason });
    }
    return new UnauthorizedException({ message: error.message, reason: error.reason });
  }

  if (error instanceof AccountLifecycleError) {
    // 410 for the one reason that is "it existed and is now gone", which is the
    // same status a spent verification link gets and for the same reason: the
    // restore window closing is not a conflict the caller can resolve.
    return error.reason === 'window_expired'
      ? new GoneException({ message: error.message, reason: error.reason })
      : new ConflictException({ message: error.message, reason: error.reason });
  }

  if (error instanceof DataRequestRejectedError) {
    if (error.reason === 'cooldown') {
      return tooManyRequests(error.message, error.reason, error.retryAfterSeconds);
    }
    if (error.reason === 'expired') {
      return new GoneException({ message: error.message, reason: error.reason });
    }
    if (error.reason === 'not_ready') {
      return new ConflictException({ message: error.message, reason: error.reason });
    }
    // `not_found` is also the answer for *another user's* request id, so the
    // route cannot be used to discover that a request exists.
    return new NotFoundException({ message: error.message, reason: error.reason });
  }

  return undefined;
}

/** Rethrow as HTTP, or rethrow as-is. Used by every `/auth/*` handler. */
export function rethrowAsHttp(error: unknown): never {
  const mapped = toHttpException(error);
  if (mapped !== undefined) throw mapped;
  throw error;
}
