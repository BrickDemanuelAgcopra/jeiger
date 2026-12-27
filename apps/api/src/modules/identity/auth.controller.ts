/**
 * `/api/v1/auth/*` — registration, login, refresh, logout, verification, reset
 * (`AUTH-1` email path, `AUTH-3`).
 *
 * **Every route here is `@Public()`.** They are the routes that *establish* a
 * session, so requiring one would be circular. The global `JwtAuthGuard` is
 * deny-by-default, so being public is something each of these says out loud —
 * which is the right way round: forgetting `@Public()` produces a 401 someone
 * notices in five minutes, while forgetting an opt-in `@Auth()` produces an
 * open endpoint nobody notices at all.
 *
 * **Every route carries `@AuthThrottle()`.** CLAUDE.md requires stricter limits
 * on `/auth/*`; the bucket has existed since P04 (`security/throttle-buckets.ts`)
 * waiting for this controller. It is applied at the class so a route added later
 * cannot be the one that forgets.
 *
 * **No `@Requires()`.** The PDD §6 `can()` decorator is P14's, and there is no
 * feature key to decorate with: signing in is not a plan capability, and
 * `FEATURE_KEYS` has no entry for one. The gating that does exist —
 * "may this country and platform register at all" — is three config rows read
 * inside `RegistrationService`, which is where feature map §1 puts it.
 *
 * **Two routes deliberately answer the same thing for every input.**
 * `/auth/password/forgot` and `/auth/verify-email/resend` return 202 whether or
 * not the address has an account. See `auth-error.mapper.ts` for why
 * registration does not.
 */

import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import type { LoginResult } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { AuthThrottle } from '../../security/throttle-buckets.js';
import { AuthenticationService } from './authentication.service.js';
import { rethrowAsHttp } from './auth-error.mapper.js';
import { RequestFingerprint } from './crypto/request-fingerprint.js';
import {
  AcknowledgementDto,
  AuthenticatedUserDto,
  AuthSessionDto,
  EmailOnlyDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
  ResetPasswordDto,
  SessionRevocationDto,
  VerifyEmailCodeDto,
  VerifyEmailDto,
} from './dto/auth.dto.js';
import {
  AccountRecoveryDto,
  AccountRestoredDto,
  EmailChangeConfirmDto,
  EmailChangeConfirmedDto,
  RestoreAccountDto,
} from './dto/account.dto.js';
import { LoginResultDto } from './dto/mfa.dto.js';
import { DataRequestService } from './account/data-request.service.js';
import { DeletionService } from './account/deletion.service.js';
import { EmailChangeService } from './account/email-change.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { IdentityNotifications } from './identity-notifications.service.js';
import { PasswordService } from './password.service.js';
import { RegistrationService } from './registration.service.js';
import { buildRequestContext, type ContextualRequest } from './request-context.js';
import { UserStore } from './user-store.service.js';

/** Every acknowledgement body is this object. Frozen so it cannot be mutated. */
const ACCEPTED: AcknowledgementDto = Object.freeze({ accepted: true as const });

@ApiTags('auth')
@Public()
@AuthThrottle()
@ApiTooManyRequestsResponse({ description: 'The /auth/* rate limit was exceeded.' })
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly registration: RegistrationService,
    private readonly authentication: AuthenticationService,
    private readonly verification: EmailVerificationService,
    private readonly passwords: PasswordService,
    private readonly users: UserStore,
    private readonly fingerprint: RequestFingerprint,
    private readonly deletion: DeletionService,
    private readonly emailChange: EmailChangeService,
    private readonly requests: DataRequestService,
    private readonly notifications: IdentityNotifications,
  ) {}

  @Post('register')
  @ApiOperation({
    summary: 'Register with an email address and a password (AUTH-1).',
    description:
      'Creates the account, opens a session and emails a verification code. Availability is ' +
      'governed by `auth.registration_enabled`, `auth.registration_countries` and ' +
      '`auth.registration_platforms`; a refusal names which rule applied and never its contents.',
  })
  @ApiCreatedResponse({ type: AuthSessionDto })
  @ApiBadRequestResponse({ description: 'The body is invalid, or the password is too short.' })
  @ApiConflictResponse({ description: 'That email address is already registered.' })
  @ApiForbiddenResponse({ description: 'Registration is closed to this country or platform.' })
  async register(
    @Req() request: ContextualRequest,
    @Body() body: RegisterDto,
  ): Promise<AuthSessionDto> {
    const context = buildRequestContext(request, {
      deviceId: body.device?.deviceId,
      platform: body.device?.platform,
      country: body.country,
      locale: body.locale,
    });

    try {
      return await this.registration.register(
        {
          email: body.email,
          password: body.password,
          displayName: body.displayName,
          country: body.country,
          locale: body.locale,
        },
        context,
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign in (AUTH-3, AUTH-4).',
    description:
      'A wrong password and an unknown address answer identically, and take comparable time. ' +
      'A sign-in from a device the account has not been seen on sends an `account.security_alert`. ' +
      'Answers **either** a session **or** a second-factor challenge, and never both: an ' +
      'account with a factor enrolled gets `{ mfaRequired: true, mfaToken, methods }` and no ' +
      'tokens at all, which is what stops 2FA being a screen a client can skip. Finish at ' +
      '`POST /auth/mfa/verify` or `POST /auth/mfa/passkey/verify`.',
  })
  @ApiOkResponse({ type: LoginResultDto })
  @ApiUnauthorizedResponse({ description: 'Email address or password is incorrect.' })
  @ApiForbiddenResponse({ description: 'The account is suspended, banned, or unverified.' })
  async login(@Req() request: ContextualRequest, @Body() body: LoginDto): Promise<LoginResult> {
    const context = buildRequestContext(request, {
      deviceId: body.device?.deviceId,
      platform: body.device?.platform,
    });

    try {
      return await this.authentication.login(body.email, body.password, context);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rotate a refresh token (PDD §15).',
    description:
      'The presented token is spent and a new one issued. Presenting a token that was already ' +
      'spent revokes the entire session family — both the legitimate client and whoever else ' +
      'holds a copy are signed out, because there is no way to tell them apart.',
  })
  @ApiOkResponse({ type: AuthSessionDto })
  @ApiUnauthorizedResponse({ description: 'The refresh token is not valid.' })
  async refresh(
    @Req() request: ContextualRequest,
    @Body() body: RefreshDto,
  ): Promise<AuthSessionDto> {
    try {
      return await this.authentication.refresh(body.refreshToken, buildRequestContext(request));
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign out of this session.',
    description:
      'Idempotent: an unknown or already-revoked token answers 200 with `revoked: 0`, because ' +
      '"log me out" must always end at "you are logged out".',
  })
  @ApiOkResponse({ type: SessionRevocationDto })
  async logout(
    @Req() request: ContextualRequest,
    @Body() body: RefreshDto,
  ): Promise<SessionRevocationDto> {
    return {
      revoked: await this.authentication.logout(body.refreshToken, buildRequestContext(request)),
    };
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Consume an email-verification link (AUTH-3).',
    description:
      'For links mailed before codes replaced them (TASK-306); no new link is issued. ' +
      'Single-use. Answers 410 for an unknown, expired or already-used token — the three are ' +
      'not told apart, because doing so is a probe for valid tokens. No session is issued: a ' +
      'verification link that signed you in would be a magic-link login, which is a capability ' +
      'nothing in AUTH-1 or AUTH-3 asks for and one a forwarded email would hand to its reader.',
  })
  @ApiOkResponse({ type: AuthenticatedUserDto, description: 'The account, now verified.' })
  @ApiGoneResponse({ description: 'That link is no longer valid.' })
  async verifyEmail(@Body() body: VerifyEmailDto): Promise<AuthenticatedUserDto> {
    try {
      return this.users.toAuthenticatedUser(await this.verification.verify(body.token));
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('verify-email/code')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm an email address with the emailed code, signed out (AUTH-3).',
    description:
      'For the code `/auth/verify-email/resend` sends. Every refusal is the same 400: a wrong ' +
      'code, an expired one and an address with no account are not told apart, because doing so ' +
      'is an account-existence oracle. No session is issued; the owner signs in.',
  })
  @ApiOkResponse({ type: AcknowledgementDto })
  @ApiBadRequestResponse({ description: 'That code is not correct or has expired.' })
  async verifyEmailCode(@Body() body: VerifyEmailCodeDto): Promise<AcknowledgementDto> {
    try {
      await this.verification.confirmSignedOut(body.email, body.code);
      return ACCEPTED;
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('verify-email/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Send a verification code to an address, signed out.',
    description:
      'Always answers 202, whether or not the address has an account and whether or not it is ' +
      'already verified. Anything else makes this an account-existence oracle.',
  })
  @ApiAcceptedResponse({ type: AcknowledgementDto })
  async resendVerification(
    @Req() request: ContextualRequest,
    @Body() body: EmailOnlyDto,
  ): Promise<AcknowledgementDto> {
    await this.verification.resend(body.email, request.ip);
    return ACCEPTED;
  }

  @Post('password/forgot')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Request a password-reset link (AUTH-3).',
    description: 'Always answers 202 — see `/auth/verify-email/resend` for why.',
  })
  @ApiAcceptedResponse({ type: AcknowledgementDto })
  async forgotPassword(
    @Req() request: ContextualRequest,
    @Body() body: EmailOnlyDto,
  ): Promise<AcknowledgementDto> {
    await this.passwords.requestReset(body.email, this.fingerprint.hashIp(request.ip));
    return ACCEPTED;
  }

  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set a new password from a reset link (AUTH-3).',
    description:
      'Single-use. Every session is revoked, including the caller’s own — a reset is what ' +
      'someone does when they believe another party is in their account. `revoked` is how many ' +
      'sessions were ended.',
  })
  @ApiOkResponse({ type: SessionRevocationDto })
  @ApiBadRequestResponse({ description: 'The new password does not satisfy the policy.' })
  @ApiGoneResponse({ description: 'That link is no longer valid.' })
  async resetPassword(@Body() body: ResetPasswordDto): Promise<SessionRevocationDto> {
    try {
      return { revoked: await this.passwords.reset(body.token, body.password) };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('account/restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Undo a scheduled deletion (AUTH-6).',
    description:
      'Public, and it has to be: a deleted account cannot authenticate, which is what the ' +
      'status is for — so the single-use token from the deletion email is the credential. It ' +
      'lasts exactly as long as the restore window. No session is issued; the account is ' +
      'active again and its owner signs in normally.',
  })
  @ApiOkResponse({ type: AccountRestoredDto })
  @ApiGoneResponse({ description: 'That link is no longer valid, or the window has closed.' })
  @ApiConflictResponse({ description: 'The account is not scheduled for deletion.' })
  async restoreAccount(
    @Req() request: ContextualRequest,
    @Body() body: RestoreAccountDto,
  ): Promise<AccountRestoredDto> {
    try {
      await this.deletion.restore(body.token, buildRequestContext(request));
      return { restored: true };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('email/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm a new email address (AUTH-3).',
    description:
      'Public, and it has to be: the link is clicked from a mail client, and by then the ' +
      'session that asked may be on another device. The address comes from the token row and ' +
      'never from this request — a confirm call that named its own address would let a link ' +
      'issued for one address move the account to another. Succeeding ends every session on ' +
      'the account, this one included, because the credential that can reset the password has ' +
      'moved.',
  })
  @ApiOkResponse({ type: EmailChangeConfirmedDto })
  @ApiGoneResponse({ description: 'That link is no longer valid.' })
  @ApiConflictResponse({ description: 'The address was registered by somebody else meanwhile.' })
  async confirmEmailChange(
    @Req() request: ContextualRequest,
    @Body() body: EmailChangeConfirmDto,
  ): Promise<EmailChangeConfirmedDto> {
    try {
      return await this.emailChange.confirm(body.token, buildRequestContext(request));
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('recovery/request')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Ask support for help getting back in (feature map §1).',
    description:
      'Answers 202 for every input, and never says whether the identifier matched an account — ' +
      'the same rule `/auth/password/forgot` follows, and the stronger version of it: this ' +
      'endpoint takes a phone number, and "does this number have an account" is a disclosure ' +
      'in its own right on a platform with a dating product. The identifier is stored ' +
      'encrypted with a blind index so an operator can find the request without the queue ' +
      'listing addresses.',
  })
  @ApiAcceptedResponse({ type: AcknowledgementDto })
  @ApiBadRequestResponse({ description: 'Neither an email address nor a phone number was given.' })
  async requestRecovery(
    @Req() request: ContextualRequest,
    @Body() body: AccountRecoveryDto,
  ): Promise<AcknowledgementDto> {
    // Checked here rather than by a decorator: `class-validator` has no
    // cross-field rule that produces a message a person can act on, and "give
    // us the address or the number you used" is the whole of the requirement.
    if (body.email === undefined && body.phone === undefined) {
      throw new BadRequestException(
        'Give the email address or the phone number the account was registered with.',
      );
    }

    const created = await this.requests.recordRecoveryRequest(
      {
        ...(body.email === undefined ? {} : { email: body.email }),
        ...(body.phone === undefined ? {} : { phone: body.phone }),
      },
      body.note,
      buildRequestContext(request),
    );

    // Only when an address was given: there is no SMS template for this, and an
    // acknowledgement is a courtesy rather than part of the guarantee.
    if (body.email !== undefined) {
      await this.notifications.sendRecoveryAcknowledgement(body.email, created.id);
    }

    return ACCEPTED;
  }
}
