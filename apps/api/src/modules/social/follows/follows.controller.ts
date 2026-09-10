/**
 * The followers surface — `SOC-1`, feature map §19 row 2.
 *
 * **No `@Requires()`**, for the reason `FriendsController` gives: §29's
 * entitlement matrix sells no follow capability, and §19's Super Admin column
 * asks for "Follower limits/rules" — which are `social.follow_limits` config
 * rows, plan-scoped, so a tier can still differ without a `FeatureKey`.
 *
 * **Not behind `friends_enabled` either.** Following and befriending are
 * different features in different rows of §19, and the flag's own catalogue
 * entry names "requests, lists, friends' event activity and nearby discovery".
 * Turning friends off should not stop somebody following a business.
 *
 * The follower *list* is filtered for the viewer — accounts they cannot see are
 * dropped — while the **count is not**. The count is the public fact a card
 * renders, and silently shrinking it per viewer would make two people looking
 * at the same business see different numbers with no way to reconcile them.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  FollowDto,
  FollowerListResponse,
  FollowListResponse,
  FollowTargetParamDto,
  FollowingQueryDto,
  SocialPageQueryDto,
} from '../dto/social.dto.js';
import { resolveSocialContext } from '../social-context.js';
import { FollowRejectedError, FollowService } from './follow.service.js';

const DEFAULT_LIMIT = 25;

@ApiTags('follows')
@ApiBearerAuth()
@Controller({ path: 'follows', version: '1' })
export class FollowsController {
  constructor(private readonly follows: FollowService) {}

  /** `GET /follows` — what this account follows, of one type. */
  @Get()
  @ApiOperation({ summary: 'What this account follows.' })
  @ApiOkResponse({ type: FollowListResponse })
  async following(
    @CurrentUser() principal: Principal,
    @Query() query: FollowingQueryDto,
  ): Promise<FollowListResponse> {
    const result = await this.follows.following(principal.id, query.targetType, {
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });
    return {
      items: result.items.map((row) => ({
        targetType: row.targetType,
        targetId: row.targetId,
        followedAt: row.createdAt.toISOString(),
      })),
      total: result.total,
    };
  }

  /** `POST /follows` — follow a person, a collection or a business. */
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Follow something.',
    description:
      'Idempotent. A target type no module has claimed is refused with a 404 — see `FollowTargetRegistry`.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'No such thing to follow, or it is not reachable by you.' })
  async follow(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Body() body: FollowDto,
  ): Promise<void> {
    const context = resolveSocialContext(request);
    await this.run(async () =>
      this.follows.follow(principal.id, body.targetType, body.targetId, context),
    );
  }

  /** `DELETE /follows/:targetType/:targetId` — unfollow. */
  @Delete(':targetType/:targetId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unfollow. Unfollowing something you do not follow is not an error.' })
  @ApiNoContentResponse()
  async unfollow(
    @CurrentUser() principal: Principal,
    @Param() params: FollowTargetParamDto,
  ): Promise<void> {
    await this.follows.unfollow(principal.id, params.targetType, params.targetId);
  }

  /** `GET /follows/:targetType/:targetId/followers`. */
  @Get(':targetType/:targetId/followers')
  @ApiOperation({
    summary: 'Who follows this.',
    description:
      'The list omits accounts this viewer cannot see; the total does not, because the total is the public fact a card renders.',
  })
  @ApiOkResponse({ type: FollowerListResponse })
  async followers(
    @CurrentUser() principal: Principal,
    @Param() params: FollowTargetParamDto,
    @Query() query: SocialPageQueryDto,
  ): Promise<FollowerListResponse> {
    const result = await this.follows.followers(principal.id, params.targetType, params.targetId, {
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });
    return {
      items: result.items.map((row) => ({
        userId: row.followerId,
        followedAt: row.createdAt.toISOString(),
      })),
      total: result.total,
    };
  }

  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof FollowRejectedError)) throw error;
      switch (error.reason) {
        case 'not_found':
          throw new NotFoundException(error.message);
        case 'limit':
          throw new ForbiddenException(error.message);
        case 'self':
          throw new BadRequestException(error.message);
      }
    }
  }
}
