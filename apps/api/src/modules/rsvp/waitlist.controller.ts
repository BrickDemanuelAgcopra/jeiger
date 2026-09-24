/**
 * The waitlist and check-in routes (`RSVP-2`, `RSVP-3`; feature map §14 rows 2
 * and 4; P86a).
 *
 * | Route | Gate |
 * |---|---|
 * | `GET/POST/DELETE /events/:eventId/waitlist` | none — waived `universal`; the event's visibility |
 * | `GET /events/:eventId/waitlist/line` | none — waived `universal`; editors only (404 otherwise) |
 * | `POST /events/:eventId/waitlist/:entryId/offer` | none — waived `universal`; editors only, audited |
 * | `PATCH`/`DELETE /events/:eventId/waitlist/:entryId` | none — waived `universal`; editors only, audited |
 * | `POST /events/:eventId/check-ins` | none — waived `universal`; editors and hosts |
 * | `GET/POST /events/:eventId/attendance` | none — waived `universal`; editors and hosts |
 * | `GET /me/attendance` | none; a read of your own history |
 *
 * The attendee's own code (`POST /events/:eventId/rsvp/qr`) is on
 * `RsvpController`, beside the RSVP it belongs to — a controller prefixed
 * `events/:eventId` would be a prefix wide enough to shadow somebody else's
 * route (P82b).
 *
 * ## Why none of it carries `@Requires()`
 *
 * §29's matrix sells no tier of "may queue for an event" or "may be checked
 * in", and a feature key no plan grants would refuse **everybody** at `can()`'s
 * `plan` step rather than gate anything (PRD §12 q543, the rule P83a wrote
 * down). What a plan does sell inside the queue is `waitlist.priority`, which is
 * the *weighting* and is asked where the order is decided — never at the door.
 *
 * The two capabilities are gated by **flags** instead (`event_waitlist`,
 * `qr_checkin`), and because both have an empty `gates` list the guard never
 * asks them, so the services do (the P82b rule). Each is asked at the act that
 * *begins* something — joining a queue, minting a code, scanning one — and not
 * on the acts that finish work already begun, so switching a feature off stops
 * new arrivals rather than stranding the people already there.
 *
 * ## Order matters
 *
 * `waitlist/line` is declared **before** the `waitlist/:entryId` routes. Nest
 * matches in declaration order and does not fall through, so a literal segment
 * that follows a parameterised one is dead — silently, answering with somebody
 * else's handler (P54, and P82b across controllers). Nothing reads
 * `GET /waitlist/:entryId` today, so nothing is shadowed yet; the order is what
 * keeps it that way when something does.
 *
 * `route-shadowing.e2e.test.ts` does **not** cover this: it catches two routes
 * registering the *same* pattern, which is a different mistake.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AttendanceWriteSchema,
  CheckInScanSchema,
  EventWaitlistJoinSchema,
  EventWaitlistReorderSchema,
} from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { AttendanceService } from './attendance/attendance.service.js';
import {
  AttendanceHistoryQueryDto,
  AttendanceHistoryResponse,
  AttendanceListResponse,
  AttendanceRowResponse,
  AttendanceWriteDto,
  CheckInScanDto,
  WaitlistEntryParamDto,
  WaitlistEntryResponse,
  WaitlistJoinDto,
  WaitlistLineResponse,
  WaitlistReorderDto,
} from './dto/waitlist.dto.js';
import { RsvpEventParamDto } from './dto/rsvp.dto.js';
import { actorOf, parse, type ActorRequest } from './rsvp.controller.js';
import { translateRsvpError } from './rsvp-errors.js';
import { EventWaitlistService } from './waitlist/waitlist.service.js';

const DEFAULT_HISTORY_LIMIT = 25;

@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/waitlist', version: '1' })
export class EventWaitlistController {
  constructor(private readonly waitlist: EventWaitlistService) {}

  /*
   * A literal segment beside parameterised ones: declared first, so a later
   * `GET /:entryId` cannot take its requests (P54).
   */
  @Get('line')
  @ApiOperation({
    summary: 'The queue, in the order a freed place is offered (organizers).',
    description:
      'The order is the pure `eventWaitlistLine` every surface shares: an organizer’s override ' +
      'first, then the join instant moved earlier by `rsvp.waitlist_priority_bonus_minutes` for a ' +
      '`waitlist.priority` holder. The weighting in force travels with the list, so the console ' +
      'can explain the order it drew.',
  })
  @ApiOkResponse({ type: WaitlistLineResponse })
  @ApiNotFoundResponse({ description: 'No such event, or you do not run it.' })
  async line(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<WaitlistLineResponse> {
    return translateRsvpError(async () =>
      this.waitlist.line(actorOf(principal, request), params.eventId),
    );
  }

  @Get()
  @ApiOperation({ summary: 'Your own place in this event’s queue.' })
  @ApiOkResponse({ type: WaitlistEntryResponse })
  @ApiNotFoundResponse({ description: 'You are not on this event’s waitlist.' })
  async mine(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<WaitlistEntryResponse> {
    return translateRsvpError(async () =>
      this.waitlist.mine(actorOf(principal, request), params.eventId),
    );
  }

  @Post()
  // 200, not 201: joining twice is refused rather than creating a second entry.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Join the queue for a full event (RSVP-2).',
    description:
      'Refused with `waitlist_not_full` while the event still has room — a queue for something ' +
      'you could simply say Yes to is a queue for nothing.',
  })
  @ApiOkResponse({ type: WaitlistEntryResponse })
  @ApiConflictResponse({
    description:
      'No waitlist, the event is not full, the queue is full, or you already have a place.',
  })
  async join(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: WaitlistJoinDto,
  ): Promise<WaitlistEntryResponse> {
    const write = parse(EventWaitlistJoinSchema, body);
    return translateRsvpError(async () =>
      this.waitlist.join(actorOf(principal, request), params.eventId, write),
    );
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Leave the queue. A held place goes back to it.' })
  @ApiNoContentResponse()
  async leave(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<void> {
    await translateRsvpError(async () =>
      this.waitlist.leave(actorOf(principal, request), params.eventId),
    );
  }

  @Post(':entryId/offer')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Offer this entry a place now — the organizer override (organizers).',
    description:
      'Unlike the automatic pass this does not check capacity: an organizer who decides somebody ' +
      'is coming is the authority on that (PRD §12 q262). Audited for exactly that reason.',
  })
  @ApiNoContentResponse()
  async offer(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: WaitlistEntryParamDto,
  ): Promise<void> {
    await translateRsvpError(async () =>
      this.waitlist.offer(actorOf(principal, request), params.eventId, params.entryId),
    );
  }

  @Patch(':entryId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Move somebody up or down the queue (organizers). Audited.' })
  @ApiNoContentResponse()
  async reorder(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: WaitlistEntryParamDto,
    @Body() body: WaitlistReorderDto,
  ): Promise<void> {
    const write = parse(EventWaitlistReorderSchema, body);
    await translateRsvpError(async () =>
      this.waitlist.reorder(
        actorOf(principal, request),
        params.eventId,
        params.entryId,
        write.position,
      ),
    );
  }

  @Delete(':entryId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Take somebody off the queue (organizers). Audited.' })
  @ApiNoContentResponse()
  async removeEntry(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: WaitlistEntryParamDto,
  ): Promise<void> {
    await translateRsvpError(async () =>
      this.waitlist.removeEntry(actorOf(principal, request), params.eventId, params.entryId),
    );
  }
}

/*
 * Two narrow controllers rather than one at `events/:eventId`: a controller
 * whose prefix is the whole of an event is a controller that can shadow
 * somebody else's route, and Nest matches in declaration order without falling
 * through (P82b). The attendee's own code lives on `RsvpController`, beside the
 * RSVP it belongs to.
 */
@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/check-ins', version: '1' })
export class EventCheckInsController {
  constructor(private readonly attendance: AttendanceService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Check somebody in from their scanned code (organizers and hosts).',
    description:
      'Inside the window only: `rsvp.checkin_opens_before_minutes` before the start until ' +
      '`rsvp.checkin_closes_after_minutes` after the end. A code that names no RSVP **on this ' +
      'event** answers the same as one that never existed.',
  })
  @ApiOkResponse({ type: AttendanceRowResponse })
  @ApiConflictResponse({ description: 'Outside the window, switched off, or an unknown code.' })
  async scan(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: CheckInScanDto,
  ): Promise<AttendanceRowResponse> {
    const write = parse(CheckInScanSchema, body);
    return translateRsvpError(async () =>
      this.attendance.scan(actorOf(principal, request), params.eventId, write.token),
    );
  }
}

@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/attendance', version: '1' })
export class EventAttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get()
  @ApiOperation({
    summary: 'The door list: who is expected, seen, and not (organizers and hosts).',
  })
  @ApiOkResponse({ type: AttendanceListResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<AttendanceListResponse> {
    return translateRsvpError(async () =>
      this.attendance.list(actorOf(principal, request), params.eventId),
    );
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark one person or five hundred (organizers and hosts).',
    description:
      'Manual check-in and bulk updates are one request: the same decision applied to a different ' +
      'number of people, and two routes would be two places for the window rule to drift. ' +
      '`status: null` clears a mistake and records an `undone` row in the history.',
  })
  @ApiOkResponse({ type: AttendanceListResponse })
  async mark(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: AttendanceWriteDto,
  ): Promise<AttendanceListResponse> {
    const write = parse(AttendanceWriteSchema, body);
    return translateRsvpError(async () =>
      this.attendance.mark(
        actorOf(principal, request),
        params.eventId,
        write.userIds,
        write.status,
      ),
    );
  }
}

@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'me/attendance', version: '1' })
export class MeAttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get()
  @ApiOperation({
    summary: 'Events you were recorded at (RSVP-3 "attendance history").',
    description:
      'Only the events somebody said something about: an event nobody ran a scanner at is absent, ' +
      'rather than listed as one you did not turn up to.',
  })
  @ApiOkResponse({ type: AttendanceHistoryResponse })
  async history(
    @CurrentUser() principal: Principal,
    @Query() query: AttendanceHistoryQueryDto,
  ): Promise<AttendanceHistoryResponse> {
    return translateRsvpError(async () =>
      this.attendance.historyOf(
        principal.id,
        query.limit ?? DEFAULT_HISTORY_LIMIT,
        query.offset ?? 0,
      ),
    );
  }
}
