/**
 * `/api/v1/admin/rsvps` — feature map §40's *RSVPs & Attendance ▸ RSVPs*
 * (P55 · TASK-055; `RSVP-1`).
 *
 * The section's other four children — Waitlists, Tickets, QR Check-ins and
 * No-shows — are `RSVP-2`, `RSVP-3` and `RSVP-4`, which **TASK-086** builds.
 * There is no table to list for any of them, and a console that showed four
 * empty ones would tell an operator that nobody has ever joined a waitlist.
 * §40's nav names the task instead.
 *
 * ## Read-only
 *
 * An RSVP is a person's own answer about their own attendance, and §14 gives
 * no Super Admin column any verb over one. What the platform decides is the
 * *rules* — `rsvp.insights_min_cohort`, the guest limits, `attendees.max` — and
 * those are config rows and entitlements edited on their own consoles.
 *
 * ## What it carries, and what it does not
 *
 * The account and its display name, through `PROFILE_NAMES` — the same
 * arrangement the group member list and the attendee list make, and the reason
 * is theirs: a directory of user ids is not a directory, and an operator
 * looking at a row needs to know who it is. The **answers** to registration
 * questions come with it, because an RSVP's answers are the row; there is no
 * narrower view of one that is still useful for the thing this console is for.
 *
 * `permission.community.read`, which is non-mutating — so the Read-only Auditor
 * holds it by derivation (PRD §12 q220).
 */

import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { PROFILE_NAMES, type ProfileNameLookup } from '../profile/directory/profile-names.port.js';
import {
  AdminRsvpListResponse,
  AdminRsvpQueryDto,
  toAdminRsvpResponse,
} from './dto/admin-rsvp.dto.js';
import { RsvpStore } from './rsvp.store.js';

/** P55's non-mutating half of the community console's grant. */
const READ = 'permission.community.read';

const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/rsvps', version: '1' })
export class AdminRsvpsController {
  constructor(
    private readonly store: RsvpStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'RSVPs by event, account and status — newest answer first.',
    description:
      'One name lookup for the page. An account with no display name is left `null` rather than ' +
      'dropped: the answer still exists and the console is where somebody goes to prove it does.',
  })
  @ApiOkResponse({ type: AdminRsvpListResponse })
  async list(@Query() query: AdminRsvpQueryDto): Promise<AdminRsvpListResponse> {
    const page = await this.store.adminList({
      ...(query.eventId === undefined ? {} : { eventId: query.eventId }),
      ...(query.userId === undefined ? {} : { userId: query.userId }),
      ...(query.status === undefined ? {} : { statuses: query.status }),
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });

    const names = await this.names.displayNamesOf([
      ...new Set(page.items.map((row) => row.userId)),
    ]);
    return {
      items: page.items.map((row) => toAdminRsvpResponse(row, names.get(row.userId) ?? null)),
      total: page.total,
    };
  }
}
