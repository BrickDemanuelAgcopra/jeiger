/**
 * Request and response shapes for `/auth/mfa/*`, `/auth/passkey/*` and
 * `/me/mfa/*` (`AUTH-4`).
 *
 * Same arrangement as `auth.dto.ts` and `phone.dto.ts`: `class-validator` at
 * the Nest boundary, bounds mirroring `@jeiger/contracts`' `mfa.ts`, and
 * response classes so `@nestjs/swagger` has something to generate from.
 *
 * **The WebAuthn payloads need one concession, and it is deliberate.** The
 * global `ValidationPipe` runs with `forbidNonWhitelisted: true`, which is
 * exactly right for a body this codebase designed — and wrong for a body the
 * *browser* designed: user agents populate a growing set of fields on the
 * credential response (`publicKey`, `publicKeyAlgorithm`, `authenticatorData`,
 * and whatever WebAuthn Level 4 adds), and rejecting a registration because
 * Chrome shipped a new one would be a sign-in outage caused by somebody else's
 * release. So the inner `response` object is declared as a plain object,
 * validated for the fields the verification actually consumes, and left open
 * beyond them. The outer envelope stays strict, and the real check is
 * cryptographic: `@simplewebauthn/server` verifies the signature against the
 * stored public key and the expected challenge, origin and RP id, and an extra
 * JSON field cannot make any of that pass.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import {
  MFA_FACTOR_TYPES,
  TWO_FACTOR_POLICIES,
  type MfaFactorType,
  type TwoFactorPolicy,
} from '@jeiger/contracts';

/** Six to eight digits, the widest an authenticator app is ever configured for. */
const TOTP_CODE = /^\d{6,8}$/u;

/** base64url, as every WebAuthn field arrives. Generously bounded. */
const BASE64URL_MAX = 8_192;

/** The opaque handle to a pending login. `mintOpaqueToken` produces 43 chars. */
const MFA_TOKEN_MIN = 20;
const MFA_TOKEN_MAX = 500;

/*
 * ---------------------------------------------------------------------------
 * TOTP and recovery codes
 * ---------------------------------------------------------------------------
 */

export class TotpEnrolmentDto {
  @ApiProperty({ description: 'The base32 secret, shown once and never again.' })
  secret!: string;

  @ApiProperty({ description: 'otpauth:// URI for the QR code.' })
  otpauthUri!: string;

  @ApiProperty() label!: string;
  @ApiProperty() issuer!: string;
  @ApiProperty() digits!: number;
  @ApiProperty({ description: 'Seconds per step.' }) period!: number;
  @ApiProperty() expiresAt!: string;
}

export class TotpCodeDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(TOTP_CODE, { message: 'Expected a 6- to 8-digit authenticator code' })
  code!: string;
}

export class RecoveryCodesDto {
  @ApiProperty({ type: [String], description: 'Shown once. Only their hashes are stored.' })
  codes!: string[];

  @ApiProperty() generatedAt!: string;
}

/**
 * What confirming a factor answers with.
 *
 * `recoveryCodes` is null when the account already had a set — regenerating
 * silently on every enrolment would invalidate the sheet somebody printed.
 */
export class FactorConfirmedDto {
  @ApiPropertyOptional({ type: [String], nullable: true })
  recoveryCodes!: string[] | null;
}

/**
 * Removing a factor: a code, because a session is not proof enough.
 *
 * A TOTP code or a recovery code — the second is for the person who genuinely
 * lost the phone, and it is the reason this is not "re-enter your password".
 */
export class RemoveFactorDto {
  @ApiProperty({ description: 'A current authenticator code, or a recovery code.' })
  @IsString()
  @Length(4, 64)
  code!: string;
}

/*
 * ---------------------------------------------------------------------------
 * WebAuthn
 * ---------------------------------------------------------------------------
 */

/** The credential's `response` object. Open beyond what is checked — see the header. */
export class WebAuthnAttestationResponseDto {
  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) clientDataJSON!: string;
  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) attestationObject!: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() transports?: string[];
}

export class WebAuthnAssertionResponseDto {
  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) clientDataJSON!: string;
  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) authenticatorData!: string;
  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) signature!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() userHandle?: string;
}

/**
 * `RegistrationResponseJSON`.
 *
 * `response` and `clientExtensionResults` are `@IsObject()` without
 * `@ValidateNested()`, which is what leaves them open: the pipe does not
 * descend into a property it was not told to, so a browser's extra fields pass
 * through to `@simplewebauthn/server` — which is the code that actually decides
 * whether any of it is real.
 */
export class PasskeyRegistrationDto {
  @ApiProperty() @IsUUID() challengeId!: string;

  @ApiPropertyOptional({ description: 'What to call it in the settings list.' })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  label?: string;

  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) id!: string;
  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) rawId!: string;
  @ApiProperty({ type: () => WebAuthnAttestationResponseDto })
  @IsObject()
  response!: Record<string, unknown>;

  @ApiPropertyOptional({ enum: ['platform', 'cross-platform'] })
  @IsOptional()
  @IsIn(['platform', 'cross-platform'])
  authenticatorAttachment?: 'platform' | 'cross-platform';

  @ApiProperty() @IsObject() clientExtensionResults!: Record<string, unknown>;

  @ApiProperty({ enum: ['public-key'] })
  @IsIn(['public-key'])
  type!: 'public-key';
}

/** `AuthenticationResponseJSON`, plus the challenge it answers. */
export class PasskeyAssertionDto {
  @ApiProperty() @IsUUID() challengeId!: string;

  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) id!: string;
  @ApiProperty() @IsString() @Length(1, BASE64URL_MAX) rawId!: string;
  @ApiProperty({ type: () => WebAuthnAssertionResponseDto })
  @IsObject()
  response!: Record<string, unknown>;

  @ApiPropertyOptional({ enum: ['platform', 'cross-platform'] })
  @IsOptional()
  @IsIn(['platform', 'cross-platform'])
  authenticatorAttachment?: 'platform' | 'cross-platform';

  @ApiProperty() @IsObject() clientExtensionResults!: Record<string, unknown>;

  @ApiProperty({ enum: ['public-key'] })
  @IsIn(['public-key'])
  type!: 'public-key';
}

/** The same assertion, answering a *pending login* rather than a session. */
export class MfaPasskeyAssertionDto extends PasskeyAssertionDto {
  @ApiProperty()
  @IsString()
  @Length(MFA_TOKEN_MIN, MFA_TOKEN_MAX)
  mfaToken!: string;
}

export class WebAuthnOptionsDto {
  @ApiProperty() challengeId!: string;
  @ApiProperty() expiresAt!: string;
  @ApiProperty({ type: Object, description: 'Passed to navigator.credentials unmodified.' })
  options!: Record<string, unknown>;
}

export class PasskeySummaryDto {
  @ApiProperty() id!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: ['single_device', 'multi_device'] })
  deviceType!: 'single_device' | 'multi_device';
  @ApiProperty({ description: 'False on a credential that dies with its device.' })
  backedUp!: boolean;
  @ApiProperty({ nullable: true }) attachment!: 'platform' | 'cross-platform' | null;
  @ApiProperty({ type: [String] }) transports!: string[];
  @ApiProperty() createdAt!: string;
  @ApiProperty({ nullable: true }) lastUsedAt!: string | null;
}

/** What registering a passkey answers with. */
export class PasskeyRegisteredDto extends FactorConfirmedDto {
  @ApiProperty() passkeyId!: string;
}

/*
 * ---------------------------------------------------------------------------
 * Status and the login step-up
 * ---------------------------------------------------------------------------
 */

export class MfaStatusDto {
  @ApiProperty() totpEnabled!: boolean;
  @ApiProperty({ type: [PasskeySummaryDto] }) passkeys!: PasskeySummaryDto[];
  @ApiProperty() recoveryCodesRemaining!: number;
  @ApiProperty({ enum: TWO_FACTOR_POLICIES }) policy!: TwoFactorPolicy;
  @ApiProperty() setupRequired!: boolean;
  @ApiProperty() passkeysAvailable!: boolean;
}

export class MfaChallengeDto {
  @ApiProperty({ enum: [true] }) mfaRequired!: true;
  @ApiProperty() mfaToken!: string;
  @ApiProperty() expiresAt!: string;
  @ApiProperty({ enum: MFA_FACTOR_TYPES, isArray: true }) methods!: MfaFactorType[];
  @ApiProperty() attemptsRemaining!: number;
}

/** Answering a challenge with a typed code. */
export class MfaVerifyDto {
  @ApiProperty()
  @IsString()
  @Length(MFA_TOKEN_MIN, MFA_TOKEN_MAX)
  mfaToken!: string;

  @ApiProperty({ enum: ['totp', 'recovery_code'] })
  @IsIn(['totp', 'recovery_code'])
  method!: 'totp' | 'recovery_code';

  @ApiProperty({ description: 'An authenticator code, or a recovery code.' })
  @IsString()
  @Length(4, 64)
  code!: string;
}

/** Asking for passkey options while a login is pending. */
export class MfaPasskeyOptionsDto {
  @ApiProperty()
  @IsString()
  @Length(MFA_TOKEN_MIN, MFA_TOKEN_MAX)
  mfaToken!: string;
}

/*
 * ---------------------------------------------------------------------------
 * Shapes Swagger needs but no handler validates
 * ---------------------------------------------------------------------------
 */

/**
 * The union `POST /auth/login` answers with: a session, or a challenge.
 *
 * Declared as a class with every field optional purely so `@ApiOkResponse` has
 * something to render — OpenAPI 3.0's `oneOf` on a response body is supported
 * by the spec and rendered badly by most generators, and a client branching on
 * `mfaRequired` needs the field documented more than it needs the discriminator
 * formalised. The *contract* is `LoginResultSchema` in `@jeiger/contracts`, and
 * that one is a real union.
 */
export class LoginResultDto {
  @ApiPropertyOptional({ enum: [true], description: 'Present only on a challenge.' })
  mfaRequired?: true;

  @ApiPropertyOptional() mfaToken?: string;
  @ApiPropertyOptional({ enum: MFA_FACTOR_TYPES, isArray: true }) methods?: MfaFactorType[];
  @ApiPropertyOptional() attemptsRemaining?: number;
  @ApiPropertyOptional({ type: Object, description: 'Present only on a completed sign-in.' })
  user?: Record<string, unknown>;
  @ApiPropertyOptional({ type: Object }) tokens?: Record<string, unknown>;
  @ApiPropertyOptional() expiresAt?: string;
}
