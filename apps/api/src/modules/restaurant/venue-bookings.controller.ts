/**
 * `/businesses/:businessId/venue-bookings` — the venue's side of PDD §8.5
 * (`EVT-4`, `RST-4`): the list P54's bookings calendar reads, and the three
 * actions a Venue request thread offers.
 *
 * ## Three gates on every decision, each answering a different question
 *
 * - **`@RequiresPermission('permission.reservation.manage', { scopeParam })`** —
 *   *who*: somebody who runs this venue's booking book. Owner, Administrator,
 *   Manager, Customer Service and Restaurant Host hold it; Marketing, Analyst
 *   and Billing Only do not. It is the reservation permission rather than the
 *   inbox one because `RST-4` is the Restaurant Suite's booking, and a
 *   Restaurant Host who never opens the inbox still runs the calendar.
 * - **`@Requires('venue.book')`** — *whether this business may take bookings
 *   at all*: PDD §6 end to end, flag through plan. The class-level
 *   `@WithBusinessCategoryContext()` puts the listing's categories on the
 *   request first, so step 3 refuses a listing whose category may no longer be
 *   a venue with `reason: 'mode'` — the same arrangement `PUT …/venue` uses.
 * - **The booking belongs to this business**, which the service checks; a
 *   booking of another venue is the same 404 as one that does not exist.
 *
 * The reads carry the permission and no `@Requires()`: looking at requests
 * already received is not a capability anybody sells, and a plan lapse must
 * not hide what a venue has already agreed to.
 *
 * ## No `Idempotency-Key`
 *
 * A decision is a state transition, so a replay is refused by the machine as
 * `illegal_transition` rather than applied twice — it charges nobody and
 * invites nobody, the two things `@RequiresIdempotencyKey()` exists for.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  venueBookingStatusAt,
  VenueCalendarQuerySchema,
  type VenueBookingDecision,
  type VenueBookingLookup,
  type VenueCalendar,
  type VenueUnitChoices,
} from '@jeiger/contracts';

import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  VenueBookingAcceptDto,
  VenueBookingListQueryDto,
  VenueBookingLookupQueryDto,
  VenueBookingListResponse,
  VenueBookingNoteDto,
  VenueBookingParamDto,
  VenueBookingProposeTimeDto,
  VenueBookingResponse,
  VenueBookingRoutingResponse,
  VenueBookingsParamDto,
  VenueCalendarQueryDto,
} from './dto/venue-booking.dto.js';
import { VenueBookingRejectedError, translateVenueBookingError } from './venue-booking-errors.js';
import {
  VenueBookingService,
  type BookingWithEvent,
  type VenueBookingDecisionInput,
} from './venue-booking.service.js';

const MANAGE = 'permission.reservation.manage';
const DEFAULT_LIMIT = 25;

@ApiTags('venue-bookings')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/venue-bookings', version: '1' })
export class VenueBookingsController {
  constructor(private readonly bookings: VenueBookingService) {}

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'This venue’s bookings, by status and slot range — the bookings calendar.',
  })
  @ApiOkResponse({ type: VenueBookingListResponse })
  async list(
    @Param() params: VenueBookingsParamDto,
    @Query() query: VenueBookingListQueryDto,
  ): Promise<VenueBookingListResponse> {
    const result = await this.bookings.list(
      {
        businessId: params.businessId,
        status: query.status,
        from: query.from === undefined ? undefined : new Date(query.from),
        to: query.to === undefined ? undefined : new Date(query.to),
      },
      { limit: query.limit ?? DEFAULT_LIMIT, offset: query.offset ?? 0 },
    );
    return { items: result.items.map(toVenueBookingResponse), total: result.total };
  }

  /**
   * How requests reach this business — the read-only routing panel (P54).
   *
   * Declared **before** `:bookingId` so `routing` is matched as a literal
   * rather than parsed as a booking id and refused as a malformed uuid. It is
   * `permission.reservation.manage` like the other reads here, and carries no
   * `@Requires()`: a plan lapse must not hide how a venue's inbox is wired.
   */
  @Get('routing')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'How venue requests and theme notices reach this business’s inbox.',
    description:
      'Read-only. Feature map §24 places the routing *rules* in the Super Admin console; this is ' +
      'the routing in force for this business, resolved rather than restated.',
  })
  @ApiOkResponse({ type: VenueBookingRoutingResponse })
  async routing(@Param() params: VenueBookingsParamDto): Promise<VenueBookingRoutingResponse> {
    return this.bookings.routingFor(params.businessId);
  }

  /**
   * TASK-241a (`RST-5`): the bookings on each court, table or room over a
   * window, with the venue's layout — the per-court calendar. Declared before
   * `:bookingId` for the reason `routing` is.
   */
  @Get('calendar')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The venue’s units and the bookings on each over a window.' })
  @ApiOkResponse({ description: '`VenueCalendar`.' })
  async calendar(
    @Param() params: VenueBookingsParamDto,
    @Query() query: VenueCalendarQueryDto,
  ): Promise<VenueCalendar> {
    const parsed = VenueCalendarQuerySchema.safeParse({ from: query.from, to: query.to });
    if (!parsed.success) {
      throw new BadRequestException({ message: 'The window must end after it starts.' });
    }
    return this.bookings.calendar(
      params.businessId,
      new Date(parsed.data.from),
      new Date(parsed.data.to),
    );
  }

  /**
   * TASK-288 (q1498 (9)): the bookings a reference the organizer reads out
   * names (`JB-` and eight hex digits). Declared before `:bookingId` for the
   * reason `routing` is; a read, so no `@Requires()`.
   */
  @Get('lookup')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Find this venue’s bookings by the reference the organizer quotes.' })
  @ApiOkResponse({ description: '`VenueBookingLookup`: the matching booking ids, newest first.' })
  async lookup(
    @Param() params: VenueBookingsParamDto,
    @Query() query: VenueBookingLookupQueryDto,
  ): Promise<VenueBookingLookup> {
    return {
      bookingIds: await this.bookings.lookupByReference(params.businessId, query.reference),
    };
  }

  /**
   * TASK-241a follow-up: the courts an acceptance may give this booking, each
   * free or not for its slot. An empty body when units are not in play.
   */
  @Get(':bookingId/units')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The courts an acceptance may give this booking, free or not.' })
  @ApiOkResponse({ description: '`VenueUnitChoices`, or an empty body.' })
  async units(@Param() params: VenueBookingParamDto): Promise<VenueUnitChoices | null> {
    return translateVenueBookingError(async () =>
      this.bookings.unitChoices(params.businessId, params.bookingId),
    );
  }

  @Get(':bookingId')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'One venue booking, with its pre-order and its inbox thread.' })
  @ApiOkResponse({ type: VenueBookingResponse })
  @ApiNotFoundResponse({ description: 'No such booking at this venue.' })
  async get(@Param() params: VenueBookingParamDto): Promise<VenueBookingResponse> {
    return translateVenueBookingError(async () =>
      toVenueBookingResponse(await this.bookings.forBusiness(params.businessId, params.bookingId)),
    );
  }

  @Post(':bookingId/accept')
  @HttpCode(200)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Accept the request, blocking the party’s places for the slot.',
    description:
      'Refused with 409 `capacity` when accepted bookings overlapping this slot already hold ' +
      'too many of the venue’s places for this party to fit.',
  })
  @ApiOkResponse({ type: VenueBookingResponse })
  @ApiConflictResponse({ description: '`capacity`, `illegal_transition` or `not_bookable`.' })
  async accept(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: VenueBookingAcceptDto,
  ): Promise<VenueBookingResponse> {
    return this.decide(principal, params, 'accept', { notes: body.notes, unitIds: body.unitIds });
  }

  @Post(':bookingId/decline')
  @HttpCode(200)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({ summary: 'Decline the request.' })
  @ApiOkResponse({ type: VenueBookingResponse })
  @ApiConflictResponse({ description: '`illegal_transition`.' })
  async decline(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: VenueBookingNoteDto,
  ): Promise<VenueBookingResponse> {
    return this.decide(principal, params, 'decline', { notes: body.notes });
  }

  @Post(':bookingId/propose-time')
  @HttpCode(200)
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('venue.book')
  @ApiOperation({
    summary: 'Propose another slot to the organizer.',
    description:
      'The event is not moved: the organizer answers by changing the event, which withdraws ' +
      'this booking and requests the venue again for the new slot.',
  })
  @ApiOkResponse({ type: VenueBookingResponse })
  @ApiConflictResponse({ description: '`illegal_transition`.' })
  async proposeTime(
    @CurrentUser() principal: Principal,
    @Param() params: VenueBookingParamDto,
    @Body() body: VenueBookingProposeTimeDto,
  ): Promise<VenueBookingResponse> {
    return this.decide(principal, params, 'propose_time', { notes: body.notes, slot: body.slot });
  }

  private async decide(
    principal: Principal,
    params: VenueBookingParamDto,
    decision: VenueBookingDecision,
    input: VenueBookingDecisionInput,
  ): Promise<VenueBookingResponse> {
    return translateVenueBookingError(async () =>
      toVenueBookingResponse(
        await this.bookings.withTitle(
          await this.bookings.decide(
            params.businessId,
            params.bookingId,
            decision,
            input,
            principal.id,
          ),
        ),
      ),
    );
  }
}

/** A booking as the API renders it. `decided_by` never leaves: who on a team answered is internal. */
export function toVenueBookingResponse(booking: BookingWithEvent): VenueBookingResponse {
  const { row } = booking;
  // TASK-247b (q1412): every read feeding this excludes a tournament's booking; one
  // reaching here anyway is the 404 it would be, never a row without its event.
  if (row.eventId === null) {
    throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
  }
  return {
    id: row.id,
    eventId: row.eventId,
    eventTitle: booking.eventTitle,
    businessId: row.businessId,
    slotStart: row.slotStart.toISOString(),
    slotEnd: row.slotEnd.toISOString(),
    partySize: row.partySize,
    // TASK-241c: a hold past its deadline reads as expired before anything writes it.
    status: venueBookingStatusAt(row, new Date()),
    proposedSlot:
      row.proposedSlotStart === null || row.proposedSlotEnd === null
        ? null
        : { start: row.proposedSlotStart.toISOString(), end: row.proposedSlotEnd.toISOString() },
    capacityBlocked: row.capacityBlocked,
    preorder: row.preorder.map((item) => ({ ...item })),
    notes: row.notes,
    conversationId: row.conversationId,
    unitIds: [...(booking.unitIds ?? [])],
    holdExpiresAt: row.holdExpiresAt?.toISOString() ?? null,
    instant: row.instant,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
