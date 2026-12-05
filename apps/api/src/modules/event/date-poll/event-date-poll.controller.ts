/**
 * `/api/v1/events/:eventId/date-poll` — TASK-260 (`EVT-24`, PRD §12 q1486): a
 * party's "poll your guests". Setting the dates and picking one are the
 * hosts'; voting is the invited people's. Like every edit of an event already
 * made, none is sold separately, so the writes carry no `@Requires()` (waived
 * `universal` in the sweep, as the occasion's are).
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsArray } from 'class-validator';
import { IsInt } from 'class-validator';
import {
  DatePollPickSchema,
  DatePollVoteSchema,
  DatePollWriteSchema,
  fieldErrorsFromZod,
  type DatePollView,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventDatePollService } from './event-date-poll.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

export class DatePollBodyDto {
  @ApiProperty({ type: [String], description: 'Two to five ISO date-times.' })
  @IsArray()
  options!: string[];
}

export class DatePollVoteDto {
  @ApiProperty({ type: [Number], description: 'The indexes this person can make.' })
  @IsArray()
  options!: number[];
}

export class DatePollPickDto {
  @ApiProperty({ minimum: 0 })
  @IsInt()
  option!: number;
}

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/date-poll', version: '1' })
export class EventDatePollController {
  constructor(private readonly polls: EventDatePollService) {}

  @Get()
  @ApiOperation({ summary: 'The date poll, as this viewer sees it.' })
  @ApiOkResponse({ description: '`DatePollView`.' })
  async read(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<DatePollView> {
    return translateEventError(async () => {
      const view = await this.polls.read(principal.id, params.eventId);
      if (view === null) throw new NotFoundException('This event has no date poll.');
      return view;
    });
  }

  @Put()
  @ApiOperation({ summary: 'Offer two to five dates; the first becomes the start for now.' })
  @ApiOkResponse({ description: '`DatePollView`.' })
  async set(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: DatePollBodyDto,
  ): Promise<DatePollView> {
    const parsed = DatePollWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateEventError(async () =>
      this.polls.set(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
        parsed.data,
      ),
    );
  }

  @Post('vote')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Say which of the dates you can make.' })
  @ApiOkResponse({ description: '`DatePollView`.' })
  async vote(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: DatePollVoteDto,
  ): Promise<DatePollView> {
    const parsed = DatePollVoteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateEventError(async () =>
      this.polls.vote(principal.id, params.eventId, parsed.data),
    );
  }

  @Post('pick')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pick the date: it becomes the start, and the poll closes.' })
  @ApiOkResponse({ description: '`DatePollView`.' })
  async pick(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: DatePollPickDto,
  ): Promise<DatePollView> {
    const parsed = DatePollPickSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateEventError(async () =>
      this.polls.pick(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
        parsed.data,
      ),
    );
  }
}
