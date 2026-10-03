/**
 * `/api/v1/admin/donations` — the donations half of feature map §40's
 * *Money ▸ Tickets/Dues/Donations* (P103b; `RSVP-5`). TASK-103d draws it.
 *
 * Read-only, like `/admin/dues-charges` and for its reason: §14's Super Admin
 * column for fundraising is "Feature flag, provider integration" — the
 * `fundraising` flag and Stripe, each with a console that owns it — and not a
 * verb over one gift. A refund is the organizer's decision or Finance's on
 * Money ▸ Refunds.
 *
 * `permission.community.read`, the non-mutating key its siblings use, so the
 * Read-only Auditor holds it by derivation. Ids and numbers, never a name — an
 * anonymous donor's id is shown here, because an administrator reconciling a
 * payment is not the public (PRD §12 q1036).
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { AdminDonationListResponse, AdminDonationQueryDto } from './dto/fundraising.dto.js';
import { FundraisingStore } from './fundraising/fundraising.store.js';
import { toAdminDonationView } from './fundraising/fundraising-views.mapper.js';

const READ = 'permission.community.read';

/** One page of the list. */
export const ADMIN_DONATIONS_PAGE_SIZE = 50;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/donations', version: '1' })
export class AdminDonationsController {
  constructor(private readonly store: FundraisingStore) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Donations, newest first (Money ▸ Tickets/Dues/Donations).',
    description:
      'One row per payment, filterable by event and status. Read-only: a refund is the ' +
      'organizer’s, or Finance’s on Money ▸ Refunds.',
  })
  @ApiOkResponse({ type: AdminDonationListResponse })
  async list(@Query() query: AdminDonationQueryDto): Promise<AdminDonationListResponse> {
    const page = query.page ?? 1;
    const { items, total } = await this.store.adminList({
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.eventId === undefined ? {} : { eventId: query.eventId }),
      limit: ADMIN_DONATIONS_PAGE_SIZE,
      offset: (page - 1) * ADMIN_DONATIONS_PAGE_SIZE,
    });
    return { items: items.map(toAdminDonationView), total };
  }
}
