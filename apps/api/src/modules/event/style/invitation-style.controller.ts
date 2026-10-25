/**
 * The Invitation Style routes (TASK-172 · `EVT-15`; PDD §8.13).
 *
 * | route | who | gate |
 * |---|---|---|
 * | `GET /invitation-style-templates?occasion=&mood=` | signed in | a read; empty while `invitation_style` is off |
 * | `GET /events/:eventId/invitation-style` | whoever may see the event (`@Public()`, as `GET /events/:eventId`) | a read |
 * | `PUT /events/:eventId/invitation-style` | an editor | `@Requires('event.create.meetup')` — styling is part of making a Meetup; a custom poster or hue also asks `event.invitation_style.custom` in the service |
 */

import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiProperty,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  INVITATION_EFFECTS,
  INVITATION_FONTS,
  INVITATION_MOODS,
  INVITATION_OCCASIONS,
  INVITATION_PALETTES,
  InvitationStyleWriteSchema,
  type EventInvitationStyle,
  type InvitationMood,
  type InvitationOccasion,
  type InvitationStyleView,
  type InvitationTemplateList,
} from '@jeiger/contracts';
import { BadRequestException } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';

import { Public } from '../../../common/decorators/public.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { InvitationStyleService } from './invitation-style.service.js';

export class TemplateQueryDto {
  @ApiPropertyOptional({ enum: INVITATION_OCCASIONS })
  @IsOptional()
  @IsIn(INVITATION_OCCASIONS)
  occasion?: InvitationOccasion;

  @ApiPropertyOptional({ enum: INVITATION_MOODS })
  @IsOptional()
  @IsIn(INVITATION_MOODS)
  mood?: InvitationMood;
}

/**
 * Each field as class-validator sees it; the cross-field rule ("a preset or a
 * hue, never both, never neither") is `InvitationStyleWriteSchema`'s, applied
 * after, so it is written once.
 */
export class InvitationStyleDto {
  @ApiProperty({ format: 'uuid', nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsUUID('4')
  templateId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, description: 'A `poster` upload to this event.' })
  @ValidateIf((_, value) => value !== null)
  @IsUUID('4')
  posterMediaId!: string | null;

  @ApiProperty({ enum: INVITATION_PALETTES, nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsIn(INVITATION_PALETTES)
  palette!: string | null;

  @ApiProperty({ minimum: 0, maximum: 359, nullable: true })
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
}

type StyleRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'invitation-style-templates', version: '1' })
export class InvitationStyleTemplatesController {
  constructor(private readonly styles: InvitationStyleService) {}

  @Get()
  @ApiOperation({ summary: 'The Invitation Style library, by occasion and mood (EVT-15).' })
  @ApiOkResponse({ description: '`{ items }`, the active templates.' })
  async list(@Query() query: TemplateQueryDto): Promise<InvitationTemplateList> {
    return this.styles.templates({ occasion: query.occasion, mood: query.mood });
  }
}

@ApiTags('events')
@Controller({ path: 'events/:eventId/invitation-style', version: '1' })
export class EventInvitationStyleController {
  constructor(private readonly styles: InvitationStyleService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'How this event looks — its Invitation Style, resolved (EVT-15).',
    description:
      'For whoever may see the event. The colours are resolved and the text colour computed ' +
      '(black or white, WCAG AA). `open: false` while `invitation_style` is off or for any kind but a Meetup.',
  })
  @ApiOkResponse({ description: '`{ open, custom, style }`.' })
  @ApiNotFoundResponse({ description: 'No such event, or not one this viewer may see.' })
  async read(
    @Req() request: StyleRequest,
    @Param() params: EventParamDto,
  ): Promise<EventInvitationStyle> {
    return translateEventError(async () =>
      this.styles.view(
        request.user?.id ?? null,
        params.eventId,
        request.user === undefined ? undefined : buildEntitlementContext(request),
      ),
    );
  }

  @Put()
  @ApiBearerAuth()
  @Requires('event.create.meetup')
  @ApiOperation({
    summary: 'Save the Invitation Style (EVT-15).',
    description:
      'An editor of a Meetup. A template, a preset colour, a font and an effect are free; a ' +
      'custom poster (a `poster` upload to this event) or a custom hue needs ' +
      '`event.invitation_style.custom`.',
  })
  @ApiOkResponse({ description: 'The style, resolved.' })
  @ApiForbiddenResponse({ description: 'A custom poster or hue not in your plan.' })
  @ApiNotFoundResponse({ description: 'No such event, not yours, or not a Meetup with styles on.' })
  async save(
    @CurrentUser() principal: Principal,
    @Req() request: StyleRequest,
    @Param() params: EventParamDto,
    @Body() body: InvitationStyleDto,
  ): Promise<InvitationStyleView> {
    const parsed = InvitationStyleWriteSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'That style is not well formed.',
        reason: 'invalid',
        fieldErrors: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    return translateEventError(async () =>
      this.styles.save(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
        parsed.data,
      ),
    );
  }
}
