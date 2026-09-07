/**
 * Turning "this user, this session" into the pair every entry point answers
 * with.
 *
 * Register, login and refresh all end the same way — mint an access token,
 * attach the refresh token the session just issued, serialise the user — and
 * writing that three times is how the three of them drift apart. It lives here
 * so there is exactly one definition of what a successful authentication looks
 * like on the wire, and `AuthSessionResponseSchema` in `@jeiger/contracts` is
 * the only thing that has to agree with it.
 */

import { Injectable } from '@nestjs/common';
import type { AuthSessionResponse, AuthTokens } from '@jeiger/contracts';

import type { User } from './entities/user.entity.js';
import { AccessTokenService } from './tokens/access-token.service.js';
import { UserStore } from './user-store.service.js';

/** The half of the answer the session layer produced. */
export interface SessionCredentials {
  readonly sessionId: string;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date;
}

@Injectable()
export class AuthResponseFactory {
  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly users: UserStore,
  ) {}

  async build(user: User, credentials: SessionCredentials): Promise<AuthSessionResponse> {
    return {
      user: this.users.toAuthenticatedUser(user),
      tokens: await this.tokens(user, credentials),
    };
  }

  async tokens(user: User, credentials: SessionCredentials): Promise<AuthTokens> {
    const access = await this.accessTokens.mint({
      userId: user.id,
      sessionId: credentials.sessionId,
      userType: user.userType,
      emailVerified: user.emailVerifiedAt !== null,
    });

    return {
      tokenType: 'Bearer',
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      refreshToken: credentials.refreshToken,
      refreshTokenExpiresAt: credentials.refreshTokenExpiresAt.toISOString(),
      sessionId: credentials.sessionId,
    };
  }
}
