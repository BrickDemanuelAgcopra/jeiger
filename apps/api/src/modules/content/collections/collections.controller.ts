/**
 * The collections surface — `COL-1`, feature map §18.
 *
 * ## Which routes are `@Public()`, and why so few
 *
 * Only two: a public collection by id, and any shareable collection by its
 * share slug. Everything else is somebody's list of places they mean to go, and
 * `PROF-5` treats where a person plans to be carefully everywhere else in this
 * codebase.
 *
 * Reading a **private** collection you were not invited to answers exactly like
 * an id that was never real. That is a 404 and never a 403, for the reason
 * `CollectionService`'s header gives: a 403 would confirm the collection exists.
 *
 * ## No `@Requires()` on any route, deliberately
 *
 * `FEATURE_KEYS` contains no collection key, because feature map §29's
 * entitlement matrix does not sell "saving a place" as a plan capability.
 * Inventing one would put a product decision in code that no document states —
 * the argument `BusinessSubmissionsController` and the media surface both
 * record. What §18 *does* ask for is limits, and those are `collection.*`
 * config rows enforced in the service; `collection.max_per_user` is
 * plan-scoped, so a plan can still differ without a `FeatureKey`.
 *
 * The throttler's default bucket applies to all of it (300/minute, sized so a
 * masonry scroll never trips it).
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
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  CollectionRejectedError,
  CollectionService,
  type CollectionView,
} from './collection.service.js';
import type { CollectionItemRow } from './entities/collection-item.entity.js';
import type { CollectionCollaboratorRow } from './entities/collection-membership.entity.js';
import {
  AddCollectionItemDto,
  CollaboratorListResponse,
  CollectionCollaboratorParamDto,
  CollectionIdParamDto,
  CollectionItemListResponse,
  CollectionItemParamDto,
  CollectionItemResponse,
  CollectionListResponse,
  CollectionMembershipListResponse,
  CollectionResponse,
  CreateCollectionDto,
  EditorialQueryDto,
  EntityRefQueryDto,
  InviteCollaboratorDto,
  ReportCollectionDto,
  RespondToInviteDto,
  ShareSlugParamDto,
  UpdateCollectionDto,
  UpdateCollectionItemDto,
} from './dto/collection.dto.js';

@ApiTags('collections')
@Controller({ path: 'collections', version: '1' })
export class CollectionsController {
  constructor(private readonly collections: CollectionService) {}

  /**
   * `GET /collections` — my collections, with the two defaults guaranteed.
   *
   * Declared before `:collectionId` and so are `/shared/:shareSlug` and
   * `/invitations`: `path-to-regexp` matches in declaration order, and a
   * literal segment after a parameter would be read as an id.
   */
  @Get()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Every collection this account owns.',
    description:
      'The default "Want to go" and Wishlist collections are created if they are missing, so a ' +
      'client that registers and lists in the next breath sees them.',
  })
  @ApiOkResponse({ type: CollectionListResponse })
  async listMine(@CurrentUser() principal: Principal): Promise<CollectionListResponse> {
    const views = await this.collections.listMine(principal.id);
    return { items: views.map(toCollectionResponse) };
  }

  /** `GET /collections/invitations` — collaborations waiting for an answer. */
  @Get('invitations')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Collaboration invitations waiting for this account.' })
  @ApiOkResponse({ type: CollaboratorListResponse })
  async invitations(@CurrentUser() principal: Principal): Promise<CollaboratorListResponse> {
    const rows = await this.collections.pendingInvitations(principal.id);
    return { items: rows.map(toCollaboratorResponse) };
  }

  /**
   * `GET /collections/saved?entityType=&entityId=` — which of my collections
   * already hold this.
   *
   * The state the masonry card's wishlist icon renders. One request per card
   * would be a request per card, so the client asks once for the entity it is
   * showing.
   */
  @Get('saved')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Which of my collections already hold this entity.' })
  @ApiOkResponse({ type: CollectionMembershipListResponse })
  async saved(
    @CurrentUser() principal: Principal,
    @Query() query: EntityRefQueryDto,
  ): Promise<CollectionMembershipListResponse> {
    const items = await this.collections.membershipsFor(
      principal.id,
      query.entityType,
      query.entityId,
    );
    return { items: items.map((row) => ({ collectionId: row.collectionId, kind: row.kind })) };
  }

  /**
   * `GET /collections/editorial?kind=&locationId=` — feature map §18 row 3.
   *
   * `@Public()`, because featured and city collections and Explore Weekly are
   * landing-page furniture. A slot whose collection is no longer public is
   * absent rather than a link that 404s.
   */
  @Get('editorial')
  @Public()
  @ApiOperation({ summary: 'Featured, city or Explore Weekly collections for a place.' })
  @ApiOkResponse({ type: CollectionListResponse })
  async editorial(@Query() query: EditorialQueryDto): Promise<CollectionListResponse> {
    const views = await this.collections.editorial(
      query.kind ?? 'featured',
      query.locationId ?? null,
    );
    return { items: views.map(toCollectionResponse) };
  }

  /**
   * `GET /collections/shared/:shareSlug` — the link somebody was sent.
   *
   * `@Public()`, because a share link that needed an account would not be a
   * share link. This is the *only* way to reach an `unlisted` collection:
   * knowing its id is not enough, or the slug would be decorative.
   */
  @Get('shared/:shareSlug')
  @Public()
  @ApiOperation({ summary: 'A collection by its share link.' })
  @ApiOkResponse({ type: CollectionResponse })
  @ApiNotFoundResponse({ description: 'No collection at that link, or the link has been revoked.' })
  async getShared(
    @Param() params: ShareSlugParamDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<CollectionResponse> {
    return translate(async () =>
      toCollectionResponse(
        await this.collections.getByShareSlug(params.shareSlug, viewer(request)),
      ),
    );
  }

  /**
   * `GET /collections/shared/:shareSlug/items` — what the shared collection
   * holds (P94d). By slug, because `:collectionId/items` answers by id and an
   * `unlisted` collection is not reachable that way.
   */
  @Get('shared/:shareSlug/items')
  @Public()
  @ApiOperation({ summary: 'What is saved in a collection reached by its share link.' })
  @ApiOkResponse({ type: CollectionItemListResponse })
  @ApiNotFoundResponse({ description: 'No collection at that link, or the link has been revoked.' })
  async sharedItems(
    @Param() params: ShareSlugParamDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<CollectionItemListResponse> {
    return translate(async () => {
      const items = await this.collections.itemsByShareSlug(params.shareSlug, viewer(request));
      const variants = await this.collections.itemVariants(items);
      return { items: items.map((item) => toItemResponse(item, variants.get(item.id))) };
    });
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a collection.' })
  @ApiOkResponse({ type: CollectionResponse })
  @ApiForbiddenResponse({ description: 'The per-account collection limit is spent.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateCollectionDto,
  ): Promise<CollectionResponse> {
    return translate(async () =>
      toCollectionResponse(
        await this.collections.create(principal.id, {
          name: body.name,
          ...(body.description === undefined ? {} : { description: body.description }),
          ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
        }),
      ),
    );
  }

  /**
   * `GET /collections/:collectionId` — one collection.
   *
   * `@Public()` so a public collection is readable by a logged-out visitor and
   * by a search engine. Anything else is a 404 to them.
   */
  @Get(':collectionId')
  @Public()
  @ApiOperation({ summary: 'One collection.' })
  @ApiOkResponse({ type: CollectionResponse })
  @ApiNotFoundResponse({ description: 'No such collection, or it is not visible to you.' })
  async get(
    @Param() params: CollectionIdParamDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<CollectionResponse> {
    return translate(async () =>
      toCollectionResponse(await this.collections.get(params.collectionId, viewer(request))),
    );
  }

  @Get(':collectionId/items')
  @Public()
  @ApiOperation({ summary: 'What is saved in one collection.' })
  @ApiOkResponse({ type: CollectionItemListResponse })
  async items(
    @Param() params: CollectionIdParamDto,
    @Req() request: RequestWithPrincipal,
  ): Promise<CollectionItemListResponse> {
    return translate(async () => {
      const items = await this.collections.items(params.collectionId, viewer(request));
      const variants = await this.collections.itemVariants(items);
      return { items: items.map((item) => toItemResponse(item, variants.get(item.id))) };
    });
  }

  @Patch(':collectionId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Rename, describe or change the visibility. Owner only.' })
  @ApiOkResponse({ type: CollectionResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
    @Body() body: UpdateCollectionDto,
  ): Promise<CollectionResponse> {
    return translate(async () =>
      toCollectionResponse(
        await this.collections.update(params.collectionId, principal, {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.description === undefined ? {} : { description: body.description }),
          ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
        }),
      ),
    );
  }

  @Delete(':collectionId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a collection. Owner only, and never one of the two defaults.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
  ): Promise<void> {
    return translate(async () => this.collections.delete(params.collectionId, principal));
  }

  /**
   * `POST /collections/:collectionId/share` — mint a link.
   *
   * Promotes a private collection to `unlisted` and no further: "give me a
   * link" and "make this public" are different intentions.
   */
  @Post(':collectionId/share')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mint a share link, replacing any previous one.' })
  @ApiOkResponse({ type: CollectionResponse })
  async share(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
  ): Promise<CollectionResponse> {
    return translate(async () =>
      toCollectionResponse(await this.collections.share(params.collectionId, principal)),
    );
  }

  @Delete(':collectionId/share')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke the share link and make the collection private again.',
    description: 'The slug is removed, so somebody who kept the old URL does not get back in.',
  })
  @ApiOkResponse({ type: CollectionResponse })
  async revokeShare(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
  ): Promise<CollectionResponse> {
    return translate(async () =>
      toCollectionResponse(await this.collections.revokeShare(params.collectionId, principal)),
    );
  }

  /* ----------------------------------------------------------------- items */

  @Post(':collectionId/items')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Save a business, product or event. Owner or collaborator.',
    description:
      'Idempotent: saving something already in the collection answers with the existing entry.',
  })
  @ApiOkResponse({ type: CollectionItemResponse })
  async addItem(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
    @Body() body: AddCollectionItemDto,
  ): Promise<CollectionItemResponse> {
    return translate(async () =>
      toItemResponse(
        await this.collections.addItem(params.collectionId, principal, {
          entityType: body.entityType,
          entityId: body.entityId,
          ...(body.note === undefined ? {} : { note: body.note }),
        }),
      ),
    );
  }

  @Patch(':collectionId/items/:itemId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Annotate or reorder one entry. Owner or collaborator.' })
  @ApiOkResponse({ type: CollectionItemResponse })
  async updateItem(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionItemParamDto,
    @Body() body: UpdateCollectionItemDto,
  ): Promise<CollectionItemResponse> {
    return translate(async () =>
      toItemResponse(
        await this.collections.updateItem(params.collectionId, params.itemId, principal, {
          ...(body.note === undefined ? {} : { note: body.note }),
          ...(body.position === undefined ? {} : { position: body.position }),
        }),
      ),
    );
  }

  @Delete(':collectionId/items/:itemId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove one entry. Owner or collaborator.' })
  @ApiNoContentResponse()
  async removeItem(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionItemParamDto,
  ): Promise<void> {
    return translate(async () =>
      this.collections.removeItem(params.collectionId, params.itemId, principal),
    );
  }

  /* --------------------------------------------------------- collaboration */

  @Get(':collectionId/collaborators')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Who is on this collection. Owner and collaborators only.' })
  @ApiOkResponse({ type: CollaboratorListResponse })
  async collaborators(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
  ): Promise<CollaboratorListResponse> {
    return translate(async () => {
      const rows = await this.collections.collaborators(params.collectionId, principal);
      return { items: rows.map(toCollaboratorResponse) };
    });
  }

  @Post(':collectionId/collaborators')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Invite somebody to collaborate. Owner only.' })
  @ApiNoContentResponse()
  async invite(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
    @Body() body: InviteCollaboratorDto,
  ): Promise<void> {
    return translate(async () =>
      this.collections.invite(params.collectionId, principal, body.userId),
    );
  }

  @Post(':collectionId/collaborators/me')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Accept or decline an invitation.' })
  @ApiNoContentResponse()
  async respond(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
    @Body() body: RespondToInviteDto,
  ): Promise<void> {
    return translate(async () =>
      this.collections.respondToInvite(params.collectionId, principal, body.accept),
    );
  }

  /**
   * `DELETE /collections/:collectionId/collaborators/:userId` — remove, or leave.
   *
   * One route for both, because they are the same row: the owner removing
   * somebody and that person walking away differ only in who is asking, and two
   * routes would be two chances to get the authorisation wrong.
   */
  @Delete(':collectionId/collaborators/:userId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a collaborator (owner), or leave a collection (yourself).' })
  @ApiNoContentResponse()
  async removeCollaborator(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionCollaboratorParamDto,
  ): Promise<void> {
    return translate(async () =>
      this.collections.removeCollaborator(params.collectionId, principal, params.userId),
    );
  }

  /* --------------------------------------------------------------- follows */

  @Post(':collectionId/follow')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Follow a public collection.' })
  @ApiNoContentResponse()
  async follow(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
  ): Promise<void> {
    return translate(async () => this.collections.follow(params.collectionId, principal));
  }

  @Delete(':collectionId/follow')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Stop following a collection.' })
  @ApiNoContentResponse()
  async unfollow(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
  ): Promise<void> {
    return translate(async () => this.collections.unfollow(params.collectionId, principal));
  }

  /* --------------------------------------------------------------- reports */

  @Post(':collectionId/reports')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Report a collection.',
    description: 'Reporting the same collection twice refreshes the report rather than adding one.',
  })
  @ApiNoContentResponse()
  async report(
    @CurrentUser() principal: Principal,
    @Param() params: CollectionIdParamDto,
    @Body() body: ReportCollectionDto,
  ): Promise<void> {
    return translate(async () =>
      this.collections.report(params.collectionId, principal, {
        reason: body.reason,
        ...(body.detail === undefined ? {} : { detail: body.detail }),
      }),
    );
  }
}

/**
 * The principal on a `@Public()` route, or `null`.
 *
 * `@CurrentUser()` cannot be used on one: it throws a 401 when `request.user` is
 * absent, which is exactly the ordinary case for a logged-out visitor reading a
 * public collection. `JwtAuthGuard` still attaches a principal to a public
 * route when the caller supplied a valid token, so reading the request directly
 * is what gives an anonymous read and a signed-in one the same handler — the
 * arrangement `flags.controller.ts` uses.
 */
function viewer(request: RequestWithPrincipal): Principal | null {
  return request.user ?? null;
}

export function toCollectionResponse(view: CollectionView): CollectionResponse {
  const { collection, relation } = view;
  return {
    id: collection.id,
    ownerId: collection.ownerId,
    kind: collection.kind,
    name: collection.name,
    description: collection.description,
    visibility: collection.visibility,
    // Only the owner is told the slug. A collaborator or a viewer can already
    // reach the collection; handing them the link would let them re-share
    // something the owner shared with them alone.
    shareSlug: relation === 'owner' ? collection.shareSlug : null,
    itemCount: collection.itemCount,
    followerCount: collection.followerCount,
    collaboratorCount: collection.collaboratorCount,
    relation,
    createdAt: collection.createdAt.toISOString(),
    updatedAt: collection.updatedAt.toISOString(),
  };
}

/**
 * One entry as the wire shape; `variant` (TASK-294) is the combination a
 * product entry names, read beside the row (`CollectionItemRow` maps no column
 * for it), present on the lists only.
 */
export function toItemResponse(
  item: CollectionItemRow,
  variant?: { readonly variantId: string; readonly variantLabel: string },
): CollectionItemResponse {
  return {
    ...(variant === undefined
      ? {}
      : { variantId: variant.variantId, variantLabel: variant.variantLabel }),
    id: item.id,
    collectionId: item.collectionId,
    entityType: item.entityType,
    entityId: item.entityId,
    note: item.note,
    addedBy: item.addedBy,
    position: item.position,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toCollaboratorResponse(row: CollectionCollaboratorRow) {
  return {
    userId: row.userId,
    status: row.status,
    invitedBy: row.invitedBy,
    invitedAt: row.invitedAt.toISOString(),
    respondedAt: row.respondedAt?.toISOString() ?? null,
  };
}

/**
 * Domain refusals to HTTP.
 *
 * In one place rather than a `try` per handler, and mapped by *reason* rather
 * than by message — the arrangement `products.controller.ts` records. An
 * unrecognised error is rethrown untouched so the filter reports a 500 rather
 * than this function guessing.
 */
export async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CollectionRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      if (error.reason === 'forbidden') throw new ForbiddenException(error.message);
      // A limit is a 403 with a reason the client can render, the shape every
      // other ceiling in this codebase answers with — not a 400, which reads as
      // a malformed request.
      if (error.reason === 'limit') {
        throw new ForbiddenException({ message: error.message, reason: 'quota' });
      }
      if (error.reason === 'disabled') {
        throw new ForbiddenException({ message: error.message, reason: 'flag' });
      }
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
