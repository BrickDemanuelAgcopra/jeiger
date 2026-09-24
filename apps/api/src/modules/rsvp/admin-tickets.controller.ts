/**
 * `/api/v1/admin/ticket-orders` — feature map §40's *RSVPs & Attendance ▸
 * Tickets* (P86b; `RSVP-4`).
 *
 * ## Read-only, like its three siblings
 *
 * §14 gives the Super Admin "Pricing min/max, fee engine, gateway, refund
 * workflow, payout & dispute mgmt" — four rules and one workflow, and not a
 * verb over one order. Each of those has a console that already owns it: the
 * price bounds and the fee schedule are `config` and `fee_schedule` rows, a
 * dispute is Money ▸ Disputes, and a refund an organizer makes is a decision
 * with an organizer behind it, a row lock and an audit trail. A console that
 * refunded somebody's ticket from here would be a transition with no honest
 * actor (the P55 rule), and this page says so rather than drawing a button.
 *
 * `permission.community.read`, which is non-mutating, so the Read-only Auditor
 * holds it by derivation (PRD §12 q220) — and it is the same key its three
 * sibling screens use, because it is one key for the whole subject rather than
 * one per module.
 *
 * ## It names an account id, never a name
 *
 * A list about people answers ids and numbers. An operator who needs to know
 * whose order it is looks the account up on the console that exists for that,
 * where the lookup is audited.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { AdminTicketOrderListResponse, AdminTicketQueryDto } from './dto/ticket.dto.js';
import { TicketViewsService } from './tickets/ticket-views.service.js';

/** P55's non-mutating half of the community console's grant. */
const READ = 'permission.community.read';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ticket-orders', version: '1' })
export class AdminTicketsController {
  constructor(private readonly views: TicketViewsService) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Ticket orders, newest first (RSVPs & Attendance ▸ Tickets).',
    description:
      'Filterable by event, buyer and status. Read-only: every decision about one of these rows ' +
      'belongs to an owner with a lock and an audit trail.',
  })
  @ApiOkResponse({ type: AdminTicketOrderListResponse })
  async list(@Query() query: AdminTicketQueryDto): Promise<AdminTicketOrderListResponse> {
    return this.views.forAdmin({
      ...(query.eventId === undefined ? {} : { eventId: query.eventId }),
      ...(query.buyerUserId === undefined ? {} : { buyerUserId: query.buyerUserId }),
      ...(query.status === undefined ? {} : { statuses: query.status }),
      page: query.page ?? 1,
    });
  }
}
