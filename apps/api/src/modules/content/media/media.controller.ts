/**
 * `/api/v1/media` — upload, view, edit, delete, report.
 *
 * **No `@Requires()` on any route here**, and the reason is the one
 * `/me/notifications` and `/me/mfa` give: `FEATURE_KEYS` contains no media key,
 * because feature map §29's entitlement matrix does not sell "uploading a
 * photo" as a plan capability. Inventing one would put a product decision in
 * code that no document states — and the limits §17 *does* ask for are counts
 * per entity, which are `media.max_images_per_entity` and
 * `media.max_videos_per_entity` and are enforced in the service.
 *
 * `POST /media` is the one route in this repository that takes a file. Three
 * things about it are worth stating here rather than in a comment on the
 * handler:
 *
 *  - **The multer options come from the module, not from this decorator.**
 *    `ContentModule` registers them from `EnvService` (`MEDIA_TMP_DIR`) and
 *    `MEDIA_HARD_CEILING`, so the scratch directory is a deployment fact rather
 *    than a constant compiled into a decorator.
 *  - **A body over the ceiling is a 413 from Nest itself**, before this handler
 *    runs. The config limits (`upload.max_*_bytes`) are checked afterwards, on
 *    the landed file, and answer 413 too.
 *  - **`@RequiresIdempotencyKey()` is not on it.** That decorator is for
 *    payment and invitation endpoints, where a replay costs money or an
 *    identity; a replayed upload costs one duplicate photo the owner can
 *    delete, and demanding a header would break every plain HTML form.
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
  PayloadTooLargeException,
  Req,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import type { MediaView } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { GalleryNotVisibleError, GalleryService } from './gallery.service.js';
import {
  MediaIdParamDto,
  MediaReportDto,
  MediaResponse,
  MediaUpdateDto,
  MediaUploadDto,
} from './dto/media.dto.js';
import { ImageDecodeError } from './image-pipeline.js';
import { UploadRejectedError } from './media-file.js';
import {
  MediaForbiddenError,
  MediaLimitReachedError,
  MediaReorderMismatchError,
  MediaService,
  type MultipartFile,
} from './media.service.js';
import { MediaNotFoundError, MediaStore } from './media.store.js';
import { MediaEvents } from './media.events.js';

@ApiTags('media')
// Per route rather than on the class: `GET :id` is `@Public()`, and a
// class-level `@ApiBearerAuth()` would publish a contract telling a logged-out
// visitor that reading a product image needs a token.
@Controller({ path: 'media', version: '1' })
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly gallery: GalleryService,
    private readonly store: MediaStore,
    private readonly events: MediaEvents,
  ) {}

  @Post()
  @ApiBearerAuth()
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload one photo, video or voice note.',
    description:
      'The file’s **magic bytes** decide what it is; its name and declared content type are ' +
      'never consulted. Images are re-encoded (which strips EXIF and removes any payload ' +
      'appended to a valid header) and a thumbnail ladder is produced. Videos are accepted and ' +
      'transcoded in the background, so the response carries no variants until that finishes.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'ownerType', 'ownerId'],
      properties: {
        file: { type: 'string', format: 'binary' },
        ownerType: { type: 'string' },
        ownerId: { type: 'string', format: 'uuid' },
        caption: { type: 'string' },
        label: { type: 'string' },
        beforeAfter: { type: 'string', enum: ['before', 'after'] },
        purpose: { type: 'string', enum: ['voice'] },
      },
    },
  })
  @ApiCreatedResponse({ type: MediaResponse })
  @ApiUnsupportedMediaTypeResponse({ description: 'The bytes are not a permitted image or video.' })
  @ApiPayloadTooLargeResponse({ description: 'Over `upload.max_image_bytes` / `max_video_bytes`.' })
  @ApiForbiddenResponse({ description: 'You may not attach media to that entity.' })
  async upload(
    @CurrentUser() principal: Principal,
    @Body() body: MediaUploadDto,
    @UploadedFile() file: MultipartFile | undefined,
  ): Promise<MediaView> {
    if (!file) throw new BadRequestException('A file is required in the "file" field.');

    try {
      const row = await this.media.ingest(
        principal,
        {
          ownerType: body.ownerType,
          ownerId: body.ownerId,
          caption: body.caption,
          label: body.label,
          beforeAfter: body.beforeAfter,
          purpose: body.purpose,
        },
        file,
      );
      return this.gallery.view(row);
    } catch (error) {
      throw toHttp(error);
    }
  }

  /**
   * `GET /media/:id` — one item, with a URL per variant.
   *
   * **The principal is read off the request, not through `@CurrentUser()`.**
   * That decorator throws a 401 when `request.user` is absent, which is the
   * ordinary case on a `@Public()` route — so the route was annotated public
   * and answered `401` to every anonymous caller. `reviews.controller.ts`
   * documents the same trap and `gallery.controller.ts` avoids it the same way;
   * `JwtAuthGuard` still attaches a principal when a valid token *was*
   * supplied, so one handler serves both readers.
   *
   * Found by `apps/web`'s P29 search page, which resolves a result card's
   * `imageIds` through here for a logged-out visitor.
   */
  @Get(':id')
  @Public()
  @ApiOperation({
    summary: 'One media item, with a URL per variant.',
    description:
      'A published item carries CDN URLs; everything else carries short-TTL signed ones. An ' +
      'item that is not approved is visible only to whoever may manage the entity.',
  })
  @ApiOkResponse({ type: MediaResponse })
  @ApiNotFoundResponse()
  async item(
    @Req() request: RequestWithPrincipal,
    @Param() params: MediaIdParamDto,
  ): Promise<MediaView> {
    try {
      return await this.gallery.item(request.user ?? null, params.id);
    } catch (error) {
      throw toHttp(error);
    }
  }

  @Post(':id/view')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Record that the full-screen viewer opened this item.',
    description:
      'The signal feature map §17’s "popular photos" ranks on. Deliberately an explicit call ' +
      'rather than a side effect of reading the item: counting on a read would make browsing a ' +
      'gallery of twenty photos twenty writes, and would let anyone inflate a ranking by ' +
      'refreshing.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  async recordView(
    @CurrentUser() principal: Principal,
    @Param() params: MediaIdParamDto,
  ): Promise<void> {
    try {
      // Reading it through the gallery first is what applies the visibility
      // rule: an item nobody may see must not be countable either.
      await this.gallery.item(principal, params.id);
      await this.store.recordView(params.id);
    } catch (error) {
      throw toHttp(error);
    }
  }

  @Patch(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Change a caption, a label or a before/after role.' })
  @ApiOkResponse({ type: MediaResponse })
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: MediaIdParamDto,
    @Body() body: MediaUpdateDto,
  ): Promise<MediaView> {
    if (Object.keys(body).length === 0) {
      throw new BadRequestException('Nothing to update.');
    }
    try {
      const row = await this.media.update(principal, params.id, body);
      return await this.gallery.view(row);
    } catch (error) {
      throw toHttp(error);
    }
  }

  @Delete(':id')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete an item, its variants and the uploaded original.',
    description:
      'Reaches object storage in both buckets. The original goes too: someone who deleted a ' +
      'photo has not consented to the platform keeping the file.',
  })
  @ApiNoContentResponse()
  @ApiForbiddenResponse()
  @ApiNotFoundResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: MediaIdParamDto,
  ): Promise<void> {
    try {
      await this.media.remove(principal, params.id);
    } catch (error) {
      throw toHttp(error);
    }
  }

  @Post(':id/report')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Report an image or video (feature map §17).',
    description:
      'Writes the report and publishes `media.reported`, which P25 opens a Trust & Safety case ' +
      'from. Reporting the same item twice updates the existing report rather than filing a ' +
      'second one.',
  })
  @ApiAcceptedResponse({
    description:
      'Accepted for review. `202` rather than `201`: the report is queued for a moderator, and ' +
      'the reporter is told nothing about what happens to the item.',
  })
  @ApiNotFoundResponse()
  async report(
    @CurrentUser() principal: Principal,
    @Param() params: MediaIdParamDto,
    @Body() body: MediaReportDto,
  ): Promise<{ accepted: true }> {
    try {
      const row = await this.store.require(params.id);
      await this.store.recordReport({
        mediaId: row.id,
        reporterId: principal.id,
        reason: body.reason,
        detail: body.detail ?? null,
      });
      await this.events.reported({
        mediaId: row.id,
        ownerType: row.ownerType,
        ownerId: row.ownerId,
        reporterId: principal.id,
        reason: body.reason,
        reportCount: await this.store.countReports(row.id),
      });
      return { accepted: true };
    } catch (error) {
      throw toHttp(error);
    }
  }
}

/**
 * The module's domain errors, as status codes.
 *
 * In one function rather than a `try` per handler, because the mapping is a
 * property of the errors and not of any route — and because getting it wrong in
 * one place is how a 403 becomes a 500 that pages somebody.
 *
 * `unidentifiable` and `type_not_allowed` are **415**, not 400: the request is
 * well-formed and the *media type* is the problem, which is exactly what 415
 * means. An image bomb is **422** — we understood it and refuse to process it.
 */
export function toHttp(error: unknown): unknown {
  if (error instanceof UploadRejectedError) {
    switch (error.rejection.reason) {
      case 'unidentifiable':
      case 'type_not_allowed':
        return new UnsupportedMediaTypeException(error.message);
      case 'too_large':
        return new PayloadTooLargeException(error.message);
    }
  }
  if (error instanceof ImageDecodeError) {
    if (error.kind === 'too_many_pixels') {
      return new UnprocessableEntityException(
        'The image decodes to more pixels than `upload.max_image_pixels` allows.',
      );
    }
    // TASK-172 · q1273: an animated poster with more frames than are kept.
    if (error.kind === 'too_many_frames') return new UnprocessableEntityException(error.message);
    return new UnsupportedMediaTypeException('The image could not be decoded.');
  }
  if (error instanceof MediaLimitReachedError) {
    return new UnprocessableEntityException(error.message);
  }
  if (error instanceof MediaForbiddenError) return new ForbiddenException(error.message);
  // A gallery nobody may see is a 404, not a 403: telling an outsider that a
  // private group exists is itself a disclosure.
  if (error instanceof GalleryNotVisibleError) return new NotFoundException(error.message);
  if (error instanceof MediaNotFoundError) return new NotFoundException(error.message);
  if (error instanceof MediaReorderMismatchError) return new BadRequestException(error.message);
  return error;
}
