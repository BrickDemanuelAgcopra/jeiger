/**
 * `GET /businesses/:businessId/activity` — the query and the rows.
 *
 * A *narrower* query than `/admin/audit`'s, deliberately. The console's filters
 * are the two indexes `admin_audit` ships with, and one of them is
 * `(entity_type, entity_id, at)` — but here the entity set is not the caller's
 * to choose: `BusinessActivityService` assembles it from the listing, and
 * accepting an `entityType`/`entityId` from the browser would be an invitation
 * to ask for somebody else's. So what is left is paging.
 *
 * The row shape is `/admin/audit`'s, reused rather than re-declared: it is the
 * same table and the same `AuditEntry` contract, and two shapes for one row is
 * how they drift.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

import { AuditEntryResponse } from '../../config/dto/audit.dto.js';
import { MAX_AUDIT_PAGE } from '../../config/audit.service.js';

export class BusinessActivityQueryDto {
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

export class BusinessActivityPageResponse {
  @ApiProperty({ type: [AuditEntryResponse] }) items!: AuditEntryResponse[];

  @ApiProperty({ nullable: true, description: 'Pass back as `cursor`. Null at the end.' })
  nextCursor!: string | null;
}
