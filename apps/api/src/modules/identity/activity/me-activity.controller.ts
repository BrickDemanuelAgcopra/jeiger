/**
 * `/api/v1/me/activity` — your own account history (`AUTH-8`).
 *
 * "Activity/audit trail per user; login/device/location history where lawful",
 * read back to the person it is about. One route, cursor-paginated like every
 * other JEIGER list.
 *
 * **It is scoped by `principal.id` and takes no user parameter.** There is no
 * `?userId=` and no admin variant here: the support console's view of somebody
 * else's history is P13's, behind `@AdminOnly()` and audited, and adding a
 * parameter now would be one missing check away from an open endpoint.
 *
 * **`lawfulBasis` is rendered, not hidden.** A row with no location and
 * `lawfulBasis: false` beside it says "we deliberately did not record where
 * this happened"; a row with no location and no flag would look like a bug. The
 * client shows the difference, which is the whole reason the column exists.
 *
 * **No IP address, in any form.** Not even hashed — see the CQL migration.
 */

import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { DEFAULT_PAGE_SIZE } from '@jeiger/contracts';

import { AuthThrottle } from '../../../security/throttle-buckets.js';
import { CurrentUser } from '../current-user.decorator.js';
import { ActivityPageDto, ActivityQueryDto } from '../dto/account.dto.js';
import { ActivityTrailService } from './activity-trail.service.js';

@ApiTags('me/activity')
@ApiBearerAuth()
@AuthThrottle()
@ApiUnauthorizedResponse({ description: 'No or invalid access token.' })
@ApiTooManyRequestsResponse({ description: 'The /auth/* rate limit was exceeded.' })
@Controller({ path: 'me/activity', version: '1' })
export class MeActivityController {
  constructor(private readonly activity: ActivityTrailService) {}

  @Get()
  @ApiOperation({
    summary: 'Sign-ins, devices and security changes on this account (AUTH-8).',
    description:
      'Newest first. `location` is present only where a lawful basis was established for the ' +
      'country the action came from; `lawfulBasis` records that decision on every row, so an ' +
      'empty location is a fact rather than a gap.',
  })
  @ApiOkResponse({ type: ActivityPageDto })
  async list(
    @CurrentUser('id') userId: string,
    @Query() query: ActivityQueryDto,
  ): Promise<ActivityPageDto> {
    return this.activity.page(userId, query.limit ?? DEFAULT_PAGE_SIZE, query.cursor);
  }
}
