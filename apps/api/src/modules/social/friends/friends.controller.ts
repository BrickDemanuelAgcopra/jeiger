/**
 * The friends surface — `SOC-1`, feature map §19 row 1.
 *
 * ## No `@Requires()` on any route, deliberately
 *
 * `FEATURE_KEYS` contains no friends key, because feature map §29's entitlement
 * matrix does not sell befriending as a plan capability. Inventing one would
 * put a product decision in code that no document states — the argument
 * `BusinessSubmissionsController`, `CollectionsController` and the media
 * surface all record. What §19 *does* ask for is limits and a kill switch:
 * the limits are `social.*` config rows enforced in the service, and the kill
 * switch is the `friends_enabled` **feature flag**, which every route here
 * checks. A flag is the right home for it — feature map §19 lists "disable" in
 * the Super Admin column and P08 catalogued the key for that sentence — and the
 * refusal is a 403 with `details.reason = 'flag'`, which is what the PDD §6
 * pipeline answers when its own step 1 says no.
 *
 * ## Nothing here reads somebody else's friend list
 *
 * There is no `GET /users/:id/friends`. No document asks for one, and a social
 * graph that is public by default is not a privacy setting anybody chose. The
 * only lists are this account's own.
 *
 * The throttler's default bucket applies to all of it (300/minute).
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  PEOPLE_DISCOVERY,
  type PeopleDiscovery,
} from '../../profile/discovery/people-discovery.port.js';
import { BlockStore } from '../blocks/block.store.js';
import {
  ActivityQueryDto,
  FriendActivityListResponse,
  FriendListQueryDto,
  FriendListResponse,
  FriendRequestDto,
  FriendStateResponse,
  NearbyListResponse,
  NearbyQueryDto,
  PendingQueryDto,
  UserIdParamDto,
} from '../dto/social.dto.js';
import { MessagingRulesService } from '../messaging/messaging-rules.service.js';
import { resolveSocialContext } from '../social-context.js';
import { FriendActivityRegistry } from './friend-activity.registry.js';
import { FriendRejectedError, FriendService } from './friend.service.js';
import { FriendStore, type FriendView } from './friend.store.js';

const DEFAULT_LIMIT = 25;

@ApiTags('friends')
@ApiBearerAuth()
@Controller({ path: 'friends', version: '1' })
export class FriendsController {
  constructor(
    private readonly friends: FriendService,
    private readonly friendStore: FriendStore,
    private readonly blocks: BlockStore,
    private readonly rules: MessagingRulesService,
    private readonly activity: FriendActivityRegistry,
    @Inject(PEOPLE_DISCOVERY) private readonly discovery: PeopleDiscovery,
  ) {}

  /**
   * `GET /friends` — my friends.
   *
   * Declared before every parameterised route below, because `path-to-regexp`
   * matches in declaration order and a literal segment after a parameter would
   * be read as an id.
   */
  @Get()
  @ApiOperation({ summary: 'This account’s friendships, in one state.' })
  @ApiOkResponse({ type: FriendListResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Query() query: FriendListQueryDto,
  ): Promise<FriendListResponse> {
    const context = resolveSocialContext(request);
    return this.run(async () => {
      const result = await this.friends.list(
        principal.id,
        query.state ?? 'accepted',
        { limit: query.limit ?? DEFAULT_LIMIT, offset: query.offset ?? 0 },
        context,
      );
      return { items: result.items.map(toFriendResponse), total: result.total };
    });
  }

  /** `GET /friends/requests` — waiting for an answer, in either direction. */
  @Get('requests')
  @ApiOperation({ summary: 'Friend requests waiting for an answer.' })
  @ApiOkResponse({ type: FriendListResponse })
  async requests(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Query() query: PendingQueryDto,
  ): Promise<FriendListResponse> {
    const context = resolveSocialContext(request);
    return this.run(async () => {
      const result = await this.friends.pending(
        principal.id,
        query.direction ?? 'incoming',
        { limit: query.limit ?? DEFAULT_LIMIT, offset: query.offset ?? 0 },
        context,
      );
      return { items: result.items.map(toFriendResponse), total: result.total };
    });
  }

  /**
   * `GET /friends/activity` — what my friends have been up to (§19 row 1).
   *
   * `sources` is part of the response rather than a log line: an empty feed
   * because no module contributes activity and an empty feed because these
   * friends have been quiet are different facts, and a client rendering an
   * empty state should be able to tell them apart. Nothing contributes until
   * P43.
   */
  @Get('activity')
  @ApiOperation({ summary: 'Recent activity from this account’s friends.' })
  @ApiOkResponse({ type: FriendActivityListResponse })
  async activityFeed(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Query() query: ActivityQueryDto,
  ): Promise<FriendActivityListResponse> {
    const context = resolveSocialContext(request);
    return this.run(async () => {
      const items = await this.friends.activityOfFriends(
        principal.id,
        query.limit ?? DEFAULT_LIMIT,
        context,
      );
      return { items: [...items], sources: this.activity.claimed() };
    });
  }

  /**
   * `GET /friends/nearby` — people near me (§19 row 1, "nearby discovery").
   *
   * Excludes everyone already connected or blocked, so the list is people to
   * *meet*. The distance is between two cities' centroids: `PROF-5` treats
   * where a person is carefully everywhere else in this codebase, and a
   * friends-nearby search that resolved to a street would be a live location
   * share nobody agreed to.
   */
  @Get('nearby')
  @ApiOperation({ summary: 'Accounts whose home city is near this one’s.' })
  @ApiOkResponse({ type: NearbyListResponse })
  async nearby(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Query() query: NearbyQueryDto,
  ): Promise<NearbyListResponse> {
    const context = resolveSocialContext(request);
    return this.run(async () => {
      // The flag governs the whole of §19 row 1, this route included.
      await this.friends.assertEnabled(context);

      const [radiusKm, limit, friendIds, blockedIds] = await Promise.all([
        this.rules.nearbyRadiusKm(query.radiusKm, context.config),
        this.rules.nearbyResultLimit(context.config),
        this.friendStore.friendIds(principal.id),
        this.blocks.idsBlockedWith(principal.id),
      ]);

      const items = await this.discovery.nearby({
        userId: principal.id,
        radiusKm,
        limit,
        excludeUserIds: [...friendIds, ...blockedIds],
      });
      return { items: [...items] };
    });
  }

  /** `POST /friends/requests` — ask to be somebody's friend. */
  @Post('requests')
  @ApiOperation({
    summary: 'Ask to be somebody’s friend.',
    description:
      'Asking somebody who has already asked you accepts their request instead — a person who has looked at a request and asked back has agreed, and telling them "they already asked you" would be true and useless.',
  })
  @ApiOkResponse({ type: FriendStateResponse })
  @ApiConflictResponse({ description: 'Already friends, or already asked.' })
  @ApiNotFoundResponse({ description: 'No such account, or it is not reachable by you.' })
  async request(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Body() body: FriendRequestDto,
  ): Promise<FriendStateResponse> {
    const context = resolveSocialContext(request);
    return this.run(async () => ({
      state: await this.friends.request(principal.id, body.userId, context),
    }));
  }

  /** `POST /friends/requests/:userId/accept`. */
  @Post('requests/:userId/accept')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Accept a friend request.' })
  @ApiNoContentResponse()
  async accept(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Param() params: UserIdParamDto,
  ): Promise<void> {
    const context = resolveSocialContext(request);
    await this.run(async () => this.friends.accept(principal.id, params.userId, context));
  }

  /**
   * `POST /friends/requests/:userId/decline`.
   *
   * The same route withdraws your own request — the service tells the two apart
   * by who asked, and moves a withdrawal to `removed` rather than `declined` so
   * the re-request cool-off does not apply to somebody who simply changed their
   * mind.
   */
  @Post('requests/:userId/decline')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Decline a friend request, or withdraw your own.' })
  @ApiNoContentResponse()
  async decline(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Param() params: UserIdParamDto,
  ): Promise<void> {
    const context = resolveSocialContext(request);
    await this.run(async () => this.friends.decline(principal.id, params.userId, context));
  }

  /** `DELETE /friends/:userId` — unfriend. Either side, at any time. */
  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unfriend.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal,
    @Param() params: UserIdParamDto,
  ): Promise<void> {
    const context = resolveSocialContext(request);
    await this.run(async () => this.friends.remove(principal.id, params.userId, context));
  }

  /**
   * Map the service's refusals onto status codes, in one place.
   *
   * **`disabled` is a 403 carrying `details.reason = 'flag'`** — the PDD §6
   * vocabulary, and the same shape `@Requires()` produces when step 1 of the
   * pipeline refuses. A client already knows to render `flag` as a hidden
   * control rather than an upgrade prompt, so the flag being off looks to it
   * like every other capability that is not available here.
   *
   * It was a 503 first, and running it by hand is what corrected that:
   * `AllExceptionsFilter` replaces the message of **every** 5xx with
   * `An unexpected error occurred.` — deliberately, so an internal failure
   * cannot leak a cause — which left the refusal with a status and nothing
   * else. A 5xx also says "this is our fault, retry"; a disabled feature is
   * neither.
   */
  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof FriendRejectedError)) throw error;
      switch (error.reason) {
        case 'disabled':
          throw new ForbiddenException({ message: error.message, reason: 'flag' });
        case 'not_found':
        case 'not_pending':
          throw new NotFoundException(error.message);
        case 'exists':
          throw new ConflictException(error.message);
        case 'cooloff':
        case 'friends_max':
        case 'pending_max':
          throw new ForbiddenException(error.message);
        case 'self':
        case 'invalid_transition':
          throw new BadRequestException(error.message);
      }
    }
  }
}

function toFriendResponse(view: FriendView): {
  userId: string;
  state: FriendView['state'];
  requestedBy: string;
  requestedAt: string;
  respondedAt: string | null;
} {
  return {
    userId: view.userId,
    state: view.state,
    requestedBy: view.requestedBy,
    requestedAt: view.requestedAt.toISOString(),
    respondedAt: view.respondedAt?.toISOString() ?? null,
  };
}
