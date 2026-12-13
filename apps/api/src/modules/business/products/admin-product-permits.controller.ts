/**
 * `/admin/permits` — the permit review queue (TASK-295 · `BIZ-12` D, PDD §8.15
 * D), filed under §40's Businesses console beside Products and Verification &
 * Licenses.
 *
 * **No new permission key**, for the reason `AdminProductsController` gives:
 * the read is `permission.business.read` (non-mutating, so the Read-only
 * Auditor sees the queue) and the decision is `permission.business.verify`,
 * the key that already decides a listing's licence and the product queue.
 *
 * The list carries each proof's **short-lived signed URL** (`MEDIA_EVIDENCE`),
 * so a reviewer reads the permit beside its number without a second console.
 * The decision is audited inside its own transaction (`ProductPermitService`).
 */

import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { PermitDecisionSchema } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminPermitPageResponse,
  AdminPermitParamDto,
  AdminPermitQueryDto,
  DecidePermitDto,
  PermitResponse,
} from './dto/product-permit.dto.js';
import { ProductPermitService } from './product-permit.service.js';
import { translatePermit } from './product-permits.controller.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/permits', version: '1' })
export class AdminProductPermitsController {
  constructor(private readonly permits: ProductPermitService) {}

  @Get()
  @RequiresPermission('permission.business.read')
  @ApiOperation({
    summary: 'Permits across every business, oldest first — `?status=reviewing` is the queue.',
  })
  @ApiOkResponse({ type: AdminPermitPageResponse })
  async list(@Query() query: AdminPermitQueryDto): Promise<AdminPermitPageResponse> {
    return this.permits.queue({
      status: query.status,
      kind: query.kind,
      level: query.level,
      businessId: query.businessId,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });
  }

  @Patch(':level/:permitId')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({ summary: 'Approve or reject a permit under review. A rejection says why.' })
  @ApiOkResponse({ type: PermitResponse })
  @ApiNotFoundResponse({ description: 'No such permit.' })
  @ApiConflictResponse({ description: 'Already decided or withdrawn.' })
  @ApiUnprocessableEntityResponse({ description: 'A rejection with no reason.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: AdminPermitParamDto,
    @Body() body: DecidePermitDto,
  ): Promise<PermitResponse> {
    // A plain object of the fields sent (TASK-196), judged by the contracts' rule.
    const parsed = PermitDecisionSchema.safeParse({
      status: body.status,
      ...(body.note === undefined ? {} : { note: body.note }),
    });
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        message: 'Say why the permit is rejected.',
        reason: 'note_required',
        fieldErrors: [
          { field: 'note', code: 'note_required', message: 'Say why the permit is rejected.' },
        ],
      });
    }
    return translatePermit(async () =>
      this.permits.decide(params.level, params.permitId, parsed.data, principal.id),
    );
  }
}
