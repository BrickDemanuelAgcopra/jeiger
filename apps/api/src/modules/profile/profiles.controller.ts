/**
 * `/api/v1/profiles/:userId` — somebody else's profile (`PROF-1`, `PROF-5`).
 *
 * The one route the whole privacy design exists for, and it is deliberately
 * thin: `ProfilePrivacyService` decides what a viewer may see, and this hands
 * over the result.
 *
 * **Not `@Public()`.** `PROF-1` calls the profile "unified public" and feature
 * map §2 says nothing about a logged-out visitor, while the profile carries
 * dating answers — so the direction that cannot be taken back is the one that
 * is not shipped. Signed-in accounts see profiles; a logged-out visitor gets
 * 401 from the global guard before this handler runs. Opening it is one
 * decision and a config row away (PRD §12 question 51).
 *
 * **A profile that is not visible is a 404, not a 403.** "There is a profile
 * here that you may not see" is itself a disclosure — it confirms an account
 * exists at that id and, once P24 registers blocks, that somebody blocked the
 * caller. The gallery route already takes this position for the same reason.
 *
 * **No `@Requires()`**, for the reason `me-profile.controller.ts` gives:
 * `FEATURE_KEYS` sells no profile capability, and this route mutates nothing.
 */

import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { ProfilePreview } from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { ProfilePreviewResponse, ProfileUserIdParamDto } from './dto/profile.dto.js';
import { ProfileNotVisibleError, ProfileService } from './profile.service.js';

@ApiTags('profile')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'profiles', version: '1' })
export class ProfilesController {
  constructor(private readonly profiles: ProfileService) {}

  @Get(':userId')
  @ApiOperation({
    summary: 'One profile, as this viewer may see it.',
    description:
      'Field-level privacy is applied by dropping answers, never by flagging them: "this ' +
      'profile has an ethnicity you cannot see" is itself the disclosure the setting exists to ' +
      'prevent. `viewerRelation` says which audience the response was rendered for.',
  })
  @ApiOkResponse({ type: ProfilePreviewResponse })
  @ApiNotFoundResponse({ description: 'No such profile, or it is not visible to you.' })
  async read(
    @CurrentUser() principal: Principal,
    @Param() params: ProfileUserIdParamDto,
  ): Promise<ProfilePreview> {
    try {
      return await this.profiles.preview(principal.id, params.userId);
    } catch (error) {
      if (error instanceof ProfileNotVisibleError) throw new NotFoundException(error.message);
      throw error;
    }
  }
}
