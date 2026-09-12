/**
 * `/api/v1/me/mode/dating` — the Date Mode toggle (`AUTH-5`).
 *
 * **Not `@Public()`.** A mode belongs to an account, so the global
 * `JwtAuthGuard` does the work and `@CurrentUser()` supplies both the id and
 * the `AUTH-2` precondition. Nothing here reads `users`.
 *
 * **No `@Requires()`, and that is not an omission.** CLAUDE.md asks for the
 * PDD §6 decorator on every mutating endpoint, and this is the one mutation
 * that cannot carry it without circularity: `@Requires('dating.*')` runs the
 * `mode` step, which asks whether Date Mode is on — so gating the toggle on the
 * mode it sets would make it impossible to turn on. `FEATURE_KEYS` has no key
 * for "may change your own settings" either, and inventing one would be
 * inventing a requirement. The gate this route *does* apply is `AUTH-2`'s
 * verified phone, which is the rule the documents actually state.
 *
 * **PUT rather than POST.** The body is the desired state, the operation is
 * idempotent, and a client that retries after a timeout must not toggle twice.
 */

import { Body, Controller, Get, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { rethrowAsHttp } from '../identity/auth-error.mapper.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { DatingModeService } from './dating-mode.service.js';
import { DatingModeDto, DatingModeUpdateDto } from './dto/dating-mode.dto.js';

@ApiTags('profile')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/mode', version: '1' })
export class MeDatingModeController {
  constructor(private readonly datingMode: DatingModeService) {}

  @Get('dating')
  @ApiOperation({
    summary: 'Read the Date Mode toggle and what turning it off does (AUTH-5).',
    description:
      'Carries `canEnable` and `blockedReason` so a settings screen can say "add a phone number ' +
      'to turn this on" without a failed request first, and `offEffects` so it can describe the ' +
      'consequences from the same source the server enforces them from.',
  })
  @ApiOkResponse({ type: DatingModeDto })
  async read(@CurrentUser() principal: Principal): Promise<DatingModeDto> {
    return this.datingMode.describe(actorOf(principal));
  }

  @Put('dating')
  @ApiOperation({
    summary: 'Turn Date Mode on or off (AUTH-5).',
    description:
      'Turning it **on** requires a verified phone number (`AUTH-2`); without one the answer is ' +
      '403 with `reason: "mode"` and `blockedReason: "phone_unverified"`. Turning it **off** is ' +
      'never blocked. Idempotent: setting it to what it already is changes nothing and publishes ' +
      'no event.',
  })
  @ApiOkResponse({ type: DatingModeDto })
  @ApiForbiddenResponse({
    description: 'Date Mode needs a verified phone number. `reason: "mode"`.',
  })
  async update(
    @CurrentUser() principal: Principal,
    @Body() body: DatingModeUpdateDto,
  ): Promise<DatingModeDto> {
    try {
      return await this.datingMode.set(actorOf(principal), body.enabled);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }
}

/**
 * The principal, narrowed to what the service needs.
 *
 * `country` is not on `Principal` — P15 resolves geo — so the config row falls
 * back to its global value, which is the correct behaviour until there is a
 * country to resolve at.
 */
function actorOf(principal: Principal): { userId: string; phoneVerified: boolean } {
  return { userId: principal.id, phoneVerified: principal.phoneVerified };
}
