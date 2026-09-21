/**
 * `/api/v1/admin/media` — feature map §17's "Moderation queue" column.
 *
 * The console a Content Moderator works: what is waiting, what was rejected and
 * why, and the two decisions. Every route carries `@AdminOnly()` **and** names
 * its permission, which is what `test/admin-routes.e2e.test.ts` sweeps for —
 * `@AdminOnly()` on its own is sixteen roles wide, and the Read-only Auditor is
 * derived as every non-mutating internal permission, so a route that named
 * nothing would be inside a grant that is supposed to read and never write.
 *
 * `permission.content.moderate` is the permission P13 catalogued for exactly
 * this ("Work the content moderation queue and act on reported media and
 * posts"), and `content_moderator` is the role that holds it.
 *
 * **Every decision writes `admin_audit`.** A rejection is a user-visible
 * accusation and a deletion is irreversible; both have to be answerable for
 * later, and `AuditService.record` is the only way that log is written.
 *
 * **No `@Requires()`.** PDD §6's `can()` gates *user* capabilities — plans,
 * quotas, modes — and an internal role is not one, as `/admin/config`,
 * `/admin/flags`, `/admin/plans` and `/admin/roles` each say in the same words.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { fieldErrorsFromZod, MediaDecisionSchema, type MediaView } from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AuditService } from '../../config/audit.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  MediaDecisionDto,
  MediaIdParamDto,
  MediaResponse,
  ModerationQueueQueryDto,
  ModerationQueueResponse,
} from './dto/media.dto.js';
import { GalleryService } from './gallery.service.js';
import { MEDIA_AUDIT_ACTIONS, MEDIA_AUDIT_ENTITY_TYPE } from './media.constants.js';
import { toHttp } from './media.controller.js';
import { MediaService } from './media.service.js';
import { MediaStore } from './media.store.js';

@ApiTags('admin/media')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/media', version: '1' })
export class AdminMediaController {
  constructor(
    private readonly media: MediaService,
    private readonly gallery: GalleryService,
    private readonly store: MediaStore,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'The moderation queue.',
    description:
      'Oldest first, so nothing starves. `status=rejected` is how a moderator reviews what the ' +
      'automated pipeline turned down — which is the only way anyone finds out that a rule is ' +
      'too aggressive.',
  })
  @ApiOkResponse({ type: ModerationQueueResponse })
  async queue(@Query() query: ModerationQueueQueryDto): Promise<ModerationQueueResponse> {
    const [rows, total] = await this.store.queue(
      query.status ?? 'pending',
      query.limit ?? 20,
      query.offset ?? 0,
    );
    return {
      items: (await Promise.all(
        rows.map(async (row) => this.gallery.view(row)),
      )) as MediaResponse[],
      total,
    };
  }

  @Get(':id')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'One item, whatever its state, with the pipeline’s reasoning.',
  })
  @ApiOkResponse({ type: MediaResponse })
  @ApiNotFoundResponse()
  async item(@Param() params: MediaIdParamDto): Promise<MediaView> {
    try {
      return await this.gallery.view(await this.store.require(params.id));
    } catch (error) {
      throw toHttp(error);
    }
  }

  @Post(':id/decision')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Approve or reject.',
    description:
      'Approving an item whose owner type is in `media.public_owner_types` copies its variants ' +
      'to the public bucket; rejecting one that was already there removes them. A rejection ' +
      'must carry a note — an accusation with no reason cannot be appealed.',
  })
  @ApiOkResponse({ type: MediaResponse })
  @ApiNotFoundResponse()
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: MediaIdParamDto,
    @Body() body: MediaDecisionDto,
  ): Promise<MediaView> {
    const parsed = MediaDecisionSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      const before = await this.store.require(params.id);
      const row = await this.media.decide(
        params.id,
        parsed.data.status,
        principal.id,
        parsed.data.note,
        parsed.data.sensitive,
      );

      await this.audit.record({
        actorId: principal.id,
        action:
          parsed.data.status === 'approved'
            ? MEDIA_AUDIT_ACTIONS.approve
            : MEDIA_AUDIT_ACTIONS.reject,
        entityType: MEDIA_AUDIT_ENTITY_TYPE,
        entityId: params.id,
        // P85a: the blur is part of the decision, so it is part of the receipt.
        before: {
          status: before.status,
          published: before.published,
          sensitive: before.sensitive,
        },
        after: {
          status: row.status,
          published: row.published,
          sensitive: row.sensitive,
          note: parsed.data.note ?? null,
        },
      });

      return await this.gallery.view(row);
    } catch (error) {
      throw toHttp(error);
    }
  }

  @Delete(':id')
  @RequiresPermission('permission.content.moderate')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove an item outright, objects included.',
    description:
      'For content that must not remain even as private moderation evidence. The audit row is ' +
      'written **before** the deletion, so the receipt survives a failure halfway through — the ' +
      'ordering `ErasureService` uses, for the same reason.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: MediaIdParamDto,
  ): Promise<void> {
    try {
      const row = await this.store.require(params.id);
      await this.audit.record({
        actorId: principal.id,
        action: MEDIA_AUDIT_ACTIONS.delete,
        entityType: MEDIA_AUDIT_ENTITY_TYPE,
        entityId: row.id,
        before: {
          ownerType: row.ownerType,
          ownerId: row.ownerId,
          status: row.status,
          originalKey: row.originalKey,
        },
        after: null,
      });
      await this.media.deleteRowAndObjects(row);
    } catch (error) {
      throw toHttp(error);
    }
  }
}
