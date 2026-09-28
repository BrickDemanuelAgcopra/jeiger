/**
 * A restaurant's reservations, waitlist and kiosks, from its dashboard (P81 ·
 * `RST-1`; feature map §22 "Business/Organizer" column: "Shifts, inventory,
 * capacity, seating areas, policies", "Manage queue", "Configure kiosk").
 *
 * Every route asks **`permission.reservation.manage` at the business** — the
 * key whose `gates` hold `reservations` and `kiosk`, so `can()` step 5 is
 * satisfied by it, and the key P44's venue bookings are decided under.
 *
 * **`@Requires('reservations')`** (or `'kiosk'`) — the plan's capability,
 * behind the `restaurant` flag, with the listing's categories put on the
 * request by `@WithBusinessCategoryContext()` so a category `TAX-4` closes
 * refuses at step 3 — is on everything that takes on work: the settings, the
 * shifts and areas, a booking link, a booking taken by phone, a walk-in added
 * to the line, a new kiosk. Reading, pausing, working the book (arrive, seat,
 * complete, no-show, cancel), working the line and revoking a kiosk carry
 * none: a business whose plan lapsed must still clear what it has.
 *
 * `GET …/reservations/settings` and its siblings are **declared before**
 * `GET …/reservations/:reservationId`, and a test asserts the order (P54).
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  BookingLink,
  BusinessReservation,
  BusinessReservationRules,
  BusinessWaitlistParty,
  Kiosk,
  KioskCreated,
  ReservationArea,
  ReservationSettings,
  ReservationShift,
} from '@jeiger/contracts';

import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { KioskService } from './kiosk/kiosk.service.js';
import { RESERVATION_PERMISSION } from './restaurant-capabilities.service.js';
import {
  BookingLinkActiveDto,
  BookingLinkWriteDto,
  HostReservationCreateDto,
  KioskWriteDto,
  ReservationAreaListDto,
  ReservationHostActionDto,
  ReservationListQueryDto,
  ReservationSettingsWriteDto,
  ReservationShiftListDto,
  ShiftCopyDto,
  WaitlistHostActionDto,
  WaitlistJoinDto,
  WaitlistNotifyNextDto,
} from './restaurant.dto.js';
import { answer } from './restaurant.errors.js';
import { ReservationSettingsService } from './reservations/reservation-settings.service.js';
import { ReservationService } from './reservations/reservation.service.js';
import { WaitlistService } from './waitlist/waitlist.service.js';

const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('business-reservations')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/reservations', version: '1' })
export class BusinessReservationsController {
  constructor(
    private readonly settings: ReservationSettingsService,
    private readonly reservations: ReservationService,
  ) {}

  /* ----------------------------------------------------- literal routes first */

  @Get('settings')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Whether this restaurant takes reservations and waitlist parties, and its terms.',
  })
  @ApiOkResponse({ description: 'The settings; a restaurant that never saved any takes nothing.' })
  async getSettings(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<ReservationSettings> {
    return this.settings.get(businessId);
  }

  @Put('settings')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('reservations')
  @ApiOperation({
    summary: 'Take reservations and waitlist parties; party sizes, durations, window and policy.',
    description: 'Taking either needs the listing’s time zone (`no_timezone` otherwise).',
  })
  @ApiOkResponse({ description: 'The settings.' })
  async putSettings(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ReservationSettingsWriteDto,
  ): Promise<ReservationSettings> {
    return answer(() => this.settings.put(businessId, body, principal.id));
  }

  @Post('settings/pause')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Stop taking reservations and waitlist parties.',
    description: 'Never gated by a plan: a restaurant may always stop.',
  })
  @ApiOkResponse({ description: 'The settings.' })
  async pause(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
  ): Promise<ReservationSettings> {
    return this.settings.pause(businessId, principal.id);
  }

  /**
   * P81b: the platform figures the console explains beside the settings it
   * edits. No `@Requires()` — reading the rules you are bound by is not a
   * capability anybody buys, and a restaurant whose plan lapsed still needs to
   * know when it may mark a no-show.
   */
  @Get('rules')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The platform’s booking rules as they resolve for this listing.',
    description: 'Explained, not edited: each is a Central Settings row, region-scoped.',
  })
  @ApiOkResponse({ description: 'The rules in force here.' })
  async rules(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<BusinessReservationRules> {
    return answer(() => this.settings.rules(businessId));
  }

  @Get('shifts')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The shifts seatings may start in.' })
  @ApiOkResponse({ description: 'The shifts.' })
  async shifts(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<ReservationShift[]> {
    return this.settings.shifts(businessId);
  }

  @Put('shifts')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('reservations')
  @ApiOperation({ summary: 'Replace the shifts. A shift left out is deleted.' })
  @ApiOkResponse({ description: 'The shifts.' })
  async putShifts(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: ReservationShiftListDto,
  ): Promise<ReservationShift[]> {
    return answer(() => this.settings.putShifts(businessId, body));
  }

  @Post('shifts/:shiftId/copy')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('reservations')
  @ApiOperation({
    summary: 'Copy a shift under a new name (P97b "shifts (copy)"). The copy starts inactive.',
  })
  @ApiOkResponse({ description: 'The shifts, the copy last.' })
  async copyShift(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Body() body: ShiftCopyDto,
  ): Promise<ReservationShift[]> {
    return answer(() => this.settings.copyShift(businessId, shiftId, body));
  }

  @Get('areas')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The seating areas and their covers — the inventory.' })
  @ApiOkResponse({ description: 'The areas.' })
  async areas(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<ReservationArea[]> {
    return this.settings.areas(businessId);
  }

  @Put('areas')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('reservations')
  @ApiOperation({
    summary: 'Replace the seating areas.',
    description: 'An area left out is retired, never deleted: a booking still names where it sat.',
  })
  @ApiOkResponse({ description: 'The areas.' })
  async putAreas(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: ReservationAreaListDto,
  ): Promise<ReservationArea[]> {
    return answer(() => this.settings.putAreas(businessId, body));
  }

  @Get('links')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Booking links, with how many bookings each brought.' })
  @ApiOkResponse({ description: 'The links, newest first.' })
  async links(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<BookingLink[]> {
    return this.settings.links(businessId);
  }

  @Post('links')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('reservations')
  @ApiOperation({
    summary: 'Create a booking link for a website, a map listing or a social profile.',
  })
  @ApiOkResponse({ description: 'The link.' })
  async createLink(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: BookingLinkWriteDto,
  ): Promise<BookingLink> {
    return answer(() => this.settings.createLink(businessId, body, principal.id));
  }

  @Put('links/:linkId')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Turn a booking link off or back on. Never gated by a plan.' })
  @ApiOkResponse({ description: 'The links.' })
  async setLink(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
    @Body() body: BookingLinkActiveDto,
  ): Promise<BookingLink[]> {
    return answer(() => this.settings.setLinkActive(businessId, linkId, body.active));
  }

  /* ------------------------------------------------------------------ book */

  @Get()
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The book: reservations by slot range and status, soonest first.',
    description:
      'Each carries the guest’s contact and record here (visits, no-shows, late cancels).',
  })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: ReservationListQueryDto,
  ): Promise<{ items: BusinessReservation[]; total: number }> {
    return this.reservations.listForBusiness(
      businessId,
      {
        status: query.status,
        from: query.from === undefined ? undefined : new Date(query.from),
        to: query.to === undefined ? undefined : new Date(query.to),
      },
      { limit: query.limit ?? 50, offset: query.offset ?? 0 },
    );
  }

  @Post()
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('reservations')
  @ApiOperation({
    summary: 'Take a booking by phone or at the door.',
    description: 'No notice applies; the room’s shifts, areas and capacity do.',
  })
  @ApiOkResponse({ description: 'The confirmed reservation.' })
  async create(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: HostReservationCreateDto,
  ): Promise<BusinessReservation> {
    return answer(() => this.reservations.hostCreate(businessId, body, principal.id));
  }

  @Get(':reservationId')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One reservation in the book.' })
  @ApiOkResponse({ description: 'The reservation.' })
  async get(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
  ): Promise<BusinessReservation> {
    return answer(() => this.reservations.getForBusiness(businessId, reservationId));
  }

  @Post(':reservationId/action')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Arrive, seat, complete, no-show or cancel a booking.',
    description:
      'Never gated by a plan. A no-show is allowed `reservation.no_show_grace_minutes` after the ' +
      'start and records the policy’s fee (never charged).',
  })
  @ApiOkResponse({ description: 'The reservation.' })
  async act(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ReservationHostActionDto,
  ): Promise<BusinessReservation> {
    return answer(() =>
      this.reservations.hostAction(
        businessId,
        reservationId,
        body.action,
        body.note ?? null,
        principal.id,
      ),
    );
  }
}

@ApiTags('business-waitlist')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/waitlist', version: '1' })
export class BusinessWaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Get()
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The line: parties waiting or notified, and those that left in the last hours.',
  })
  @ApiOkResponse({ description: 'The parties, first in line first.' })
  async list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<{ items: BusinessWaitlistParty[] }> {
    return { items: await this.waitlist.listForBusiness(businessId) };
  }

  @Post('parties')
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('reservations')
  @ApiOperation({ summary: 'Add a walk-in to the line.' })
  @ApiOkResponse({ description: 'The party. A number given gets the status link by SMS.' })
  async add(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: WaitlistJoinDto,
  ): Promise<BusinessWaitlistParty> {
    return answer(() => this.waitlist.hostAdd(businessId, body, principal.id));
  }

  @Post('notify-next')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'A table is free: tell the first party in line it seats.',
    description: 'Opens the claim window (`waitlist.claim_window_minutes`). Never gated by a plan.',
  })
  @ApiOkResponse({ description: 'The notified party.' })
  async notifyNext(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: WaitlistNotifyNextDto,
  ): Promise<BusinessWaitlistParty> {
    return answer(() => this.waitlist.notifyNext(businessId, body.tableSize ?? null, principal.id));
  }

  @Post(':partyId/action')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Notify (table ready), seat, remove or record a no-show.',
    description: 'Never gated by a plan.',
  })
  @ApiOkResponse({ description: 'The party.' })
  async act(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('partyId', ParseUUIDPipe) partyId: string,
    @CurrentUser() principal: Principal,
    @Body() body: WaitlistHostActionDto,
  ): Promise<BusinessWaitlistParty> {
    return answer(() => this.waitlist.hostAction(businessId, partyId, body.action, principal.id));
  }
}

@ApiTags('business-kiosks')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/kiosks', version: '1' })
export class BusinessKiosksController {
  constructor(private readonly kiosks: KioskService) {}

  @Get()
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This restaurant’s kiosks.' })
  @ApiOkResponse({ description: 'The kiosks, newest first. Tokens are never shown again.' })
  async list(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<Kiosk[]> {
    return this.kiosks.list(businessId);
  }

  @Post()
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @Requires('kiosk')
  @ApiOperation({
    summary: 'Set up a self check-in kiosk.',
    description: 'Answers the device token **once**; enter it on the kiosk.',
  })
  @ApiOkResponse({ description: '`{ kiosk, token }`.' })
  async create(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: KioskWriteDto,
  ): Promise<KioskCreated> {
    return answer(() => this.kiosks.create(businessId, body, principal.id));
  }

  @Post(':kioskId/revoke')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RESERVATION_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Sign a kiosk out for good. Never gated by a plan.' })
  @ApiOkResponse({ description: 'The kiosks.' })
  async revoke(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('kioskId', ParseUUIDPipe) kioskId: string,
  ): Promise<Kiosk[]> {
    return answer(() => this.kiosks.revoke(businessId, kioskId));
  }
}
