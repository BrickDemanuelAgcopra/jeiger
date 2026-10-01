/**
 * `/broadcast-segments` request and response shapes (P100e · `NET-1`).
 *
 * `class-validator` for the shape a route accepts (the global `ValidationPipe`
 * refuses an undeclared field before any code sees it) and **`@IsObject()`
 * plus a zod parse** for the rules — `SegmentRulesSchema` is the copy the
 * builder screens validate against, and restating its discriminated union as
 * decorated classes would be the same rules written twice (the
 * `business.dto.ts` arrangement).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  SEGMENT_NAME_MAX,
  SEGMENT_RULE_KINDS,
  SEGMENT_SUBJECT_TYPES,
  type SegmentSubjectType,
} from '@jeiger/contracts';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

const RULES_DESCRIPTION =
  'One rule of each kind at most, ANDed: `group` (`groupIds`, a network’s only), ' +
  '`joined_within` (`days`), `attended` (`withinDays`), `rsvp_status` (`eventId`, `statuses`) ' +
  'and `topics` (`interests`). Validated by `SegmentRulesSchema`.';

export class SegmentIdParamDto {
  @IsUUID('4')
  id!: string;
}

export class SegmentSubjectQueryDto {
  @ApiProperty({ enum: SEGMENT_SUBJECT_TYPES })
  @IsIn(SEGMENT_SUBJECT_TYPES)
  subjectType!: SegmentSubjectType;

  @ApiProperty()
  @IsUUID('4')
  subjectId!: string;
}

export class SegmentDraftDto extends SegmentSubjectQueryDto {
  @ApiProperty({ type: 'array', items: { type: 'object' }, description: RULES_DESCRIPTION })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SEGMENT_RULE_KINDS.length)
  @IsObject({ each: true })
  rules!: Record<string, unknown>[];
}

export class CreateSegmentDto extends SegmentDraftDto {
  @ApiProperty({ maxLength: SEGMENT_NAME_MAX })
  @IsString()
  @MaxLength(SEGMENT_NAME_MAX)
  name!: string;
}

export class UpdateSegmentDto {
  @ApiPropertyOptional({ maxLength: SEGMENT_NAME_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(SEGMENT_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ type: 'array', items: { type: 'object' }, description: RULES_DESCRIPTION })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SEGMENT_RULE_KINDS.length)
  @IsObject({ each: true })
  rules?: Record<string, unknown>[];
}

export class SegmentResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: SEGMENT_SUBJECT_TYPES }) subjectType!: SegmentSubjectType;
  @ApiProperty() subjectId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: 'array', items: { type: 'object' }, description: RULES_DESCRIPTION })
  rules!: Record<string, unknown>[];
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class SegmentListResponse {
  @ApiProperty({ type: [SegmentResponse] }) items!: SegmentResponse[];
}

export class SegmentCountResponse {
  @ApiProperty({ description: 'Members the rules match now.' }) count!: number;
  @ApiProperty({ description: 'Members the rules were asked about.' }) population!: number;
}
