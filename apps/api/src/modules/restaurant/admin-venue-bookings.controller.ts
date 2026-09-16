/**
 * `/api/v1/admin/venue-bookings` — feature map §40's *Events ▸ Venue Bookings*
 * (P55 · TASK-055; `EVT-4`, `RST-4`).
 *
 * The same rows P54's business console shows, across every venue instead of
 * one. That is the whole difference, and it is why this is a second **route**
 * over one service rather than a second service: `VenueBookingService.list`
 * already takes a filter whose `businessId` P55 made optional, and the venue's
 * console is that filter with a venue named.
 *
 * ## Read-only, because a booking is somebody else's decision
 *
 * PDD §8.5 gives accept, decline and propose-time to the venue, and P54 built
 * them there under `permission.reservation.manage` at that business. An
 * administrator answering on a restaurant's behalf would be a commitment the
 * restaurant never made — and the capacity ledger that makes acceptance safe is
 * held under that venue's advisory lock, not under a console's. So this lists
 * and reads, and the decision stays where it is.
 *
 * ## `permission.community.read`, not `permission.restaurant.manage`
 *
 * §40 files Venue Bookings under **Events**, not under Restaurants, and it is
 * there because a venue booking is a consequence of an event being confirmed —
 * the row an operator reaches for when an organizer says the venue never
 * answered. The Restaurants section (P95's) keeps `permission.restaurant.manage`
 * for the suite's own configuration.
 *
 * Non-mutating, so the Read-only Auditor holds it by derivation (PRD §12 q220).
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { VenueService } from '../business/venue/venue.service.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import {
  AdminVenueBookingListResponse,
  AdminVenueBookingParamDto,
  AdminVenueBookingQueryDto,
  AdminVenueBookingResponse,
  toAdminVenueBookingResponse,
} from './dto/admin-venue-booking.dto.js';
import { translateVenueBookingError } from './venue-booking-errors.js';
import { VenueBookingService, type BookingWithEvent } from './venue-booking.service.js';

/** P55's non-mutating half of the community console's grant. */
const READ = 'permission.community.read';

const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/venue-bookings', version: '1' })
export class AdminVenueBookingsController {
  constructor(
    private readonly bookings: VenueBookingService,
    private readonly venues: VenueService,
  ) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Every venue booking, by status and slot range.',
    description:
      'The business console’s list with no venue named. Each row carries its venue’s name and ' +
      'its event’s title, both resolved in one batch for the page — a name that cannot be ' +
      'resolved is `null` rather than a dropped row, because a booking somebody agreed to must ' +
      'not disappear because the account behind it was erased.',
  })
  @ApiOkResponse({ type: AdminVenueBookingListResponse })
  async list(@Query() query: AdminVenueBookingQueryDto): Promise<AdminVenueBookingListResponse> {
    const result = await this.bookings.list(
      {
        ...(query.businessId === undefined ? {} : { businessId: query.businessId }),
        status: query.status,
        from: query.from === undefined ? undefined : new Date(query.from),
        to: query.to === undefined ? undefined : new Date(query.to),
      },
      { limit: query.limit ?? DEFAULT_LIMIT, offset: query.offset ?? 0 },
    );

    return { items: await this.withVenueNames(result.items), total: result.total };
  }

  @Get(':bookingId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One venue booking, whichever venue it belongs to.' })
  @ApiOkResponse({ type: AdminVenueBookingResponse })
  async read(@Param() params: AdminVenueBookingParamDto): Promise<AdminVenueBookingResponse> {
    return translateVenueBookingError(async () => {
      const booking = await this.bookings.anyById(params.bookingId);
      const [decorated] = await this.withVenueNames([booking]);
      /* c8 ignore next -- one row in, one row out. */
      if (decorated === undefined) throw new Error('unreachable');
      return decorated;
    });
  }

  /** One batch for the page, the shape P54's `titlesFor` established. */
  private async withVenueNames(
    rows: readonly BookingWithEvent[],
  ): Promise<AdminVenueBookingResponse[]> {
    const names = await this.venues.namesOf([
      ...new Set(rows.map((booking) => booking.row.businessId)),
    ]);
    return rows.map((booking) =>
      toAdminVenueBookingResponse(booking, names.get(booking.row.businessId) ?? null),
    );
  }
}
