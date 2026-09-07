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
 * | `InvalidCredentialsError`    | 401    | One status and one message for both halves of a login.  |
 * | `AccountNotUsableError`      | 403    | Authenticated, then refused — not an authentication failure. |
 * | `RefreshRejectedError`       | 401    | Every reason, including reuse. Never says which.        |
 * | `SingleUseTokenRejectedError`| 410    | The link existed and is gone: expired, spent, or unknown.|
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
  UnauthorizedException,
  type HttpException,
} from '@nestjs/common';

import { PasswordPolicyError } from './crypto/password-hasher.js';
import {
  AccountNotUsableError,
  EmailAlreadyRegisteredError,
  InvalidCredentialsError,
  RefreshRejectedError,
  RegistrationClosedError,
  SingleUseTokenRejectedError,
} from './identity.types.js';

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

  if (error instanceof PasswordPolicyError) return new BadRequestException(error.message);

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

  return undefined;
}

/** Rethrow as HTTP, or rethrow as-is. Used by every `/auth/*` handler. */
export function rethrowAsHttp(error: unknown): never {
  const mapped = toHttpException(error);
  if (mapped !== undefined) throw mapped;
  throw error;
}
