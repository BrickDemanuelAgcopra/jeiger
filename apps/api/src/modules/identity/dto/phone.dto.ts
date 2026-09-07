/**
 * Request and response shapes for `/auth/phone/*` and `/auth/register/phone`
 * (`AUTH-1` phone path, `AUTH-2`).
 *
 * Same arrangement as `auth.dto.ts`: `class-validator` decorators at the Nest
 * boundary, bounds mirroring `@jeiger/contracts`' identity schemas, and response
 * classes that exist so `@nestjs/swagger` has something to generate from.
 *
 * `@Matches(E164)` rather than a bespoke phone validator: the number is
 * normalised server-side by `normalisePhone` before it is indexed, so what this
 * has to reject is a value that is not a phone number at all, and the E.164
 * shape is exactly that test. See `PhoneNumberSchema` for why it does not try to
 * know which prefixes a country has allocated.
 */

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH_FLOOR, type OtpChannel } from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';

import { DeviceHintDto } from './auth.dto.js';

/** ITU-T E.164: a `+`, a non-zero country code, then up to fourteen more digits. */
const E164 = /^\+[1-9]\d{1,14}$/u;

/** Digits only, bounded by the widest `auth.otp_length` may be. */
const OTP_CODE = /^\d{4,10}$/u;

/** The CAPTCHA solution, where `security.captcha_required_on` demands one. */
const CAPTCHA_MAX_LENGTH = 4_096;

/** `POST /auth/phone/start` — the public, registration half. */
export class PhoneOtpStartDto {
  @ApiProperty({ example: '+14155550123', description: 'E.164.' })
  @IsString()
  @Matches(E164, { message: 'Expected an E.164 phone number, for example +14155550123' })
  phone!: string;

  @ApiPropertyOptional({ maxLength: CAPTCHA_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @Length(1, CAPTCHA_MAX_LENGTH)
  captchaToken?: string;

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

/**
 * `POST /auth/phone/verify/start` — the authenticated half.
 *
 * No country, locale or device: the account already has all three, and
 * accepting them here would let a caller change the country their config rules
 * resolve at by attaching a phone number.
 */
export class PhoneVerificationStartDto {
  @ApiProperty({ example: '+14155550123', description: 'E.164.' })
  @IsString()
  @Matches(E164, { message: 'Expected an E.164 phone number, for example +14155550123' })
  phone!: string;

  @ApiPropertyOptional({ maxLength: CAPTCHA_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @Length(1, CAPTCHA_MAX_LENGTH)
  captchaToken?: string;
}

export class PhoneOtpResendDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  challengeId!: string;

  @ApiPropertyOptional({
    enum: ['sms', 'voice'],
    default: 'sms',
    description: '`voice` is the AUTH-2 fallback and is only ever a deliberate press.',
  })
  @IsOptional()
  @IsIn(['sms', 'voice'])
  channel?: OtpChannel;

  @ApiPropertyOptional({ maxLength: CAPTCHA_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @Length(1, CAPTCHA_MAX_LENGTH)
  captchaToken?: string;
}

export class RegisterByPhoneDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  challengeId!: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(OTP_CODE, { message: 'Expected a numeric code' })
  code!: string;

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

export class VerifyPhoneDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  challengeId!: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(OTP_CODE, { message: 'Expected a numeric code' })
  code!: string;
}

/** What every OTP endpoint answers with. It never carries the code. */
export class OtpChallengeDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() challengeId!: string;
  @ApiProperty({ format: 'date-time' }) @IsISO8601() expiresAt!: string;
  @ApiProperty({ minimum: 0, description: 'Wrong submissions left before the code dies.' })
  @IsInt()
  @Min(0)
  attemptsRemaining!: number;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) resendsRemaining!: number;
  @ApiProperty({ minimum: 0, description: 'Seconds before another send is accepted.' })
  @IsInt()
  @Min(0)
  resendAvailableInSeconds!: number;
  @ApiProperty({ enum: ['sms', 'voice'] }) channel!: OtpChannel;
  @ApiProperty({ description: 'True when a spoken code can be offered as the fallback.' })
  @IsBoolean()
  voiceAvailable!: boolean;
}
