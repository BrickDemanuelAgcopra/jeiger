/**
 * The kiosk's own routes (P81 · `RST-1`, the full kiosk P97b · `RST-2`;
 * feature map §22 row 4): its session (the business, its languages and request
 * options, the waitlist's summary, the floor as counts), joining the waitlist,
 * a kiosk party's place in line, and checking in a reservation by its code.
 *
 * `@Public()` to the JWT guard and authenticated by `KioskGuard` — a device
 * token, not a person. **No `@Requires()`, waived `device` in the sweep**:
 * there is no `Principal` to resolve a capability for, and what the device may
 * do is `can('kiosk')` on the business owner's plan, asked per request in
 * `KioskService`. Check-in guesses codes, so it sits in the token-guessing
 * throttle bucket.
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
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  KioskCheckInResult,
  KioskPartyStatus,
  KioskSession,
  KioskWaitlistResult,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import { buildFlagContext } from '../../flags/flag-context.js';
import type { RestaurantKioskRow } from '../entities/restaurant.entities.js';
import { KioskCheckInDto, KioskWaitlistJoinDto } from '../restaurant.dto.js';
import { answer } from '../restaurant.errors.js';
import type { RestaurantHttpRequest } from '../restaurants.controller.js';
import { CurrentKiosk, KIOSK_TOKEN_HEADER, KioskGuard } from './kiosk.guard.js';
import { KioskService } from './kiosk.service.js';

@ApiTags('kiosk')
@ApiHeader({ name: KIOSK_TOKEN_HEADER, required: true, description: 'The kiosk’s device token.' })
@Public()
@UseGuards(KioskGuard)
@Controller({ path: 'kiosk', version: '1' })
export class KioskController {
  constructor(private readonly kiosks: KioskService) {}

  @Get('session')
  @ApiOperation({ summary: 'Who this kiosk serves, in which language, and the waitlist now.' })
  @ApiOkResponse({ description: 'The session.' })
  async session(
    @CurrentKiosk() kiosk: RestaurantKioskRow,
    @Req() request: RestaurantHttpRequest,
  ): Promise<KioskSession> {
    return answer(() => this.kiosks.session(kiosk, buildFlagContext(request)));
  }

  @Post('waitlist')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'A walk-in joins the waitlist at the kiosk.',
    description:
      'A number given gets SMS updates and the status link; the screen shows the place and wait.',
  })
  @ApiOkResponse({ description: 'The place in line and the quoted wait.' })
  async join(
    @CurrentKiosk() kiosk: RestaurantKioskRow,
    @Req() request: RestaurantHttpRequest,
    @Body() body: KioskWaitlistJoinDto,
  ): Promise<KioskWaitlistResult> {
    return answer(() => this.kiosks.joinWaitlist(kiosk, body, buildFlagContext(request)));
  }

  @Get('waitlist/:partyId')
  @ApiOperation({
    summary: 'A party this kiosk took: its place in line, and whether its table is ready.',
    description: 'No name and no number. The wait is the one quoted at joining — never re-asked.',
  })
  @ApiOkResponse({ description: 'The party’s place.' })
  async party(
    @CurrentKiosk() kiosk: RestaurantKioskRow,
    @Req() request: RestaurantHttpRequest,
    @Param('partyId', ParseUUIDPipe) partyId: string,
  ): Promise<KioskPartyStatus> {
    return answer(() => this.kiosks.partyStatus(kiosk, partyId, buildFlagContext(request)));
  }

  @Post('check-in')
  @HttpCode(HttpStatus.OK)
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Check a reservation in by its confirmation code.',
    description: 'The host sees it arrive. The answer carries no name and no contact.',
  })
  @ApiOkResponse({ description: 'The reservation’s time, party size and area.' })
  async checkIn(
    @CurrentKiosk() kiosk: RestaurantKioskRow,
    @Req() request: RestaurantHttpRequest,
    @Body() body: KioskCheckInDto,
  ): Promise<KioskCheckInResult> {
    return answer(() => this.kiosks.checkIn(kiosk, body, buildFlagContext(request)));
  }
}
