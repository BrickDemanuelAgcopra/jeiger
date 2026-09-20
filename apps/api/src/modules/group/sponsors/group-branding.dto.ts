/**
 * `PATCH /groups/:groupId/branding` (P82 · `PAGE-1`, feature map §25 row 4).
 *
 * Two fields, because P42 already built the other four of §25's six: the name,
 * the description, the cover (the "header") and the social links. An absent
 * field is left alone; `null` clears it.
 */

import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUrl, IsUUID, MaxLength } from 'class-validator';

export class GroupBrandingDto {
  @ApiPropertyOptional({ nullable: true, description: 'A `media` item this group owns.' })
  @IsOptional()
  @IsUUID()
  logoMediaId?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 2048 })
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(2_048)
  websiteUrl?: string | null;
}
