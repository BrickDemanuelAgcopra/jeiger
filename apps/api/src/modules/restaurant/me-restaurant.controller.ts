/**
 * A guest's own reservations and waitlist places (P81 · `RST-1`), and the
 * status link a party with no account follows.
 *
 * The `me/` routes are the account's own rows — another account's is the same
 * 404 as none. **No `@Requires()`, waived `universal`**: confirming, changing
 * and cancelling one's own booking asks the business's capability at the act
 * (confirm and modify) or none at all (cancel — nobody may be kept in a
 * booking by a plan).
 *
 * The status link is `@Public()`: the token is the credential (ADR-054's
 * recipe, `t` in `SENSITIVE_KEYS`), throttled in the token-guessing bucket,
 * waived `signed-callback`.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Reservation, WaitlistParty } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { InvitationThrottle } from '../../security/throttle-buckets.js';
import { buildFlagContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  ReservationConfirmDto,
  ReservationModifyDto,
  RestaurantPageQueryDto,
  StatusTokenBodyDto,
  StatusTokenQueryDto,
} from './restaurant.dto.js';
import { answer } from './restaurant.errors.js';
import type { RestaurantHttpRequest } from './restaurants.controller.js';
import { ReservationService } from './reservations/reservation.service.js';
import { WaitlistService } from './waitlist/waitlist.service.js';

@ApiTags('me-reservations')
@ApiBearerAuth()
@Controller({ path: 'me/reservations', version: '1' })
export class MeReservationsController {
  constructor(private readonly reservations: ReservationService) {}

  @Get()
  @ApiOperation({ summary: 'My reservations, latest first.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async list(
    @CurrentUser() principal: Principal,
    @Query() query: RestaurantPageQueryDto,
  ): Promise<{ items: Reservation[]; total: number }> {
    return this.reservations.listOwn(principal.id, {
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  @Get(':reservationId')
  @ApiOperation({ summary: 'One of my reservations.' })
  @ApiOkResponse({ description: 'The reservation.' })
  async get(
    @CurrentUser() principal: Principal,
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
  ): Promise<Reservation> {
    return answer(() => this.reservations.getOwn(principal.id, reservationId));
  }

  @Post(':reservationId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm a held table with the guest’s details.',
    description:
      'A policy that holds a card names one of the guest’s saved methods (`card_required`, ' +
      '`unknown_card`); a lapsed hold is `hold_expired`.',
  })
  @ApiOkResponse({ description: 'The confirmed reservation.' })
  async confirm(
    @CurrentUser() principal: Principal,
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
    @Req() request: RestaurantHttpRequest,
    @Body() body: ReservationConfirmDto,
  ): Promise<Reservation> {
    return answer(() =>
      this.reservations.confirm(
        { userId: principal.id, flags: buildFlagContext(request) },
        reservationId,
        body,
      ),
    );
  }

  @Patch(':reservationId')
  @ApiOperation({ summary: 'Change a confirmed reservation’s time, party size or area.' })
  @ApiOkResponse({ description: 'The reservation.' })
  async modify(
    @CurrentUser() principal: Principal,
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
    @Req() request: RestaurantHttpRequest,
    @Body() body: ReservationModifyDto,
  ): Promise<Reservation> {
    return answer(() =>
      this.reservations.modify(
        { userId: principal.id, flags: buildFlagContext(request) },
        reservationId,
        body,
      ),
    );
  }

  @Post(':reservationId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel my reservation.',
    description: 'Inside the policy’s free window it is free; after it, the fee is recorded.',
  })
  @ApiOkResponse({ description: 'The cancelled reservation.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
  ): Promise<Reservation> {
    return answer(() => this.reservations.cancelOwn(principal.id, reservationId));
  }
}

@ApiTags('me-waitlist')
@ApiBearerAuth()
@Controller({ path: 'me/waitlist', version: '1' })
export class MeWaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Get()
  @ApiOperation({ summary: 'My waitlist places, latest first.' })
  @ApiOkResponse({ description: 'The parties.' })
  async list(@CurrentUser() principal: Principal): Promise<{ items: WaitlistParty[] }> {
    return { items: await this.waitlist.listOwn(principal.id) };
  }

  @Get(':partyId')
  @ApiOperation({ summary: 'My live place in line (feature map §22 "live status").' })
  @ApiOkResponse({ description: 'The party, with its position and the live estimate.' })
  async get(
    @CurrentUser() principal: Principal,
    @Param('partyId', ParseUUIDPipe) partyId: string,
  ): Promise<WaitlistParty> {
    return answer(() => this.waitlist.statusOwn(principal.id, partyId));
  }

  @Post(':partyId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Leave the waitlist.' })
  @ApiOkResponse({ description: 'The party.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param('partyId', ParseUUIDPipe) partyId: string,
  ): Promise<WaitlistParty> {
    return answer(() => this.waitlist.cancelOwn(principal.id, partyId));
  }
}

@ApiTags('waitlist-status')
@InvitationThrottle()
@Controller({ path: 'waitlist/status', version: '1' })
export class WaitlistStatusController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'A party’s live status, by the link it was texted.',
    description: 'For a party with no account. The link is replaced by each later message.',
  })
  @ApiOkResponse({ description: 'The party.' })
  async get(@Query() query: StatusTokenQueryDto): Promise<WaitlistParty> {
    return answer(() => this.waitlist.statusByToken(query.t));
  }

  @Post('cancel')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Leave the waitlist, by the link it was texted.' })
  @ApiOkResponse({ description: 'The party.' })
  async cancel(@Body() body: StatusTokenBodyDto): Promise<WaitlistParty> {
    return answer(() => this.waitlist.cancelByToken(body.t));
  }
}
