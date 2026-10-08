/**
 * The port every other module authenticates through.
 *
 * CLAUDE.md, Backend: modules reach one another through "service interfaces or
 * domain events", never a repository and never a table. `identity` is the one
 * every request touches, so its exported surface is deliberately two methods —
 * *who is this token*, and *what does the device list say* — rather than the
 * dozen services behind them. Nothing outside this folder reads `users`,
 * `user_sessions` or `refresh_tokens`.
 *
 * `authenticate()` is what `JwtAuthGuard` calls. It does three things in the
 * order that makes each one cheap: verify the signature (no I/O), check the
 * revocation marker (one Redis `GET`, fails open — see `revocation-cache.ts`),
 * then read the account (one indexed PostgreSQL row). The account read is what
 * makes a suspension, a ban or a deletion take effect on the very next request
 * rather than at the token's expiry, and it is why the token carries an id
 * instead of a copy of the account's state.
 */

import { Injectable, Logger } from '@nestjs/common';

import { RbacService } from '../config/rbac/rbac.service.js';
import { AccessTokenService } from './tokens/access-token.service.js';
import type { Principal } from './identity.types.js';
import { RevocationCache } from './session/revocation-cache.js';
import { UserStore } from './user-store.service.js';

/** Why a bearer token was refused. The guard reports none of it to the caller. */
export type AuthenticationFailure =
  'invalid_token' | 'session_revoked' | 'account_unknown' | 'account_not_active';

export class AuthenticationFailedError extends Error {
  constructor(
    readonly failure: AuthenticationFailure,
    detail: string,
  ) {
    super(detail);
    this.name = 'AuthenticationFailedError';
  }
}

@Injectable()
export class IdentityService {
  private readonly logger = new Logger(IdentityService.name);

  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly revocations: RevocationCache,
    private readonly users: UserStore,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Turn a bearer token into a {@link Principal}, or throw.
   *
   * Every rejection is one error type carrying a reason for the log; the guard
   * turns all of them into the same 401 with the same body, because "your
   * session was revoked" and "that signature is wrong" told apart is
   * information an attacker can use and a legitimate client cannot.
   */
  async authenticate(token: string): Promise<Principal> {
    const claims = await this.accessTokens.verify(token).catch((error: unknown) => {
      throw new AuthenticationFailedError(
        'invalid_token',
        error instanceof Error ? error.message : 'token could not be verified',
      );
    });

    if (await this.revocations.isRevoked(claims.sessionId)) {
      throw new AuthenticationFailedError('session_revoked', `session ${claims.sessionId}`);
    }

    const user = await this.users.findById(claims.userId);
    if (user === null) {
      throw new AuthenticationFailedError('account_unknown', `user ${claims.userId}`);
    }
    if (user.status !== 'active') {
      throw new AuthenticationFailedError(
        'account_not_active',
        `user ${user.id} is ${user.status}`,
      );
    }

    return {
      id: user.id,
      userType: user.userType,
      status: user.status,
      emailVerified: user.emailVerifiedAt !== null,
      // `AUTH-2`. Read from the row this method already loaded, so the
      // `profile` module can gate Date Mode on it without reading `users`.
      phoneVerified: user.phoneVerifiedAt !== null,
      sessionId: claims.sessionId,
      // `CFG-2`, P13. One Redis `GET` for the overwhelming majority of accounts
      // that hold nothing, and read per request rather than stamped into the
      // token so a revoked role stops working on the next call.
      roles: await this.rolesOf(user.id),
      // `AUTH-7`. Straight off the token, because an impersonation's operator is
      // the one fact there is nothing server-side to look up from.
      impersonatedBy: claims.impersonatedBy,
      homeBrandId: user.homeBrandId,
    };
  }

  /**
   * The account's roles, or none.
   *
   * **Fails closed**, unlike the revocation marker one call above it. The two
   * are asymmetric on purpose: an unreachable revocation cache that refused
   * every request would turn a Redis blip into a total outage, whereas an
   * unreachable role store that *granted* roles would hand out administrative
   * power during exactly the incident when nobody is watching. So one fails
   * open and the other fails closed, and both are logged.
   */
  private async rolesOf(userId: string): Promise<readonly string[]> {
    try {
      return await this.rbac.rolesOf(userId);
    } catch (error) {
      this.logger.error(
        `could not resolve roles for ${userId}; treating the request as holding none: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return [];
    }
  }
}
