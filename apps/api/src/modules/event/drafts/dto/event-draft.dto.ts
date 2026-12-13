/**
 * `POST /events/drafts` — the two fields `HOME-4` sends, and what comes back.
 *
 * `class-validator` DTOs at the Nest boundary, mirroring
 * `EventDraftWriteSchema` in `@jeiger/contracts` — the arrangement every module
 * here uses. The global `ValidationPipe` runs `whitelist` and
 * `forbidNonWhitelisted`, so a body carrying `venueBusinessId` is a 400 rather
 * than a caller choosing their own venue eligibility.
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { Type } from 'class-transformer';
import { EVENT_DRAFT_TYPES, MAX_PAGE_SIZE, type EventDraftType } from '@jeiger/contracts';

export class CreateEventDraftDto {
  @ApiProperty({
    required: false,
    format: 'uuid',
    description:
      'The masonry card the draft is seeded from. Optional when `matchId` is given (P69); ' +
      'one of the two is required.',
  })
  @ValidateIf(
    (body: CreateEventDraftDto) => body.matchId === undefined || body.fromProductId !== undefined,
  )
  @IsUUID('4')
  fromProductId?: string;

  @ApiProperty({
    enum: EVENT_DRAFT_TYPES,
    description:
      '`HOME-3`’s Create Event dropdown. Resolves `event.create.meetup` or `event.create.date`.',
  })
  @IsIn([...EVENT_DRAFT_TYPES])
  type!: EventDraftType;

  @ApiProperty({
    required: false,
    format: 'uuid',
    description:
      'P43. A venue chosen instead of the product’s business (“Create Event here”). Must be a ' +
      'bookable venue; refused with 400 otherwise.',
  })
  @IsOptional()
  @IsUUID('4')
  venueBusinessId?: string;

  @ApiProperty({
    required: false,
    format: 'uuid',
    description:
      'P69 · Suggest a Date (`DATE-6`). An active match of yours; `type` must be `date`. The other ' +
      'person is seeded as the Date Event’s participant.',
  })
  @IsOptional()
  @IsUUID('4')
  matchId?: string;

  @ApiProperty({
    required: false,
    format: 'uuid',
    description:
      'TASK-294. The option of `fromProductId` the event is made from ("Navy / M"); one that ' +
      'cannot be bought is 422 `variant_unavailable`. The estimate prices it.',
  })
  @IsOptional()
  @IsUUID('4')
  variantId?: string;
}

export class EventDraftParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  draftId!: string;
}

export class ListEventDraftsQueryDto {
  @ApiProperty({ required: false, minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

/** P69. `EventDraftSchema.match`. */
export class EventDraftMatchResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid', description: 'The other person, seeded as the participant.' })
  userId!: string;

  @ApiProperty({ type: String, nullable: true })
  displayName!: string | null;
}

/** The response body. Fields mirror `EventDraftSchema`. */
export class EventDraftResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: EVENT_DRAFT_TYPES })
  type!: EventDraftType;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Null on a Suggest a Date draft that names a match and no product (P69).',
  })
  fromProductId!: string | null;

  @ApiProperty({
    type: [String],
    description:
      'Seeds `event_themes` when the form is submitted. One entry for a product draft, none for a ' +
      'match-only draft.',
  })
  themeProductIds!: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The product’s business, when that listing is a bookable venue. Null otherwise.',
  })
  venueBusinessId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  categoryId!: string | null;

  @ApiProperty({ description: 'ISO 4217. The currency any cost share is expressed in.' })
  currency!: string;

  @ApiProperty({
    type: EventDraftMatchResponse,
    nullable: true,
    description: 'P69. The match a Suggest a Date draft is for, and the person it seeds.',
  })
  match!: EventDraftMatchResponse | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}
