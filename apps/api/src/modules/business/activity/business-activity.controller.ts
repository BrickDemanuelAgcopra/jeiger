/**
 * `GET /api/v1/businesses/:businessId/activity` — the business activity log.
 *
 * **Scoped, like every other route on this path.**
 * `@RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })`
 * makes `RolesGuard` ask `RbacService.can(userId, permission, businessId)`, so
 * an Owner of one listing cannot read another's history. `permission.business.edit`
 * rather than a read-only permission because the log's audience is whoever can
 * change the listing — it exists to answer "who changed this?", and the people
 * who need that answer are the people who could have been the cause. A Billing
 * Only member holds neither and sees the billing screen instead.
 *
 * **No `@Requires()`.** An audit trail is not a capability a plan sells. Gating
 * it would mean the record of what happened to a listing disappears exactly when
 * a subscription lapses, which is one of the moments somebody goes looking.
 *
 * **There is no write route of any kind**, here or anywhere else — the same
 * posture `GET /admin/audit` takes. `admin_audit` is append-only by database
 * trigger on UPDATE, DELETE and TRUNCATE; the absent methods are so nobody
 * writes code that discovers the trigger at runtime.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuditPage } from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { BusinessParamDto } from '../dto/business.dto.js';
import { BusinessActivityQueryDto, BusinessActivityPageResponse } from '../dto/activity.dto.js';
import { BusinessActivityService } from './business-activity.service.js';

@ApiTags('business-activity')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/activity', version: '1' })
export class BusinessActivityController {
  constructor(private readonly activity: BusinessActivityService) {}

  @Get()
  @RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'What has happened to this listing, newest first.',
    description:
      'The listing’s own `admin_audit` rows — its edits, its venue and product changes, its ' +
      'submissions, verifications and closures, its team grants, and any administrator action ' +
      'on it. Keyset-paged on `(at, id)`: the table only grows at the head, so an offset into ' +
      'it would skip rows while somebody pages through.',
  })
  @ApiOkResponse({ type: BusinessActivityPageResponse })
  async page(
    @Param() params: BusinessParamDto,
    @Query() query: BusinessActivityQueryDto,
  ): Promise<AuditPage> {
    return this.activity.page(params.businessId, { cursor: query.cursor, limit: query.limit });
  }
}
