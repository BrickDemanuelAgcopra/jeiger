/**
 * `/api/v1/events/:eventId/results` — TASK-262 (`EVT-24`, PRD §12 q1486): a
 * friendly game's scores. Entering and confirming are for the people playing,
 * once the game has started; like every other part of an event already made,
 * neither is sold separately, so the writes carry no `@Requires()` (waived
 * `universal` in the sweep, as the occasion's are).
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsArray, IsInt, IsUUID } from 'class-validator';
import {
  GameResultWriteSchema,
  fieldErrorsFromZod,
  type GameResult,
  type GameResultList,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventGameResultsService } from './event-game-results.service.js';

export class GameResultBodyDto {
  @ApiProperty({ minimum: 1, maximum: 50 })
  @IsInt()
  round!: number;

  @ApiProperty({ type: 'array', items: { type: 'object' }, description: 'Two sides.' })
  @IsArray()
  sides!: unknown[];

  @ApiProperty({ type: [Number], description: 'One score per side.' })
  @IsArray()
  score!: number[];
}

export class GameResultParamDto extends EventParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  resultId!: string;
}

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/results', version: '1' })
export class EventGameResultsController {
  constructor(private readonly results: EventGameResultsService) {}

  @Get()
  @ApiOperation({ summary: 'A friendly game’s scores, and whether this viewer may enter one.' })
  @ApiOkResponse({ description: '`GameResultList`.' })
  async list(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<GameResultList> {
    return translateEventError(async () => this.results.list(principal.id, params.eventId));
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Enter a result: two sides and a score.' })
  @ApiOkResponse({ description: '`GameResult`, unconfirmed.' })
  async enter(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: GameResultBodyDto,
  ): Promise<GameResult> {
    const parsed = GameResultWriteSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));
    return translateEventError(async () =>
      this.results.enter(principal.id, params.eventId, parsed.data),
    );
  }

  @Post(':resultId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm somebody else’s result.' })
  @ApiOkResponse({ description: '`GameResult`, confirmed.' })
  async confirm(
    @CurrentUser() principal: Principal,
    @Param() params: GameResultParamDto,
  ): Promise<GameResult> {
    return translateEventError(async () =>
      this.results.confirm(principal.id, params.eventId, params.resultId),
    );
  }
}
