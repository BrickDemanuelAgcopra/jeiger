/**
 * Request DTOs for lead routing (P101b · `ADS-3`). `@IsObject()` plus a zod
 * parse for the rules and the fallback — `LeadRoutingInputSchema` is the copy
 * the editor validates against, and restating its discriminated unions as
 * decorated classes would be the same rules written twice (the segments
 * arrangement).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const RULES_DESCRIPTION =
  'In order; the first whose every condition matches and whose people can take the lead ' +
  'decides. A rule is `{ name, when: [conditions], action }`; conditions are ' +
  '`location` (`businessIds`), `location_group` (`groupIds`), `category` (`categoryIds`) and ' +
  '`distance` (`maxKm`); actions are `member` (`userId`), `round_robin` (`userIds`) and ' +
  '`location_team`. Validated by `LeadRoutingInputSchema`.';

export class LeadRoutingDto {
  @ApiProperty({ type: 'array', items: { type: 'object' }, description: RULES_DESCRIPTION })
  @IsArray()
  @ArrayMaxSize(200)
  @IsObject({ each: true })
  rules!: Record<string, unknown>[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'What decides when no rule does — an action. Required.',
  })
  @IsObject()
  fallback!: Record<string, unknown>;
}

export class LeadRoutesQueryDto {
  @ApiPropertyOptional({ description: 'From the previous page’s `nextCursor`.' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
