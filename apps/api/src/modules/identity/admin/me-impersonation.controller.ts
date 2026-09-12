/**
 * `DELETE /api/v1/me/impersonation` — end the impersonation this request is
 * using (`AUTH-7`).
 *
 * **It is deliberately not on `AdminUsersController`.** That controller is
 * `@AdminOnly()`, and the caller here holds a principal for the *subject* of the
 * impersonation — an ordinary account with no internal role — so the guard that
 * makes impersonation safe would refuse the only route out of it. The operator
 * would be left waiting for `security.impersonation_ttl_minutes` to elapse.
 *
 * **What authorises it is the `imp` claim on the token being used.** Nothing
 * else can produce one, the service refuses a session that carries none, and
 * the only session id the caller can name is the one they are calling with — so
 * there is no way to phrase a request that ends somebody else's impersonation.
 *
 * The stop writes the closing `admin_audit` row, attributed to the operator the
 * claim names rather than to the account being acted as.
 *
 * **No `@Requires()`**, for the same reason the route is not `@AdminOnly()`:
 * the principal is the subject's, on a plan that has nothing to do with the
 * operator's session. Gating the way out of impersonation on an entitlement
 * would make the exit depend on whose account was borrowed. P35's sweep records
 * the waiver as `self-service`.
 */

import { Controller, Delete, HttpCode, HttpStatus, NotFoundException } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../current-user.decorator.js';
import type { Principal } from '../identity.types.js';
import { ImpersonationRejectedError, ImpersonationService } from './impersonation.service.js';

@ApiTags('me')
@ApiBearerAuth()
@Controller({ path: 'me/impersonation', version: '1' })
export class MeImpersonationController {
  constructor(private readonly impersonation: ImpersonationService) {}

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Stop impersonating, using the impersonation token itself.',
    description:
      'Revokes the session immediately through the same marker the authentication guard reads ' +
      'on every request, and writes the closing admin_audit row.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'This session is not an impersonation.' })
  async stop(@CurrentUser() principal: Principal): Promise<void> {
    try {
      await this.impersonation.stop({
        id: principal.id,
        sessionId: principal.sessionId,
        impersonatedBy: principal.impersonatedBy,
      });
    } catch (error) {
      if (error instanceof ImpersonationRejectedError) {
        throw new NotFoundException(error.message);
      }
      throw error;
    }
  }
}
