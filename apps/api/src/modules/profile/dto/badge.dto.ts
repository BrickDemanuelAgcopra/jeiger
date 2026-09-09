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
  BADGE_STATUSES,
  type BadgeKey,
  type BadgeStatus,
} from '@jeiger/contracts';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, Length } from 'class-validator';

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
