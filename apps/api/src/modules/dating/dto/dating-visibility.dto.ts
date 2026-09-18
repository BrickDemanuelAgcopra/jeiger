/**
 * Snooze and Incognito request and response shapes (P71 · `DATE-7`).
 *
 * The DTO holds ceilings; the rules — which durations are offered
 * (`snooze.durations`), which statuses exist (`snooze_statuses`) — are
 * checked in `DatingVisibilityService` against config and the catalogue.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class SnoozeDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'One of `snooze.durations` (hours); `null` is indefinite. Required.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(24 * 366)
  durationHours!: number | null;

  @ApiPropertyOptional({ description: 'A `snooze_statuses` catalogue key shown to your matches.' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(/^[a-z0-9][a-z0-9_]*$/u)
  statusKey?: string;
}

export class DatingSnoozeViewResponse {
  @ApiProperty() since!: string;
  @ApiProperty({ nullable: true, type: String, description: '`null`: indefinite.' })
  until!: string | null;
  @ApiProperty({ nullable: true, type: String }) statusKey!: string | null;
}

export class DatingVisibilityResponse {
  @ApiProperty({ type: DatingSnoozeViewResponse, nullable: true })
  snooze!: DatingSnoozeViewResponse | null;
  @ApiProperty() incognito!: boolean;
  @ApiProperty({
    type: [Number],
    description: '`snooze.durations` in hours, for the picker; `null` is indefinite.',
  })
  durations!: (number | null)[];
}
