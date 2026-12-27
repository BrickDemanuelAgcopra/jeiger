/**
 * Request and response shapes for `/auth/oauth/*` and `/me/identities`
 * (`AUTH-1`).
 *
 * Same arrangement as the other identity DTOs. Two things here are not
 * decoration:
 *
 * `AppleUserDto` is the profile Apple sends in the **form post of the very
 * first authorization only** — ask again and it is gone. It is client-supplied,
 * so it is validated like any other body and treated as a display hint: the
 * `sub` and `email_verified` claims in the ID token are what decide identity.
 *
 * `LinkedIdentityDto` deliberately has no `subject` field. The provider's `sub`
 * is a stable cross-site identifier and a settings screen has no use for one.
 */

import { OAUTH_APP_SECRET_PATTERN, OAUTH_PROVIDERS, type OauthProvider } from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { DeviceHintDto } from './auth.dto.js';

export class OauthStartDto {
  @ApiPropertyOptional({
    pattern: OAUTH_APP_SECRET_PATTERN.source,
    description:
      'The phone app only: the SHA-256, in hex, of a secret it sends back as `appVerifier`. ' +
      'The website then hands the provider’s answer on to the app.',
  })
  @IsOptional()
  @IsString()
  @Matches(OAUTH_APP_SECRET_PATTERN)
  appChallenge?: string;

  @ApiPropertyOptional({ type: () => DeviceHintDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceHintDto)
  device?: DeviceHintDto;
}

export class AppleNameDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  firstName?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  lastName?: string;
}

export class AppleUserDto {
  @ApiPropertyOptional({ type: () => AppleNameDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AppleNameDto)
  name?: AppleNameDto;

  @ApiPropertyOptional({ format: 'email', maxLength: 320 })
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;
}

export class OauthCallbackDto {
  @ApiProperty({ description: 'The authorization code the provider returned.' })
  @IsString()
  @Length(1, 4_096)
  code!: string;

  @ApiProperty({ description: 'The handle from `/auth/oauth/:provider/start`.' })
  @IsString()
  @Length(1, 512)
  state!: string;

  @ApiPropertyOptional({
    maxLength: 512,
    description:
      'The `iss` the provider put in its redirect (RFC 9207), unchanged. Google always sends ' +
      'one and an exchange without it is refused.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 512)
  iss?: string;

  @ApiPropertyOptional({
    pattern: OAUTH_APP_SECRET_PATTERN.source,
    description: 'The secret behind `appChallenge`. Required when the flow was started with one.',
  })
  @IsOptional()
  @IsString()
  @Matches(OAUTH_APP_SECRET_PATTERN)
  appVerifier?: string;

  @ApiPropertyOptional({
    type: () => AppleUserDto,
    description: 'Apple only, and only on a first authorization.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AppleUserDto)
  user?: AppleUserDto;

  @ApiPropertyOptional({ type: () => DeviceHintDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceHintDto)
  device?: DeviceHintDto;
}

export class OauthStartResponseDto {
  @ApiProperty({ format: 'uri', description: 'Send the browser here.' })
  @IsUrl()
  authorizationUrl!: string;

  @ApiProperty({
    description: 'Echo it back on the callback. The PKCE verifier stays server-side.',
  })
  @IsString()
  state!: string;

  @ApiProperty({ format: 'date-time' }) @IsISO8601() expiresAt!: string;
}

export class LinkedIdentityDto {
  @ApiProperty({ enum: OAUTH_PROVIDERS }) provider!: OauthProvider;
  @ApiProperty({
    format: 'email',
    nullable: true,
    type: String,
    description: 'The address this link asserted, when it is still the account’s.',
  })
  email!: string | null;
  @ApiProperty({ format: 'date-time' }) linkedAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  lastUsedAt!: string | null;
}

export class LinkedIdentityListDto {
  @ApiProperty({ type: () => [LinkedIdentityDto] }) identities!: LinkedIdentityDto[];
}

export class OauthProvidersDto {
  @ApiProperty({
    enum: OAUTH_PROVIDERS,
    isArray: true,
    description: 'The providers this deployment can actually complete a sign-in with.',
  })
  @IsIn(OAUTH_PROVIDERS, { each: true })
  providers!: OauthProvider[];
}
