/**
 * `/api/v1/events/:eventId/guests…` — a Meetup Event's RSVPs (TASK-173 ·
 * `RSVP-6`–`RSVP-9`; PDD §8.13). The rules are `MeetupGuestService`'s header.
 *
 * | route | who | gate |
 * |---|---|---|
 * | `GET  …/guests/public` | whoever may see the event (`@Public()`) | a read |
 * | `GET  …/guests/me` | a signed-in guest, or a visitor's `x-jeiger-guest-pass` (`@Public()`) | a read |
 * | `POST …/guests/me` | a signed-in person | **no `@Requires()`, waived `universal`**: answering an event is not a tier of anything (the in-app invitation's rule) |
 * | `POST …/guests/email-code` | a share-link visitor (`@Public()`) | the `otp` throttle; same answer for any address |
 * | `POST …/guests/email-code/verify` | a share-link visitor (`@Public()`) | the `otp` throttle; answers the guest pass once |
 * | `POST …/guests/pass` | a visitor with `x-jeiger-guest-pass` (`@Public()`) | the `otp` throttle |
 * | `GET  …/guests` | the hosts (editors and hosts) | a read |
 * | `POST …/guests/:guestId/approve`, `/decline`, `/admit` | an editor | `@Requires('event.create.meetup')` |
 * | `POST …/guests/me/qr` | a Going/Approved guest, signed in or by `x-jeiger-guest-pass` (`@Public()`) | the `invitation` throttle; `qr_checkin` asked (TASK-223) |
 * | `POST …/guests/check-ins` | the hosts (editors and hosts) | **no `@Requires()`, waived `universal`** (`RSVP-3`'s door); `qr_checkin` asked |
 * | `POST`/`DELETE …/guests/:guestId/check-in` | the hosts | **no `@Requires()`, waived `universal`** (`RSVP-3`'s manual mark) |
 *
 * The guest pass travels in the `x-jeiger-guest-pass` header, never a query string
 * (it would land in logs and `Referer`); the web BFF reads it from the
 * cookie it set. It is never logged (the pino redaction list names the header).
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  CheckInScanSchema,
  MEETUP_ANSWERS,
  MeetupAnswerWriteSchema,
  MeetupEmailCodeRequestSchema,
  MeetupRsvpSettingsWriteSchema,
  type AttendeeQr,
  type MeetupAnswer,
  type MeetupCheckIn,
  type MeetupGuestList,
  type MeetupGuestPass,
  type MeetupGuestRow,
  type MeetupPublicGuests,
  type MeetupRsvpSettingsView,
  type MyMeetupGuest,
} from '@jeiger/contracts';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import type { Request } from 'express';
import { z } from 'zod';

import { Public } from '../../../common/decorators/public.decorator.js';
import {
  InvitationThrottle,
  OtpThrottle as OtpBucket,
} from '../../../security/throttle-buckets.js';
import { buildEntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { buildFlagContext } from '../../flags/flag-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { RsvpAnswerDto, RsvpEventParamDto, RsvpQuestionDto } from '../dto/rsvp.dto.js';
import { CheckInScanDto } from '../dto/waitlist.dto.js';
import { actorOf, parse, type ActorRequest } from '../rsvp.controller.js';
import { RsvpRejectedError, translateRsvpError } from '../rsvp-errors.js';
import { MeetupCheckInService } from './meetup-check-in.service.js';
import { MeetupGuestService } from './meetup-guest.service.js';

/** The header a visitor's guest pass rides in. */
export const GUEST_PASS_HEADER = 'x-jeiger-guest-pass';

export class MeetupAnswerDto {
  @ApiProperty({ enum: MEETUP_ANSWERS })
  @IsIn(MEETUP_ANSWERS)
  answer!: MeetupAnswer;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  plusOnes?: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  plusOneNames?: string[];

  @ApiPropertyOptional({ type: [RsvpAnswerDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RsvpAnswerDto)
  answers?: RsvpAnswerDto[];
}

export class MeetupEmailCodeDto {
  @ApiProperty({ format: 'email' })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ description: 'How the hosts will know you.' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;
}

export class MeetupEmailCodeVerifyDto extends MeetupEmailCodeDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/u)
  code!: string;

  @ApiProperty({ type: MeetupAnswerDto })
  @ValidateNested()
  @Type(() => MeetupAnswerDto)
  answer!: MeetupAnswerDto;
}

export class MeetupRsvpOptionsDto {
  @ApiProperty() @IsBoolean() allowMaybe!: boolean;
  @ApiProperty() @IsBoolean() approvalRequired!: boolean;
  @ApiProperty() @IsBoolean() plusOneNamesRequired!: boolean;
  @ApiProperty() @IsBoolean() shareLinkRsvp!: boolean;
  @ApiProperty() @IsBoolean() hideGuestList!: boolean;
  @ApiProperty() @IsBoolean() hideGuestCount!: boolean;
  @ApiProperty() @IsBoolean() remindersEnabled!: boolean;
  @ApiProperty() @IsBoolean() guestUploads!: boolean;
}

export class MeetupRsvpSettingsDto {
  @ApiProperty({ nullable: true, minimum: 1, description: 'Null: no limit.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity!: number | null;

  @ApiPropertyOptional({ format: 'date-time', description: 'The deadline. Defaults to the start.' })
  @IsOptional()
  @IsISO8601()
  closesAt?: string;

  @ApiProperty({ minimum: 0, description: 'The +1s one guest may bring.' })
  @IsInt()
  @Min(0)
  @Max(100)
  maxGuests!: number;

  @ApiPropertyOptional({ type: [RsvpQuestionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RsvpQuestionDto)
  questions?: RsvpQuestionDto[];

  @ApiPropertyOptional({
    description: 'TASK-260: false refuses Going once full instead of queueing. Absent: unchanged.',
  })
  @IsOptional()
  @IsBoolean()
  waitlistEnabled?: boolean;

  @ApiProperty({ type: MeetupRsvpOptionsDto })
  @ValidateNested()
  @Type(() => MeetupRsvpOptionsDto)
  options!: MeetupRsvpOptionsDto;
}

export class MeetupGuestParamDto extends RsvpEventParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  guestId!: string;
}

const VerifySchema = MeetupEmailCodeRequestSchema.extend({
  code: z.string().regex(/^\d{6}$/u),
  answer: MeetupAnswerWriteSchema,
}).strict();

type GuestRequest = RequestWithPrincipal & Request & ActorRequest;

function countryOf(request: Request): string | undefined {
  const value = request.headers['cf-ipcountry'];
  return typeof value === 'string' && /^[A-Z]{2}$/u.test(value) ? value : undefined;
}

@ApiTags('events')
@Controller({ path: 'events/:eventId/guests', version: '1' })
export class MeetupGuestsController {
  constructor(
    private readonly guests: MeetupGuestService,
    private readonly checkIns: MeetupCheckInService,
  ) {}

  @Get('public')
  @Public()
  @ApiOperation({ summary: 'Who is going to this Meetup, as other guests see it (RSVP-6).' })
  @ApiOkResponse({ description: 'Names and counts, unless the hosts hid them.' })
  async publicView(
    @Req() request: GuestRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<MeetupPublicGuests> {
    return translateRsvpError(async () =>
      this.guests.publicView(request.user?.id ?? null, params.eventId, {
        country: countryOf(request),
      }),
    );
  }

  @Get('me')
  @Public()
  @ApiOperation({ summary: 'Your own answer, signed in or with a guest pass.' })
  @ApiOkResponse({ description: 'Your guest row, or null.' })
  async mine(
    @Req() request: GuestRequest,
    @Param() params: RsvpEventParamDto,
    @Headers(GUEST_PASS_HEADER) pass?: string,
  ): Promise<MyMeetupGuest | null> {
    const identity =
      request.user !== undefined
        ? ({ kind: 'user', userId: request.user.id } as const)
        : typeof pass === 'string' && pass.length > 0
          ? ({ kind: 'pass', pass } as const)
          : null;
    if (identity === null) return null;
    return translateRsvpError(async () => this.guests.mine(identity, params.eventId));
  }

  @Post('me')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Answer a Meetup as yourself: Going, Maybe or Can’t Go (RSVP-6).' })
  @ApiOkResponse({ description: 'Your guest row: going, waitlist, pending approval…' })
  async answer(
    @CurrentUser() principal: Principal,
    @Req() request: GuestRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: MeetupAnswerDto,
  ): Promise<MyMeetupGuest> {
    const write = parse(MeetupAnswerWriteSchema, body);
    return translateRsvpError(async () =>
      this.guests.answerAsUser(principal.id, params.eventId, write, {
        country: countryOf(request),
      }),
    );
  }

  @Post('email-code')
  @Public()
  @OtpBucket()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Send a code to your email to answer without an account (RSVP-7).',
    description: 'The same answer whether or not the address is known.',
  })
  async emailCode(
    @Req() request: GuestRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: MeetupEmailCodeDto,
  ): Promise<{ sent: true } | { retryAfterSeconds: number }> {
    const input = parse(MeetupEmailCodeRequestSchema, body);
    return translateRsvpError(async () =>
      this.guests.startEmailCode(params.eventId, input, request.ip),
    );
  }

  @Post('email-code/verify')
  @Public()
  @OtpBucket()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The code, and your answer. Answers your guest pass, once.' })
  async verify(
    @Req() request: GuestRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: MeetupEmailCodeVerifyDto,
  ): Promise<MeetupGuestPass> {
    const input = parse(VerifySchema, body);
    return translateRsvpError(async () =>
      this.guests.verifyEmailCode(params.eventId, input, { country: countryOf(request) }),
    );
  }

  @Post('pass')
  @Public()
  @OtpBucket()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Change your answer with your guest pass.' })
  async answerWithPass(
    @Req() request: GuestRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: MeetupAnswerDto,
    @Headers(GUEST_PASS_HEADER) pass?: string,
  ): Promise<MyMeetupGuest> {
    const write = parse(MeetupAnswerWriteSchema, body);
    return translateRsvpError(async () =>
      this.guests.answerWithPass(pass ?? '', params.eventId, write, {
        country: countryOf(request),
      }),
    );
  }

  @Get('settings')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'The Meetup’s RSVP settings, for its editors (RSVP-6, RSVP-9).' })
  @ApiOkResponse({ description: 'Capacity, deadline, +1s, questions and the options.' })
  async settings(
    @CurrentUser() principal: Principal,
    @Param() params: RsvpEventParamDto,
  ): Promise<MeetupRsvpSettingsView> {
    return translateRsvpError(async () => this.guests.settingsView(principal.id, params.eventId));
  }

  @Put('settings')
  @ApiBearerAuth()
  @Requires('event.create.meetup')
  @ApiOperation({
    summary: 'Set the Meetup’s RSVP settings; a raised capacity lets the waitlist in.',
  })
  @ApiOkResponse({ description: 'The settings as saved.' })
  async setSettings(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: MeetupRsvpSettingsDto,
  ): Promise<MeetupRsvpSettingsView> {
    const write = parse(MeetupRsvpSettingsWriteSchema, body);
    return translateRsvpError(async () =>
      this.guests.setSettings(actorOf(principal, request), params.eventId, write),
    );
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Every guest, for the hosts: statuses, +1s, answers (RSVP-8, RSVP-9).' })
  async list(
    @CurrentUser() principal: Principal,
    @Param() params: RsvpEventParamDto,
  ): Promise<MeetupGuestList> {
    return translateRsvpError(async () => this.guests.hostList(principal.id, params.eventId));
  }

  @Post(':guestId/approve')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Requires('event.create.meetup')
  @ApiOperation({ summary: 'Approve a guest waiting for approval.' })
  @ApiOkResponse({ description: 'The guest, as the hosts now see them.' })
  async approve(
    @CurrentUser() principal: Principal,
    @Param() params: MeetupGuestParamDto,
  ): Promise<MeetupGuestRow> {
    return translateRsvpError(async () =>
      this.guests.decide(principal.id, params.eventId, params.guestId, 'approve'),
    );
  }

  @Post(':guestId/decline')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Requires('event.create.meetup')
  @ApiOperation({ summary: 'Decline a guest; their place goes to the waitlist.' })
  @ApiOkResponse({ description: 'The guest, as the hosts now see them.' })
  async decline(
    @CurrentUser() principal: Principal,
    @Param() params: MeetupGuestParamDto,
  ): Promise<MeetupGuestRow> {
    return translateRsvpError(async () =>
      this.guests.decide(principal.id, params.eventId, params.guestId, 'decline'),
    );
  }

  @Post(':guestId/admit')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Requires('event.create.meetup')
  @ApiOperation({ summary: 'Admit a guest whatever the capacity (the hosts’ override).' })
  @ApiOkResponse({ description: 'The guest, as the hosts now see them.' })
  async admit(
    @CurrentUser() principal: Principal,
    @Param() params: MeetupGuestParamDto,
  ): Promise<MeetupGuestRow> {
    return translateRsvpError(async () =>
      this.guests.decide(principal.id, params.eventId, params.guestId, 'admit'),
    );
  }

  /*
   * TASK-223 · `RSVP-3` for a Meetup's guests (q1343). `me/qr` and
   * `:guestId/check-in` differ from the decision routes in their last segment
   * and `check-ins` in its length, so none shadows another (P54).
   */

  @Post('me/qr')
  @Public()
  @InvitationThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Your attendee code for this Meetup, signed in or with your guest pass (RSVP-3).',
    description:
      'Going and approved guests only. A POST because it **mints**: every ask replaces the code, ' +
      'so a forwarded screenshot stops working. Only its SHA-256 is stored.',
  })
  @ApiOkResponse({ description: 'The code, shown once, and the scanner window.' })
  async qr(
    @Req() request: GuestRequest,
    @Param() params: RsvpEventParamDto,
    @Headers(GUEST_PASS_HEADER) pass?: string,
  ): Promise<AttendeeQr> {
    const identity =
      request.user !== undefined
        ? ({ kind: 'user', userId: request.user.id } as const)
        : typeof pass === 'string' && pass.length > 0
          ? ({ kind: 'pass', pass } as const)
          : null;
    if (identity === null) {
      // Nobody we know: the same refusal a guest who is not going gets.
      return translateRsvpError(async () => {
        throw new RsvpRejectedError(
          'checkin_not_attending',
          'Only a guest who is going has a code for this event.',
        );
      });
    }
    const country = buildEntitlementContext(request).country;
    return translateRsvpError(async () =>
      this.checkIns.mintQr(
        identity,
        params.eventId,
        buildFlagContext(request),
        country === undefined ? {} : { region: country },
      ),
    );
  }

  @Post('check-ins')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Check a guest in from their scanned code (the hosts).',
    description:
      'Inside `RSVP-3`’s window only. A code that names no guest **of this Meetup** answers the ' +
      'same as one that never existed; a guest already in answers `alreadyCheckedIn`.',
  })
  @ApiOkResponse({ description: 'The guest, as the hosts now see them.' })
  async scan(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: CheckInScanDto,
  ): Promise<MeetupCheckIn> {
    const write = parse(CheckInScanSchema, { token: body.token });
    return translateRsvpError(async () =>
      this.checkIns.scan(actorOf(principal, request), params.eventId, write.token),
    );
  }

  @Post(':guestId/check-in')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check a guest in by hand, from the hosts’ list.' })
  @ApiOkResponse({ description: 'The guest, as the hosts now see them.' })
  async checkIn(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: MeetupGuestParamDto,
  ): Promise<MeetupCheckIn> {
    return translateRsvpError(async () =>
      this.checkIns.checkIn(actorOf(principal, request), params.eventId, params.guestId),
    );
  }

  @Delete(':guestId/check-in')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Undo a check-in made by mistake.' })
  @ApiOkResponse({ description: 'The guest, as the hosts now see them.' })
  async undoCheckIn(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: MeetupGuestParamDto,
  ): Promise<MeetupCheckIn> {
    return translateRsvpError(async () =>
      this.checkIns.undo(actorOf(principal, request), params.eventId, params.guestId),
    );
  }
}
