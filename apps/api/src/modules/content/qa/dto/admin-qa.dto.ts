/**
 * The Super Admin's Q&A console — feature map §40, *Content ▸ Q&A*.
 *
 * A queue and two decisions. There is no settings **write** here: every rule
 * §20 names is a `qa.*` config row or a flag, and both already have an editor
 * (`/admin/config`, `/admin/flags`) that audits what it changes. A second
 * editor is a second place for the same value to be written from, which is
 * P74's rule — so this explains, and names where to go.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  COMMUNITY_POST_STATUSES,
  MAX_PAGE_SIZE,
  type CommunityPostStatus,
  type QaLimits,
  type QaRagGrounding,
} from '@jeiger/contracts';

export class AdminQaQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Narrow to one listing.' })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

  /**
   * `?status=published&status=removed`.
   *
   * The `@Transform` that wraps a scalar is not optional: a repeated query
   * parameter arrives as a **string** when there is one of it, and an array
   * field without this refuses `?status=removed` as the wrong type — P55's
   * finding, on the first real run of a console exactly like this one.
   */
  @ApiPropertyOptional({ enum: COMMUNITY_POST_STATUSES, isArray: true })
  @IsOptional()
  @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
  @IsArray()
  @IsIn(COMMUNITY_POST_STATUSES, { each: true })
  status?: CommunityPostStatus[];

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** A removal always carries its reason: it is what the author's appeal reads. */
export class ModerateQaDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class AdminQaQuestionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty({ nullable: true, type: String }) authorId!: string | null;
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ enum: COMMUNITY_POST_STATUSES }) status!: CommunityPostStatus;
  @ApiProperty() answerCount!: number;
  @ApiProperty({ nullable: true, type: String }) removalReason!: string | null;
  @ApiProperty() createdAt!: string;
}

export class AdminQaListResponse {
  @ApiProperty({ type: [AdminQaQuestionResponse] }) items!: AdminQaQuestionResponse[];
  @ApiProperty() total!: number;
}

export class AdminQaDecisionResponse {
  @ApiProperty({ description: 'False when it was already removed — a retry changes nothing.' })
  applied!: boolean;
}

/**
 * The rules, resolved, with the console that owns each of them named.
 *
 * `editors` is not decoration: an operator looking at "Q&A is off in this
 * region" needs to know that the switch is under Feature Flags and not on this
 * page, and a console that silently offered no way to change what it displays
 * is where somebody concludes the platform is broken.
 */
export class AdminQaSettingsResponse {
  @ApiProperty({ type: [String], description: 'Categories with a Q&A section; empty means all.' })
  enabledCategories!: string[];

  @ApiProperty({ type: Object }) limits!: QaLimits;
  @ApiProperty({ description: 'The `ai_prompts` key the grounded answer runs.' })
  ragPromptKey!: string;

  @ApiProperty() ragTimeoutMs!: number;
  @ApiProperty({ type: Object }) ragGrounding!: QaRagGrounding;

  @ApiProperty({
    type: [String],
    description: 'The flags that switch Q&A and its AI answer off, edited at /admin/flags.',
  })
  flagKeys!: string[];

  @ApiProperty({ type: Object, description: 'Which console edits what is shown here.' })
  editors!: Record<string, string>;
}
