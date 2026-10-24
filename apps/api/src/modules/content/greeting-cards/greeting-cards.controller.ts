/**
 * Digital greeting cards (TASK-176 · `EVT-17`; PRD §12 q1285).
 *
 * | Route | Who |
 * |---|---|
 * | `GET /me/greeting-cards`, `GET /greeting-cards/:id` | the owner |
 * | `POST /greeting-cards`, `PATCH /greeting-cards/:id`, `POST …/:id/share` | the owner · `@Requires('greeting_card.create')` |
 * | `DELETE /greeting-cards/:id`, `POST …/:id/withdraw` | the owner, no `@Requires()` — taking your own card down is never gated (the sweep's `self-service` waiver) |
 * | `GET /greeting-cards/shared?t=` | `@Public()` — anybody holding the link |
 *
 * The shared read takes the token as `t`, a query parameter the logger
 * already redacts (`redaction.ts`), answers `no-store`, and counts nothing.
 * `shared` is declared before `:id`, which would refuse it as a non-uuid.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import {
  GreetingCardWriteSchema,
  INVITATION_ART,
  INVITATION_EFFECTS,
  INVITATION_FONTS,
  INVITATION_PALETTES,
  type GreetingCard,
  type GreetingCardList,
  type GreetingCardPublic,
  type GreetingCardShare,
} from '@jeiger/contracts';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { z } from 'zod';

import { Public } from '../../../common/decorators/public.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { GreetingCardRejectedError, GreetingCardService } from './greeting-card.service.js';

export class GreetingCardDto {
  @ApiProperty({ enum: INVITATION_ART, nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsIn(INVITATION_ART)
  art!: string | null;

  @ApiProperty({ enum: INVITATION_PALETTES, nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsIn(INVITATION_PALETTES)
  palette!: string | null;

  @ApiProperty({ nullable: true, minimum: 0, maximum: 359 })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(359)
  customHue!: number | null;

  @ApiProperty({ enum: INVITATION_FONTS })
  @IsIn(INVITATION_FONTS)
  font!: string;

  @ApiProperty({ enum: INVITATION_EFFECTS })
  @IsIn(INVITATION_EFFECTS)
  effect!: string;

  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @MaxLength(2_000)
  message!: string;

  @ApiProperty({ nullable: true, maxLength: 80 })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(80)
  toName!: string | null;

  @ApiProperty({ nullable: true, maxLength: 80 })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(80)
  fromName!: string | null;
}

export class GreetingCardIdDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class GreetingCardTokenDto {
  @ApiProperty({ description: 'The share link’s token.' })
  @IsString()
  @MaxLength(64)
  t!: string;
}

function parse<TSchema extends z.ZodType>(schema: TSchema, body: unknown): z.infer<TSchema> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'That card is not well formed.',
      reason: 'invalid',
      fieldErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof GreetingCardRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, ...error.details };
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException(error.message);
      case 'limit':
        throw new ForbiddenException(body);
      case 'invalid':
      case 'refused':
        throw new UnprocessableEntityException(body);
    }
  }
}

@ApiTags('greeting-cards')
@Controller({ version: '1' })
export class GreetingCardsController {
  constructor(private readonly cards: GreetingCardService) {}

  @Get('me/greeting-cards')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Your greeting cards, and whether you may make more (EVT-17).' })
  @ApiOkResponse({ description: 'Drafts, shared and withdrawn cards, newest first.' })
  async mine(
    @CurrentUser() principal: Principal,
    @Req() request: EntitlementRequest,
  ): Promise<GreetingCardList> {
    return this.cards.list({ userId: principal.id, entitlement: buildEntitlementContext(request) });
  }

  @Get('greeting-cards/shared')
  @Public()
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    summary: 'A shared card, for anybody holding its link; nothing is recorded (q1285).',
  })
  @ApiOkResponse({ description: 'The card as its recipient sees it.' })
  async shared(@Query() query: GreetingCardTokenDto): Promise<GreetingCardPublic> {
    return translate(async () => this.cards.viewShared(query.t));
  }

  @Get('greeting-cards/:id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'One of your cards.' })
  @ApiOkResponse({ description: 'The card.' })
  async one(
    @CurrentUser() principal: Principal,
    @Param() params: GreetingCardIdDto,
  ): Promise<GreetingCard> {
    return translate(async () => this.cards.get(principal.id, params.id));
  }

  @Post('greeting-cards')
  @ApiBearerAuth()
  @Requires('greeting_card.create')
  @ApiOperation({ summary: 'Make a greeting card from the Invitation Style pieces and a message.' })
  @ApiCreatedResponse({ description: 'The draft.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: GreetingCardDto,
  ): Promise<GreetingCard> {
    const write = parse(GreetingCardWriteSchema, body);
    return translate(async () => this.cards.create(principal.id, write));
  }

  @Patch('greeting-cards/:id')
  @ApiBearerAuth()
  @Requires('greeting_card.create')
  @ApiOperation({ summary: 'Change a card; a shared one is screened again.' })
  @ApiOkResponse({ description: 'The card.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: GreetingCardIdDto,
    @Body() body: GreetingCardDto,
  ): Promise<GreetingCard> {
    const write = parse(GreetingCardWriteSchema, body);
    return translate(async () => this.cards.update(principal.id, params.id, write));
  }

  @Delete('greeting-cards/:id')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a card; its link stops working.' })
  @ApiNoContentResponse({ description: 'Gone.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: GreetingCardIdDto,
  ): Promise<void> {
    await translate(async () => this.cards.remove(principal.id, params.id));
  }

  @Post('greeting-cards/:id/share')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Requires('greeting_card.create')
  @ApiOperation({ summary: 'Screen the card and mint its view-only link (q1285).' })
  @ApiOkResponse({ description: 'The link, answered once.' })
  async share(
    @CurrentUser() principal: Principal,
    @Param() params: GreetingCardIdDto,
  ): Promise<GreetingCardShare> {
    return translate(async () => this.cards.share(principal.id, params.id));
  }

  @Post('greeting-cards/:id/withdraw')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'End the card’s link.' })
  @ApiOkResponse({ description: 'The card, withdrawn.' })
  async withdraw(
    @CurrentUser() principal: Principal,
    @Param() params: GreetingCardIdDto,
  ): Promise<GreetingCard> {
    return translate(async () => this.cards.withdraw(principal.id, params.id));
  }
}
