/**
 * `/api/v1/galleries/:ownerType/:ownerId` — feature map §17's read surface.
 *
 * Browse, popular photos and the slideshow are one route with an `order`, not
 * three: they differ by ordering and by nothing else, and three routes would be
 * three places to keep the visibility rule correct. The reorder is the only
 * mutation, and it is here rather than on `/media` because reordering is an
 * operation on the *gallery* — the whole list is the unit, which is what makes
 * it idempotent and what lets a stale client be detected.
 *
 * The reads are `@Public()`: a business's photos are on a page a logged-out
 * visitor can see, and `MediaOwnerRegistry.isVisible` is what decides that per
 * owner type — a private group answers 404 without this controller knowing what
 * a group is. `profile` currently answers "the owner only", which P18 replaces
 * with its own privacy rules.
 *
 * **The viewer comes from `@Req()`, not `@CurrentUser()`.** That is not a style
 * choice: `@CurrentUser()` throws a 401 when `request.user` is absent, which is
 * exactly the ordinary case here — so pairing it with `@Public()` made every
 * anonymous gallery read a 401 and the paragraph above a lie. P22 found it and
 * fixed it; `JwtAuthGuard` still attaches a principal to a public route when a
 * valid token is supplied, so both callers reach the same handler.
 *
 * **No `@Requires()`**, for the reason `media.controller.ts` gives.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { MediaView } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { GalleryQueryDto, MediaReorderDto, MediaResponse, OwnerParamDto } from './dto/media.dto.js';
import { GalleryService } from './gallery.service.js';
import { toHttp } from './media.controller.js';
import { MediaService } from './media.service.js';

@ApiTags('media')
@Controller({ path: 'galleries', version: '1' })
export class GalleryController {
  constructor(
    private readonly gallery: GalleryService,
    private readonly media: MediaService,
  ) {}

  @Get(':ownerType/:ownerId')
  @Public()
  @ApiOperation({
    summary: 'One entity’s gallery.',
    description:
      '`order=position` is the owner’s arrangement and what a slideshow follows; ' +
      '`order=popular` is feature map §17’s popular photos, ranked by views within ' +
      '`media.popular_window_days`; `order=recent` is newest first. A viewer who may manage the ' +
      'entity also sees items that are pending or rejected — a photo held for moderation that ' +
      'vanished from its owner’s own gallery looks like a lost upload.',
  })
  @ApiOkResponse({ type: [MediaResponse] })
  @ApiNotFoundResponse({ description: 'No such entity, or it is not visible to you.' })
  async list(
    @Req() request: RequestWithPrincipal,
    @Param() params: OwnerParamDto,
    @Query() query: GalleryQueryDto,
  ): Promise<MediaView[]> {
    try {
      return await this.gallery.gallery(request.user ?? null, {
        ownerType: params.ownerType,
        ownerId: params.ownerId,
        order: query.order ?? 'position',
        limit: query.limit,
      });
    } catch (error) {
      throw toHttp(error);
    }
  }

  @Patch(':ownerType/:ownerId/order')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Rewrite the gallery’s order.',
    description:
      'The body lists **every** item in the gallery. A partial list is a 400: applying one ' +
      'would silently push whatever it omitted to the end, and a server cannot tell a stale ' +
      'client from a deliberate subset.',
  })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'The list does not match the gallery’s contents.' })
  @ApiForbiddenResponse()
  async reorder(
    @CurrentUser() principal: Principal,
    @Param() params: OwnerParamDto,
    @Body() body: MediaReorderDto,
  ): Promise<void> {
    try {
      await this.media.reorder(principal, params.ownerType, params.ownerId, body.mediaIds);
    } catch (error) {
      throw toHttp(error);
    }
  }
}
