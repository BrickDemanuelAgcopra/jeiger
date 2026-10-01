/**
 * §40 Enterprise & Networks ▸ Segments (P100g · `NET-1`; feature map §27 row
 * 3, §32): every saved segment, for the Super Admin.
 *
 * Read-only. A segment is its group's or network's own list, and changing one
 * is that subject's organizers' act through `/broadcast-segments`; what the
 * platform decides about segmentation is the `broadcast_segments` flag and
 * `broadcast.segments_max_per_subject`, both edited where every flag and row
 * is. `permission.enterprise.read` — the section's read, non-mutating, so the
 * Read-only Auditor sees it — and the rules name no person, so nothing here
 * says who is in a segment.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdminSegmentList } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../../config/rbac/roles.guard.js';
import { translateBroadcastError } from '../broadcast-errors.js';
import { AdminSegmentListQueryDto } from './segment.dto.js';
import { SegmentService } from './segment.service.js';

const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/broadcast-segments', version: '1' })
export class AdminSegmentsController {
  constructor(private readonly segments: SegmentService) {}

  @Get()
  @RequiresPermission('permission.enterprise.read')
  @ApiOperation({
    summary: 'Every saved segment, newest first, optionally one subject type or one subject.',
  })
  @ApiOkResponse({ description: 'A keyset page.' })
  async list(@Query() query: AdminSegmentListQueryDto): Promise<AdminSegmentList> {
    return translateBroadcastError(async () =>
      this.segments.adminList({
        subjectType: query.subjectType,
        subjectId: query.subjectId,
        cursor: query.cursor,
        limit: query.limit ?? DEFAULT_LIMIT,
      }),
    );
  }
}
