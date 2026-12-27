/**
 * Request and response shapes for `/auth/*`.
 *
 * `class-validator` DTOs at the Nest boundary (CLAUDE.md, Validation), with the
 * global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })` from
 * P04 behind them — so an unknown property is a 400 rather than a silently
 * ignored field, which on an auth endpoint is the difference between refusing
 * `{"userType":"business"}` and quietly dropping it.
 *
 * The bounds mirror `@jeiger/contracts`' identity schemas, which is what
 * `apps/web` and `apps/mobile` validate against before sending. They are
 * repeated here as decorators rather than delegated to zod because these are
 * flat scalar fields where a decorator says the same thing more legibly —
 * unlike the notification module's conditional JSON objects, which genuinely
 * needed the zod bridge. `identity-routes.e2e.test.ts` asserts the two agree.
 *
 * The response classes are not decoration either: they are what `@nestjs/swagger`
 * generates the OpenAPI document from, and what the contract test checks.
 */

import {
  FLAG_PLATFORMS,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH_FLOOR,
  USER_STATUSES,
  USER_TYPES,
  type ClientPlatform,
  type UserStatus,
  type UserType,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/*
 * ---------------------------------------------------------------------------
 * Requests
 * ---------------------------------------------------------------------------
 */

/**
 * What a client says about itself.
 *
 * Never trusted for authorisation — it labels a session and decides whether a
 * login is worth a security alert. See `user-devices` and
 * `crypto/request-fingerprint.ts`.
 */
export class DeviceHintDto {
  @ApiPropertyOptional({ maxLength: 200, description: 'A stable per-installation id.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  deviceId?: string;

  @ApiPropertyOptional({ enum: FLAG_PLATFORMS })
  @IsOptional()
  @IsIn(FLAG_PLATFORMS)
  platform?: ClientPlatform;
}

/** The email half of `AUTH-1`. Phone registration is P11's. */
export class RegisterDto {
  @ApiProperty({ format: 'email', maxLength: 320 })
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @ApiProperty({ minLength: PASSWORD_MIN_LENGTH_FLOOR, maxLength: PASSWORD_MAX_LENGTH })
  @IsString()
  @Length(PASSWORD_MIN_LENGTH_FLOOR, PASSWORD_MAX_LENGTH)
  password!: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  displayName?: string;

  @ApiPropertyOptional({ description: 'ISO-3166-1 alpha-2, upper case.' })
  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;

  @ApiPropertyOptional({ description: 'BCP-47.' })
  @IsOptional()
  @IsString()
  @Length(2, 35)
  locale?: string;

  @ApiPropertyOptional({ type: () => DeviceHintDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceHintDto)
  device?: DeviceHintDto;
}

export class LoginDto {
  @ApiProperty({ format: 'email', maxLength: 320 })
  @IsEmail()
  @MaxLength(320)
  email!: string;

  /**
   * Bounded but not floored at the policy minimum.
   *
   * A login must accept whatever the account's password actually is, including
   * one set before the minimum was raised. Rejecting a short password here
   * would also answer *before* the Argon2 comparison, which is exactly the
   * timing signal `PasswordHasher.verifyAgainstDummy` exists to remove.
   */
  @ApiProperty({ maxLength: PASSWORD_MAX_LENGTH })
  @IsString()
  @Length(1, PASSWORD_MAX_LENGTH)
  password!: string;

  @ApiPropertyOptional({ type: () => DeviceHintDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceHintDto)
  device?: DeviceHintDto;
}

export class RefreshDto {
  @ApiProperty({ description: 'The opaque refresh token, as issued.' })
  @IsString()
  @Length(20, 500)
  refreshToken!: string;
}

export class VerifyEmailDto {
  @ApiProperty({ description: 'The token from the verification link.' })
  @IsString()
  @Length(20, 500)
  token!: string;
}

export class ConfirmEmailCodeDto {
  @ApiProperty({ description: 'The code from the email.', example: '123456' })
  @Matches(/^\d{4,10}$/u)
  code!: string;
}

export class VerifyEmailCodeDto extends ConfirmEmailCodeDto {
  @ApiProperty({ format: 'email', maxLength: 320 })
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

/** Mirrors `EmailVerificationStatusSchema`. */
export class EmailVerificationStatusDto {
  @ApiProperty({ format: 'email', nullable: true, type: String })
  email!: string | null;

  @ApiProperty() verified!: boolean;
  @ApiProperty({ description: 'How many digits the emailed code has.' }) codeLength!: number;
  @ApiProperty({ description: 'The wait between two codes.' }) resendCooldownSeconds!: number;
}

export class EmailOnlyDto {
  @ApiProperty({ format: 'email', maxLength: 320 })
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ description: 'The token from the reset link.' })
  @IsString()
  @Length(20, 500)
  token!: string;

  @ApiProperty({ minLength: PASSWORD_MIN_LENGTH_FLOOR, maxLength: PASSWORD_MAX_LENGTH })
  @IsString()
  @Length(PASSWORD_MIN_LENGTH_FLOOR, PASSWORD_MAX_LENGTH)
  password!: string;
}

/*
 * ---------------------------------------------------------------------------
 * Responses
 * ---------------------------------------------------------------------------
 */

export class AuthenticatedUserDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
  /**
   * Null on an account registered by phone, and vice versa for `phone`.
   * `AUTH-1` is "register via email **or** phone"; `users_identifier_check`
   * guarantees at least one of the pair is set, which is not something a
   * property-level annotation can express.
   */
  @ApiProperty({ format: 'email', nullable: true, type: String }) email!: string | null;
  @ApiProperty({ example: '+14155550123', nullable: true, type: String })
  phone!: string | null;
  @ApiProperty({ nullable: true, type: String }) displayName!: string | null;
  @ApiProperty({ enum: USER_TYPES }) userType!: UserType;
  @ApiProperty({ enum: USER_STATUSES }) status!: UserStatus;
  @ApiProperty() @IsBoolean() emailVerified!: boolean;
  @ApiProperty() @IsBoolean() phoneVerified!: boolean;
  @ApiProperty({ nullable: true, type: String }) country!: string | null;
  @ApiProperty({ format: 'date-time' }) @IsISO8601() createdAt!: string;
}

export class AuthTokensDto {
  @ApiProperty({ enum: ['Bearer'] }) tokenType!: 'Bearer';
  @ApiProperty() @IsString() accessToken!: string;
  @ApiProperty({ format: 'date-time' }) @IsISO8601() accessTokenExpiresAt!: string;
  @ApiProperty() @IsString() refreshToken!: string;
  @ApiProperty({ format: 'date-time' }) @IsISO8601() refreshTokenExpiresAt!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() sessionId!: string;
}

export class AuthSessionDto {
  @ApiProperty({ type: () => AuthenticatedUserDto }) user!: AuthenticatedUserDto;
  @ApiProperty({ type: () => AuthTokensDto }) tokens!: AuthTokensDto;
}

export class SessionDeviceDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
  @ApiProperty({ enum: FLAG_PLATFORMS, nullable: true }) platform!: ClientPlatform | null;
  @ApiProperty({ nullable: true, type: String }) userAgent!: string | null;
  @ApiProperty({ format: 'date-time' }) firstSeenAt!: string;
  @ApiProperty({ format: 'date-time' }) lastSeenAt!: string;
}

export class SessionSummaryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
  @ApiProperty({ description: 'True for the session this request authenticated with.' })
  current!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) lastUsedAt!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ type: () => SessionDeviceDto, nullable: true })
  device!: SessionDeviceDto | null;
}

export class SessionListDto {
  @ApiProperty({ type: () => [SessionSummaryDto] }) sessions!: SessionSummaryDto[];
}

export class SessionRevocationDto {
  @ApiProperty({ minimum: 0, description: 'How many sessions this call ended.' })
  @IsInt()
  @Min(0)
  revoked!: number;
}

/** The body of the two endpoints that must not reveal whether an account exists. */
export class AcknowledgementDto {
  @ApiProperty({ enum: [true], description: 'Always true; the request was accepted.' })
  accepted!: true;
}
