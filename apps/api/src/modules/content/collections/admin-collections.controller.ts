/**
 * The editorial half of feature map §18 row 3 — featured and city collections,
 * and Explore Weekly (`COL-1`, `CMS-1`'s hook).
 *
 * A slot is a curator pinning a **public** collection, optionally to a place,
 * optionally for a window, and always with a stated reason. That is the whole
 * of what P22 ships here; the "recommendation engine" the same row names is
 * P83's, and a score invented now would be a weight no document states.
 *
 * The consumer read (`GET /collections/editorial`) is on `CollectionsController`
 * rather than here, because it is a public browse and this controller is
 * `@AdminOnly()`.
 *
 * **Every route carries `@AdminOnly()` *and* names its permission.**
 * `@AdminOnly()` alone is sixteen roles wide, and the Read-only Auditor is
 * derived as every internal permission whose `mutating` flag is false — so a
 * mutating route gated only by "somebody who works here" is a route the auditor
 * can reach. `test/admin-routes.e2e.test.ts` sweeps the shipped router for
 * exactly this.
 *
 * `permission.content.moderate` rather than a new key: feature map §38 gives
 * the Content Moderator "content moderation queue" and §18's Super Admin column
 * puts editorial curation and moderation in the same cell. A second key would
 * be a second role nobody named — the argument
 * `permission.business.verify`'s description records.
 *
 * Every mutation writes `admin_audit` **inside its own transaction**, so the
 * change and the record of it commit or roll back together.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CollectionEditorialSlotCreateSchema, isListed } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { CollectionStore } from './collection.store.js';
import {
  CreateEditorialSlotDto,
  EditorialSlotIdParamDto,
  EditorialSlotListResponse,
  EditorialSlotQueryDto,
  EditorialSlotResponse,
} from './dto/collection.dto.js';
import type { CollectionEditorialSlotRow } from './entities/collection-editorial-slot.entity.js';

@ApiTags('admin-collections')
@Controller({ path: 'admin/collections', version: '1' })
@AdminOnly()
export class AdminCollectionsController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: CollectionStore,
    private readonly audit: AuditService,
  ) {}

  @Get('editorial')
  @RequiresPermission('permission.content.moderate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Every editorial slot, live or not.' })
  @ApiOkResponse({ type: EditorialSlotListResponse })
  async list(@Query() query: EditorialSlotQueryDto): Promise<EditorialSlotListResponse> {
    const rows = await this.store.listSlots(query.kind);
    const filtered =
      query.locationId === undefined
        ? rows
        : // A slot with no location is global and applies here too, which is
          // what an editor previewing a city needs to see.
          rows.filter((row) => row.locationId === null || row.locationId === query.locationId);
    return { items: filtered.map(toSlotResponse) };
  }

  /**
   * Pin a collection.
   *
   * The collection must exist and be **public**. Pinning an unlisted or private
   * list would put a link on a landing page that answers 404 to everyone who
   * follows it — a promise the editorial surface cannot keep.
   */
  @Post('editorial')
  @RequiresPermission('permission.content.moderate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Pin a public collection to a featured, city or weekly slot.' })
  @ApiOkResponse({ type: EditorialSlotResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateEditorialSlotDto,
  ): Promise<EditorialSlotResponse> {
    // The DTO validated the fields; this validates the *combinations* — a city
    // slot naming no city, and a window that ends before it starts — which
    // `class-validator` cannot state cleanly and which the database also
    // refuses. Checking here turns a constraint violation into a 400 that says
    // which field is wrong.
    const parsed = CollectionEditorialSlotCreateSchema.safeParse({
      kind: body.kind,
      collectionId: body.collectionId,
      ...(body.locationId === undefined ? {} : { locationId: body.locationId }),
      ...(body.position === undefined ? {} : { position: body.position }),
      reason: body.reason,
      ...(body.startsAt === undefined ? {} : { startsAt: body.startsAt }),
      ...(body.endsAt === undefined ? {} : { endsAt: body.endsAt }),
    });
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'That editorial slot is not valid.',
      );
    }

    const collection = await this.store.findById(body.collectionId);
    if (collection === null) throw new NotFoundException('No such collection.');
    if (!isListed(collection.visibility)) {
      throw new BadRequestException(
        'Only a public collection can be featured. This one is not visible to everybody.',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const slot = await this.store.createSlot(
        {
          kind: body.kind,
          collectionId: body.collectionId,
          locationId: body.locationId ?? null,
          position: body.position ?? 0,
          reason: body.reason,
          startsAt: body.startsAt === undefined ? null : new Date(body.startsAt),
          endsAt: body.endsAt === undefined ? null : new Date(body.endsAt),
          createdBy: principal.id,
        },
        manager,
      );

      await this.audit.record(
        {
          actorId: principal.id,
          action: 'collection.editorial.create',
          entityType: 'collection_editorial_slot',
          entityId: slot.id,
          before: null,
          after: toSlotResponse(slot),
        },
        manager,
      );

      return toSlotResponse(slot);
    });
  }

  @Delete('editorial/:slotId')
  @RequiresPermission('permission.content.moderate')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unpin a collection.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: EditorialSlotIdParamDto,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const slot = await this.store.slotById(params.slotId, manager);
      if (slot === null) throw new NotFoundException('No such editorial slot.');

      await this.store.deleteSlot(params.slotId, manager);
      await this.audit.record(
        {
          actorId: principal.id,
          action: 'collection.editorial.delete',
          entityType: 'collection_editorial_slot',
          entityId: slot.id,
          before: toSlotResponse(slot),
          after: null,
        },
        manager,
      );
    });
  }
}

export function toSlotResponse(slot: CollectionEditorialSlotRow): EditorialSlotResponse {
  return {
    id: slot.id,
    kind: slot.kind,
    collectionId: slot.collectionId,
    locationId: slot.locationId,
    position: slot.position,
    reason: slot.reason,
    startsAt: slot.startsAt?.toISOString() ?? null,
    endsAt: slot.endsAt?.toISOString() ?? null,
  };
}
