/**
 * `/api/v1/auth/sessions` — the device list and session revocation
 * (`AUTH-3`, feature map §1: "Login, log out all devices").
 *
 * Three routes, all authenticated — the only `/auth/*` ones that are, because
 * they act on a session the caller already has rather than establishing one.
 * They are in a controller of their own for exactly that reason: `@Public()` is
 * a class decorator on `AuthController`, and a route that needs a session must
 * not be one edit away from inheriting it.
 *
 * **Authorization is the `WHERE` clause, not a check afterwards.** Every query
 * `SessionService` runs here is scoped by the caller's own id, so revoking
 * another user's session by guessing a uuid answers `revoked: 0` — the same
 * answer as "no such session" and "already revoked", which is also what stops
 * the route being an existence oracle for session ids.
 *
 * **No `@Requires()`**, for the reason `/me/notifications` gives: managing your
 * own sessions is not a plan capability and `FEATURE_KEYS` has no entry for
 * one. The `can()` decorator arrives with P14.
 */

import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

import { AuthThrottle } from '../../security/throttle-buckets.js';
import { CurrentUser } from './current-user.decorator.js';
import { SessionListDto, SessionRevocationDto, SessionSummaryDto } from './dto/auth.dto.js';
import type { Principal } from './identity.types.js';
import { SessionService, type SessionWithDevice } from './session/session.service.js';

/** `:id` is validated as a uuid so a malformed one is a 400, not a query. */
export class SessionIdParamDto {
  @IsUUID()
  id!: string;
}

@ApiTags('auth/sessions')
@ApiBearerAuth()
@AuthThrottle()
@ApiUnauthorizedResponse({ description: 'No or invalid access token.' })
@ApiTooManyRequestsResponse({ description: 'The /auth/* rate limit was exceeded.' })
@Controller({ path: 'auth/sessions', version: '1' })
export class SessionsController {
  constructor(private readonly sessions: SessionService) {}

  @Get()
  @ApiOperation({
    summary: 'The caller’s signed-in devices (feature map §1).',
    description:
      'Every session that is neither revoked nor expired, most recently used first, each with ' +
      'the device it was opened from. No IP address appears in any form: PDD §15 makes location ' +
      'history conditional on a lawful basis, which P12 implements.',
  })
  @ApiOkResponse({ type: SessionListDto })
  async list(@CurrentUser() principal: Principal): Promise<SessionListDto> {
    const rows = await this.sessions.listActive(principal.id);
    return { sessions: rows.map((row) => toSummary(row, principal.sessionId)) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke one session.',
    description:
      'Answers `revoked: 0` for a session that is not the caller’s, does not exist, or is ' +
      'already revoked — one answer for all three, so the route cannot be used to discover ' +
      'session ids.',
  })
  @ApiOkResponse({ type: SessionRevocationDto })
  async revokeOne(
    @CurrentUser() principal: Principal,
    @Param() params: SessionIdParamDto,
  ): Promise<SessionRevocationDto> {
    return { revoked: await this.sessions.revokeOne(principal.id, params.id, 'revoked_by_user') };
  }

  @Post('revoke-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign out on every device (AUTH-3).',
    description:
      'Ends every session including this one, so the caller’s own access token stops working ' +
      'immediately rather than at its expiry — the revocation marker in Redis is what makes ' +
      'that true. `revoked` is how many sessions were ended.',
  })
  @ApiOkResponse({ type: SessionRevocationDto })
  async revokeAll(@CurrentUser() principal: Principal): Promise<SessionRevocationDto> {
    // No `except`: a user asking to be signed out everywhere means everywhere.
    // Keeping the current session alive would be the more comfortable default
    // and the wrong one — this is the button someone presses when they think
    // another party is in their account, and that party may be this session.
    return { revoked: await this.sessions.revokeAll(principal.id, 'revoke_all') };
  }
}

function toSummary(row: SessionWithDevice, currentSessionId: string): SessionSummaryDto {
  const { session, device } = row;
  return {
    id: session.id,
    current: session.id === currentSessionId,
    createdAt: session.createdAt.toISOString(),
    lastUsedAt: session.lastUsedAt.toISOString(),
    expiresAt: session.expiresAt.toISOString(),
    device:
      device === null
        ? null
        : {
            id: device.id,
            platform: device.platform,
            userAgent: device.userAgent,
            firstSeenAt: device.firstSeenAt.toISOString(),
            lastSeenAt: device.lastSeenAt.toISOString(),
          },
  };
}
