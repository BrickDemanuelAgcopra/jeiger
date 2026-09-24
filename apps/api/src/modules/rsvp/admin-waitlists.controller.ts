/**
 * `/api/v1/admin/waitlists` and `/api/v1/admin/attendance` — feature map §40's
 * *RSVPs & Attendance ▸ Waitlists*, *▸ QR Check-ins* and *▸ No-shows* (P86a;
 * `RSVP-2`, `RSVP-3`).
 *
 * ## Three §40 children, two routes
 *
 * *QR Check-ins* and *No-shows* differ only by a filter over one table, so they
 * are **one route and one preset** (the P85e rule): `?status=checked_in` and
 * `?status=no_show`, with both shown when neither is named. Two routes would be
 * two places for "what counts as attendance" to drift apart.
 *
 * ## Read-only
 *
 * §14 gives the Super Admin no verb over a queue entry or an attendance record.
 * A promotion has an organizer who decided it, a lock and an audit trail; a
 * check-in has somebody who was standing at a door. A console that acted for
 * either would be a transition with no honest actor (the P55 rule). What the
 * platform decides is the *rules* — `rsvp.waitlist_*`, `rsvp.checkin_*`, the
 * `event_waitlist` and `qr_checkin` flags — and those are edited on their own
 * consoles.
 *
 * `permission.community.read`, which is non-mutating, so the Read-only Auditor
 * holds it by derivation (PRD §12 q220).
 */

import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ATTENDANCE_STATUSES, type AttendanceStatus } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { PROFILE_NAMES, type ProfileNameLookup } from '../profile/directory/profile-names.port.js';
import {
  AdminAttendanceListResponse,
  AdminAttendanceQueryDto,
  AdminWaitlistListResponse,
  AdminWaitlistQueryDto,
  toAdminAttendanceResponse,
  toAdminWaitlistResponse,
} from './dto/admin-waitlist.dto.js';
import { RsvpStore } from './rsvp.store.js';

/** P55's non-mutating half of the community console's grant. */
const READ = 'permission.community.read';

const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/waitlists', version: '1' })
export class AdminWaitlistsController {
  constructor(
    private readonly store: RsvpStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Event waitlist entries by event, account and status — newest first.',
    description:
      'The `position` column is deliberately absent: a place in a queue is a fact about everybody ' +
      'else in it, and it changes with every join. `positionOverride` — what an organizer actually ' +
      'decided — is here instead.',
  })
  @ApiOkResponse({ type: AdminWaitlistListResponse })
  async list(@Query() query: AdminWaitlistQueryDto): Promise<AdminWaitlistListResponse> {
    const page = await this.store.adminWaitlist({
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
      items: page.items.map((row) => toAdminWaitlistResponse(row, names.get(row.userId) ?? null)),
      total: page.total,
    };
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/attendance', version: '1' })
export class AdminAttendanceController {
  constructor(
    private readonly store: RsvpStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Check-ins and no-shows by event, account and status — newest first.',
    description:
      '§40’s *QR Check-ins* and *No-shows* are this one route with `?status=`. Rows nobody has ' +
      'said anything about are absent from both: "we do not know" is not a no-show.',
  })
  @ApiOkResponse({ type: AdminAttendanceListResponse })
  async list(@Query() query: AdminAttendanceQueryDto): Promise<AdminAttendanceListResponse> {
    const statuses: readonly AttendanceStatus[] =
      query.status === undefined || query.status.length === 0 ? ATTENDANCE_STATUSES : query.status;

    const page = await this.store.adminAttendance({
      ...(query.eventId === undefined ? {} : { eventId: query.eventId }),
      ...(query.userId === undefined ? {} : { userId: query.userId }),
      statuses,
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });

    const names = await this.names.displayNamesOf([
      ...new Set(page.items.map((row) => row.userId)),
    ]);
    return {
      items: page.items.flatMap((row) => {
        const view = toAdminAttendanceResponse(row, names.get(row.userId) ?? null);
        return view === null ? [] : [view];
      }),
      total: page.total,
    };
  }
}
