/**
 * `/admin/users` and `/admin/users/:id/impersonation` request and response
 * shapes (`AUTH-7`).
 *
 * The reason field is the one worth reading twice. `@Length(ADMIN_REASON_MIN_LENGTH,
 * …)` is what makes the P13 acceptance criterion — "impersonation without
 * reason → 400" — a property of the route rather than of a service somebody
 * might refactor around: the request never reaches a handler, and the same
 * floor applies to the four enforcement verbs because there is no argument for
 * requiring a reason to *look* at an account and not to ban one.
 */

import {
  ADMIN_REASON_MAX_LENGTH,
  ADMIN_REASON_MIN_LENGTH,
  USER_STATUS_ACTIONS,
  type UserStatusAction,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';

export class AdminUserIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

/**
 * `GET /admin/users?id=…` or `?identifier=…`.
 *
 * Exactly one of the two, checked in the controller because "one or the other
 * but not both" is a cross-field rule no decorator states. Both are optional
 * here so the message can say which combination was wrong.
 */
export class AdminUserSearchDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  id?: string;

  @ApiPropertyOptional({
    description: 'An email address, or an E.164 number beginning `+`. Resolved by blind index.',
    example: '+14155550123',
  })
  @IsOptional()
  @IsString()
  @Length(3, 320)
  identifier?: string;
}

export class UserStatusChangeDto {
  @ApiProperty({ enum: USER_STATUS_ACTIONS })
  @IsIn(USER_STATUS_ACTIONS)
  action!: UserStatusAction;

  @ApiProperty({
    minLength: ADMIN_REASON_MIN_LENGTH,
    maxLength: ADMIN_REASON_MAX_LENGTH,
    description: 'Recorded in admin_audit and shown to nobody but an auditor.',
    example: 'ticket 4471: repeated harassment reports',
  })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}

export class ImpersonationStartDto {
  @ApiProperty({
    minLength: ADMIN_REASON_MIN_LENGTH,
    maxLength: ADMIN_REASON_MAX_LENGTH,
    description:
      'Why this operator needs to be inside this account. Required — a request without one is ' +
      'rejected with 400 before it reaches a handler.',
    example: 'ticket 4471: cannot see their own RSVP list',
  })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}

/** One `user_roles` row, as the summary carries it. */
export class AdminUserRoleResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() role!: string;
  @ApiProperty() scope!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) scopeId!: string | null;
  @ApiProperty({ nullable: true }) jobTitle!: string | null;
  @ApiProperty({ type: [String] }) locationIds!: string[];
  @ApiProperty({ type: [String] }) modules!: string[];
  @ApiProperty({ format: 'uuid', nullable: true }) grantedBy!: string | null;
  @ApiProperty({ format: 'date-time' }) grantedAt!: string;
}

/** What the support console shows. No address and no number — see the service. */
export class AdminUserSummaryResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() userType!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) displayName!: string | null;
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ nullable: true }) locale!: string | null;
  @ApiProperty() emailVerified!: boolean;
  @ApiProperty() phoneVerified!: boolean;
  @ApiProperty({ description: 'Whether the account holds an address at all.' })
  hasEmail!: boolean;
  @ApiProperty({ description: 'Whether the account holds a number at all.' })
  hasPhone!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true }) deletedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) restoreUntil!: string | null;
  @ApiProperty() activeSessions!: number;
  @ApiProperty({ type: [AdminUserRoleResponse] }) roles!: AdminUserRoleResponse[];
}

/** The banner feature map §1 requires a client to render. */
export class ImpersonationBannerResponse {
  @ApiProperty({ enum: [true] }) impersonating!: true;
  @ApiProperty({ format: 'uuid' }) actorId!: string;
  @ApiProperty({ format: 'uuid' }) subjectId!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

/** The tokens an impersonation answers with. There is deliberately no refresh token. */
export class ImpersonationTokensResponse {
  @ApiProperty({ enum: ['Bearer'] }) tokenType!: 'Bearer';
  @ApiProperty() accessToken!: string;
  @ApiProperty({ format: 'date-time' }) accessTokenExpiresAt!: string;
  @ApiProperty({ format: 'uuid' }) sessionId!: string;
}

export class ImpersonationSessionResponse {
  @ApiProperty({ format: 'uuid' }) sessionId!: string;
  @ApiProperty({ type: ImpersonationBannerResponse }) banner!: ImpersonationBannerResponse;
  @ApiProperty({ type: ImpersonationTokensResponse }) tokens!: ImpersonationTokensResponse;
}
