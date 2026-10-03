/**
 * `/api/v1/admin/dues-charges` — the dues half of feature map §40's
 * *Money ▸ Tickets/Dues/Donations* (P103a; `RSVP-5`). TASK-103d draws it.
 *
 * Read-only, like `/admin/ticket-orders` and for its reason: §14's Super Admin
 * column for dues is "Entitlement, min/max, intervals, retry settings" — the
 * `group.dues` cell, the `member_dues` flag and the `dues.*` rows, each with a
 * console that owns it — and not a verb over one payment. A refund is the
 * organizer's decision (with a lock and an audit trail) or Finance's on Money ▸
 * Refunds, where `permission.refund.issue` already reverses any ledger row.
 *
 * `permission.community.read`, the non-mutating key its sibling uses, so the
 * Read-only Auditor holds it by derivation. Ids and numbers, never a name.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { AdminDuesChargeListResponse, AdminDuesQueryDto } from './dto/dues.dto.js';
import { DuesStore } from './dues/dues.store.js';
import { toAdminChargeView } from './dues/dues-views.mapper.js';

const READ = 'permission.community.read';

/** One page of the list. */
export const ADMIN_DUES_PAGE_SIZE = 50;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/dues-charges', version: '1' })
export class AdminDuesController {
  constructor(private readonly store: DuesStore) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Membership dues payments, newest first (Money ▸ Tickets/Dues/Donations).',
    description:
      'One row per billed period, filterable by group and status. Read-only: a refund is the ' +
      'organizer’s, or Finance’s on Money ▸ Refunds.',
  })
  @ApiOkResponse({ type: AdminDuesChargeListResponse })
  async list(@Query() query: AdminDuesQueryDto): Promise<AdminDuesChargeListResponse> {
    const page = query.page ?? 1;
    const { items, total } = await this.store.adminList({
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.groupId === undefined ? {} : { groupId: query.groupId }),
      limit: ADMIN_DUES_PAGE_SIZE,
      offset: (page - 1) * ADMIN_DUES_PAGE_SIZE,
    });
    return { items: items.map(toAdminChargeView), total };
  }
}
