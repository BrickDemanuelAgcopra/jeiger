/**
 * `GET /admin/audit` — the query and the rows (`CFG-2`, feature map §38, §40).
 *
 * The filters are exactly the two indexes `admin_audit` ships with —
 * `(entity_type, entity_id, at)` and `(actor_id, at)` — because the questions
 * an auditor actually asks are "what happened to this thing" and "what has this
 * administrator been doing", and both are index scans. A free-text search over
 * `before_json` would be a sequential scan over the one table nobody may ever
 * truncate.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';

import { MAX_AUDIT_PAGE } from '../audit.service.js';

export class AuditQueryDto {
  @ApiPropertyOptional({ description: 'Narrow to one kind of entity — `config`, `feature_flag`.' })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  entityType?: string;

  /**
   * Only meaningful with `entityType`.
   *
   * `(entity_type, entity_id, at)` is a prefix index, so an id on its own does
   * not use it — the query would be a sequential scan wearing a filter. Refused
   * here rather than served slowly, because the slow version works until the
   * table is large and then does not.
   */
  @ApiPropertyOptional({ description: 'The entity. Requires `entityType`.' })
  @IsOptional()
  @ValidateIf((dto: AuditQueryDto) => dto.entityId !== undefined)
  @IsString({ message: 'entityId requires entityType' })
  @Length(1, 200)
  entityId?: string;

  @ApiPropertyOptional({ description: 'Everything one administrator did.', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ description: 'One verb — `config.set`, `flag.update`.' })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  action?: string;

  @ApiPropertyOptional({ description: "The previous page's `nextCursor`. Opaque." })
  @IsOptional()
  @IsString()
  @Length(1, 512)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_AUDIT_PAGE, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_AUDIT_PAGE)
  limit?: number;
}

export class AuditEntryResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'Null for a change a job made rather than a person.',
  })
  actorId!: string | null;

  @ApiProperty({ description: 'Dotted verb: `config.set`, `flag.update`.' }) action!: string;
  @ApiProperty() entityType!: string;

  @ApiProperty({ description: 'Text, not a uuid: a config key is an entity id here.' })
  entityId!: string;

  @ApiProperty({
    nullable: true,
    description: 'State before the change; null on a create. Shape varies by `entityType`.',
  })
  before!: unknown;

  @ApiProperty({ nullable: true, description: 'State after the change; null on a delete.' })
  after!: unknown;

  @ApiProperty() at!: string;
}

export class AuditPageResponse {
  @ApiProperty({ type: [AuditEntryResponse] }) items!: AuditEntryResponse[];

  @ApiProperty({ nullable: true, description: 'Pass back as `cursor`. Null at the end.' })
  nextCursor!: string | null;
}
