/**
 * `/api/v1/me/mfa/*` — managing your own second factors (`AUTH-4`).
 *
 * A controller of its own rather than more routes on `MfaController`, for the
 * reason `SessionsController` is separate from `AuthController`: `@Public()` is
 * a class decorator there, and a route that needs a session must not be one
 * edit away from inheriting it.
 *
 * **Authorization is the caller's own id, always.** Every service call is
 * scoped by `principal.id`, so "remove passkey X" on somebody else's credential
 * answers the same 409 as a passkey that does not exist — the route cannot be
 * used to discover another account's credential ids.
 *
 * **A secret is returned exactly twice in this file, and never a third time.**
 * The TOTP secret comes back from `POST /me/mfa/totp` and the recovery codes
 * from the call that creates a set. There is no route that reads either back:
 * the secret is encrypted and the codes are hashed, so there is nothing to
 * read. That is a property worth keeping — a "show me my codes again" endpoint
 * is a standing credential behind a session cookie.
 *
 * **No `@Requires()`.** Holding a second factor is not a plan capability and
 * `FEATURE_KEYS` has no entry for one; P14 owns the `can()` decorator.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';

import { AuthThrottle, DefaultThrottle } from '../../../security/throttle-buckets.js';
import { rethrowAsHttp } from '../auth-error.mapper.js';
import { CurrentUser } from '../current-user.decorator.js';
import {
  FactorConfirmedDto,
  MfaStatusDto,
  PasskeyRegisteredDto,
  PasskeyRegistrationDto,
  RecoveryCodesDto,
  RemoveFactorDto,
  TotpCodeDto,
  TotpEnrolmentDto,
  WebAuthnOptionsDto,
} from '../dto/mfa.dto.js';
import { InvalidCredentialsError, type Principal } from '../identity.types.js';
import { buildRequestContext, type ContextualRequest } from '../request-context.js';
import { ActivityTrailService } from '../activity/activity-trail.service.js';
import { UserStore } from '../user-store.service.js';
import { MfaService } from './mfa.service.js';

/** `:id` is validated as a uuid so a malformed one is a 400, not a query. */
export class PasskeyIdParamDto {
  @IsUUID()
  id!: string;
}

@ApiTags('me/mfa')
@ApiBearerAuth()
@AuthThrottle()
@ApiUnauthorizedResponse({ description: 'No or invalid access token.' })
@ApiTooManyRequestsResponse({ description: 'The /auth/* rate limit was exceeded.' })
@Controller({ path: 'me/mfa', version: '1' })
export class MeMfaController {
  constructor(
    private readonly mfa: MfaService,
    private readonly users: UserStore,
    private readonly activity: ActivityTrailService,
  ) {}

  @Get()
  /*
   * Back on the ordinary bucket. This controller is `@AuthThrottle()` because
   * its *writes* are credential operations — enrolling a TOTP secret,
   * registering a passkey, spending a recovery code — and 20 a minute is right
   * for those. This one is a read of what the account already has, and a client
   * that checks it before rendering a gated surface makes it on every page view:
   * the Super Admin console (P31) does exactly that, and at the auth limit a few
   * navigations answered 429, which the console correctly failed closed on.
   */
  @DefaultThrottle()
  @ApiOperation({
    summary: 'What this account has enrolled, and what it is required to have (AUTH-4).',
  })
  @ApiOkResponse({ type: MfaStatusDto })
  async status(@CurrentUser() principal: Principal): Promise<MfaStatusDto> {
    return this.mfa.status(await this.require(principal));
  }

  @Post('totp')
  @ApiOperation({
    summary: 'Start enrolling an authenticator app (AUTH-4).',
    description:
      'Returns the secret **once**. It is not readable again: enrolment is two steps, and until ' +
      'a code produced from this secret is confirmed the account is not protected by it.',
  })
  @ApiCreatedResponse({ type: TotpEnrolmentDto })
  @ApiConflictResponse({ description: 'This account already has an authenticator app.' })
  async beginTotp(@CurrentUser() principal: Principal): Promise<TotpEnrolmentDto> {
    try {
      const enrolment = await this.mfa.beginTotp(await this.require(principal));
      return { ...enrolment, expiresAt: enrolment.expiresAt.toISOString() };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('totp/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm the authenticator app, turning 2FA on (AUTH-4).',
    description:
      'Returns a set of recovery codes when this is the account’s first factor — and `null` ' +
      'when it already had a set, because regenerating silently would invalidate a sheet ' +
      'somebody printed.',
  })
  @ApiOkResponse({ type: FactorConfirmedDto })
  @ApiUnauthorizedResponse({ description: 'That code did not match.' })
  async confirmTotp(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
    @Body() body: TotpCodeDto,
  ): Promise<FactorConfirmedDto> {
    try {
      const user = await this.require(principal);
      const result = await this.mfa.confirmTotp(user, body.code);
      await this.activity.record({
        userId: user.id,
        action: 'mfa_enabled',
        context: buildRequestContext(request),
        sessionId: principal.sessionId,
        detail: 'totp',
      });
      return result;
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('totp/remove')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove the authenticator app (AUTH-4).',
    description:
      'Needs a current code or a recovery code, not just a session: turning a factor off is the ' +
      'first thing somebody with a stolen device would do. Refused when the account’s policy ' +
      'requires a factor and this is the only one.',
  })
  @ApiOkResponse({ description: 'Removed.' })
  @ApiConflictResponse({ description: 'Not enrolled, or this is the last required factor.' })
  async removeTotp(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
    @Body() body: RemoveFactorDto,
  ): Promise<{ removed: true }> {
    try {
      const user = await this.require(principal);
      await this.mfa.removeTotp(user, body.code);
      await this.activity.record({
        userId: user.id,
        action: 'mfa_disabled',
        context: buildRequestContext(request),
        sessionId: principal.sessionId,
        detail: 'totp',
      });
      return { removed: true };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('recovery-codes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Replace the recovery codes (AUTH-4).',
    description:
      'The old set stops working immediately — a half-replaced set would leave old codes live, ' +
      'which is what somebody regenerating is trying to stop.',
  })
  @ApiOkResponse({ type: RecoveryCodesDto })
  @ApiConflictResponse({ description: 'The account has no second factor to recover past.' })
  async regenerateRecoveryCodes(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
  ): Promise<RecoveryCodesDto> {
    try {
      const user = await this.require(principal);
      const codes = await this.mfa.regenerateRecoveryCodes(user);
      await this.activity.record({
        userId: user.id,
        action: 'recovery_codes_regenerated',
        context: buildRequestContext(request),
        sessionId: principal.sessionId,
      });
      return { codes, generatedAt: new Date().toISOString() };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('passkeys/options')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Options for registering a passkey (AUTH-4).',
    description:
      'Excludes the credentials this account already holds, so one authenticator cannot be ' +
      'enrolled twice and show up as two devices.',
  })
  @ApiOkResponse({ type: WebAuthnOptionsDto })
  async passkeyOptions(@CurrentUser() principal: Principal): Promise<WebAuthnOptionsDto> {
    try {
      const issued = await this.mfa.passkeyRegistrationOptions(await this.require(principal));
      return {
        challengeId: issued.challengeId,
        expiresAt: issued.expiresAt.toISOString(),
        options: issued.options as unknown as Record<string, unknown>,
      };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('passkeys')
  @ApiOperation({
    summary: 'Register a passkey (AUTH-4).',
    description:
      'Records whether the credential is synced beyond the device that made it — a ' +
      '`single_device` passkey dies with its hardware, and the settings screen and the ' +
      '"last factor" rule both read that.',
  })
  @ApiCreatedResponse({ type: PasskeyRegisteredDto })
  @ApiConflictResponse({ description: 'Passkeys are switched off for this brand.' })
  async registerPasskey(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
    @Body() body: PasskeyRegistrationDto,
  ): Promise<PasskeyRegisteredDto> {
    try {
      const user = await this.require(principal);
      const result = await this.mfa.registerPasskey(
        user,
        body.challengeId,
        toRegistration(body),
        body.label,
      );
      await this.activity.record({
        userId: user.id,
        action: 'passkey_added',
        context: buildRequestContext(request),
        sessionId: principal.sessionId,
      });
      return result;
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Delete('passkeys/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove a passkey (AUTH-4).',
    description:
      'Refused when it is the account’s only way in — no password, no linked social account, ' +
      'no other passkey — because the platform will not help somebody make their own account ' +
      'unrecoverable.',
  })
  @ApiOkResponse({ description: 'Removed.' })
  @ApiConflictResponse({ description: 'No such passkey, or it is the last credential.' })
  async removePasskey(
    @Req() request: ContextualRequest,
    @CurrentUser() principal: Principal,
    @Param() params: PasskeyIdParamDto,
  ): Promise<{ removed: true }> {
    try {
      const user = await this.require(principal);
      await this.mfa.removePasskey(user, params.id);
      await this.activity.record({
        userId: user.id,
        action: 'passkey_removed',
        context: buildRequestContext(request),
        sessionId: principal.sessionId,
      });
      return { removed: true };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  /**
   * The account row behind the principal.
   *
   * The guard has already read it once this request, but it hands on a
   * `Principal` rather than an entity — deliberately, so no other module can
   * reach `users` through `request.user`. Re-reading it here is one indexed
   * lookup and keeps that boundary intact.
   */
  private async require(principal: Principal) {
    const user = await this.users.findById(principal.id);
    if (user === null) throw new InvalidCredentialsError();
    return user;
  }
}

/** A validated DTO as `@simplewebauthn/server` wants it. See `mfa.controller.ts`. */
function toRegistration(body: PasskeyRegistrationDto): RegistrationResponseJSON {
  return {
    id: body.id,
    rawId: body.rawId,
    response: body.response as unknown as RegistrationResponseJSON['response'],
    ...(body.authenticatorAttachment === undefined
      ? {}
      : { authenticatorAttachment: body.authenticatorAttachment }),
    clientExtensionResults:
      body.clientExtensionResults as unknown as RegistrationResponseJSON['clientExtensionResults'],
    type: body.type,
  };
}
