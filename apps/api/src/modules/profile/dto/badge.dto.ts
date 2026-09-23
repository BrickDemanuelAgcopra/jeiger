/**
 * Request and response shapes for the badge console (`PROF-5`, feature map §2,
 * §16, §40 "Users ▸ Elite/Recognitions").
 *
 * `reason` is required on both a grant and a revocation, and it is
 * `ADMIN_REASON_MIN_LENGTH` — the same floor a suspension, a ban and an
 * impersonation carry. A badge granted with no explanation is an audit row that
 * answers nothing six months later, which is the whole point of `admin_audit`.
 */

import {
  ADMIN_REASON_MAX_LENGTH,
  ADMIN_REASON_MIN_LENGTH,
  BADGE_KEYS,
  BADGE_SOURCES,
  BADGE_STATUSES,
  type BadgeKey,
  type BadgeSource,
  type BadgeStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';

export class BadgeUserIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class BadgeParamsDto extends BadgeUserIdParamDto {
  @ApiProperty({ enum: BADGE_KEYS })
  @IsIn(BADGE_KEYS)
  badgeKey!: BadgeKey;
}

export class BadgeGrantDto {
  @ApiProperty({ enum: BADGE_KEYS })
  @IsIn(BADGE_KEYS)
  badgeKey!: BadgeKey;

  @ApiProperty({ minLength: ADMIN_REASON_MIN_LENGTH, maxLength: ADMIN_REASON_MAX_LENGTH })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}

export class BadgeRevokeDto {
  @ApiProperty({ minLength: ADMIN_REASON_MIN_LENGTH, maxLength: ADMIN_REASON_MAX_LENGTH })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}

export class AdminUserBadgeResponse {
  @ApiProperty({ enum: BADGE_KEYS }) badgeKey!: BadgeKey;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: BADGE_STATUSES }) status!: BadgeStatus;
  @ApiProperty() grantedAt!: string;
  @ApiProperty({ nullable: true }) revokedAt!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) grantedBy!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) revokedBy!: string | null;
  @ApiProperty() reason!: string;
}

/* ------------------------------------------------- the holders list (P85e) */

/**
 * The badge whose holders to list.
 *
 * `@IsIn(BADGE_KEYS)` rather than a free string, so an uncatalogued key is a
 * 400 naming the parameter rather than an empty page that reads as "nobody
 * holds this" — the same mistake an empty moderation table makes.
 */
export class BadgeKeyParamDto {
  @ApiProperty({ enum: BADGE_KEYS })
  @IsIn(BADGE_KEYS)
  badgeKey!: BadgeKey;
}

/**
 * A query parameter arrives as a string; `@IsInt()` would refuse every one.
 *
 * Declared above the class that uses it, not below: a decorator runs when the
 * class is defined, so a `const` underneath it is still in its temporal dead
 * zone and the module throws on import.
 */
const toInt = ({ value }: { value: unknown }): unknown =>
  value === undefined ? value : Number(value);

export class BadgeHoldersQueryDto {
  @ApiPropertyOptional({
    enum: BADGE_STATUSES,
    description: 'Omitted: everybody who has ever held it, revocations included.',
  })
  @IsOptional()
  @IsIn(BADGE_STATUSES)
  status?: BadgeStatus;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class BadgeTallyResponse {
  @ApiProperty({ enum: BADGE_KEYS }) badgeKey!: BadgeKey;
  @ApiProperty() label!: string;
  @ApiProperty({
    enum: BADGE_SOURCES,
    description:
      'Where the badge is expected to come from. `admin` is a hand grant; `earned` is a rule engine; `plan` follows a subscription; `verification` follows a review.',
  })
  awardedBy!: BadgeSource;
  @ApiProperty({ description: 'Accounts holding it now.' }) active!: number;
  @ApiProperty({ description: 'Accounts whose row is a revocation. The row is kept.' })
  revoked!: number;
}

export class BadgeHolderResponse extends AdminUserBadgeResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      '`profiles.display_name`. Null where the account has never written one — the console shows the id instead. No address and no number: those are `identity`’s encrypted pair and there is no way to browse them.',
  })
  displayName!: string | null;
}

export class BadgeHolderPageResponse {
  @ApiProperty({ type: [BadgeHolderResponse] }) items!: BadgeHolderResponse[];
  @ApiProperty() total!: number;
}
