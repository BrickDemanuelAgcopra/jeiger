/**
 * `/api/v1/auth/mfa/*` and `/api/v1/auth/passkey/*` — completing a sign-in
 * (`AUTH-4`).
 *
 * **Every route here is `@Public()`**, for the same reason `AuthController`'s
 * are: they are the routes that *establish* a session, and requiring one would
 * be circular. What stands in for a session is the `mfaToken` — a single-use,
 * five-minute handle to a login whose password step already passed — or, for
 * the passwordless routes, the WebAuthn assertion itself.
 *
 * **Every route carries `@AuthThrottle()`**, applied at the class so a route
 * added later cannot be the one that forgets. It matters more here than on
 * `/auth/login`: a caller who has stolen a password reaches this endpoint with
 * six digits between them and an account, and `MFA_MAX_ATTEMPTS` bounds the
 * guesses per *challenge* while the throttle bounds the challenges.
 *
 * **`/auth/passkey/*` is sign-in with no password at all.** It names no
 * account — the browser picks the credential and the assertion says whose it is
 * — and that is the point: an endpoint that took an address here would answer
 * differently for an address that has a passkey, which is the account-existence
 * oracle `/auth/login` spends two Argon2 hashes avoiding.
 *
 * **No route carries `@Requires()`**, which follows from the first paragraph
 * rather than adding to it: PDD §6's pipeline resolves a capability for an
 * account, and these routes run before there is one. P35's sweep records the
 * waiver as `no-principal`.
 */

import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

import { Public } from '../../../common/decorators/public.decorator.js';
import { AuthThrottle } from '../../../security/throttle-buckets.js';
import { AuthenticationService } from '../authentication.service.js';
import { rethrowAsHttp } from '../auth-error.mapper.js';
import { AuthSessionDto } from '../dto/auth.dto.js';
import {
  MfaPasskeyAssertionDto,
  MfaPasskeyOptionsDto,
  MfaVerifyDto,
  PasskeyAssertionDto,
  WebAuthnOptionsDto,
} from '../dto/mfa.dto.js';
import { MfaRejectedError } from '../identity.types.js';
import { buildRequestContext, type ContextualRequest } from '../request-context.js';
import { MfaService } from './mfa.service.js';
import { PasskeyService, PasskeyVerificationError } from './passkey.service.js';
import { UserStore } from '../user-store.service.js';

@ApiTags('auth/mfa')
@Public()
@AuthThrottle()
@ApiTooManyRequestsResponse({ description: 'The /auth/* rate limit was exceeded.' })
@Controller({ path: 'auth', version: '1' })
export class MfaController {
  constructor(
    private readonly mfa: MfaService,
    private readonly passkeys: PasskeyService,
    private readonly authentication: AuthenticationService,
    private readonly users: UserStore,
  ) {}

  @Post('mfa/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Finish a sign-in with an authenticator or recovery code (AUTH-4).',
    description:
      'Answers the challenge `POST /auth/login` returned. Every wrong answer spends one of five ' +
      'attempts; the fifth ends the pending login and the password must be entered again.',
  })
  @ApiOkResponse({ type: AuthSessionDto })
  @ApiUnauthorizedResponse({ description: 'The code did not match, or the challenge is gone.' })
  async verify(@Body() body: MfaVerifyDto): Promise<AuthSessionDto> {
    try {
      const pending = await this.mfa.verifyCode(body.mfaToken, body.method, body.code);
      // `completeMfa` re-reads the account, re-runs every state check and
      // records the `AUTH-8` line, so this handler holds no session logic of
      // its own — the second factor is a *step*, not a second way in.
      return await this.authentication.completeMfa(pending);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('mfa/passkey/options')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Options for answering a pending login with a passkey (AUTH-4).',
    description:
      'Reached with the `mfaToken` rather than a session, because there is no session yet — ' +
      'which is the whole point of a pending login.',
  })
  @ApiOkResponse({ type: WebAuthnOptionsDto })
  @ApiUnauthorizedResponse({ description: 'That sign-in has expired.' })
  async passkeyOptionsForChallenge(
    @Body() body: MfaPasskeyOptionsDto,
  ): Promise<WebAuthnOptionsDto> {
    try {
      const issued = await this.mfa.passkeyOptionsForChallenge(body.mfaToken);
      return {
        challengeId: issued.challengeId,
        expiresAt: issued.expiresAt.toISOString(),
        options: issued.options as unknown as Record<string, unknown>,
      };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('mfa/passkey/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Finish a sign-in with a passkey as the second factor (AUTH-4).' })
  @ApiOkResponse({ type: AuthSessionDto })
  @ApiUnauthorizedResponse({ description: 'The assertion did not verify.' })
  async verifyPasskey(@Body() body: MfaPasskeyAssertionDto): Promise<AuthSessionDto> {
    try {
      const pending = await this.mfa.verifyPasskey(
        body.mfaToken,
        body.challengeId,
        toAssertion(body),
      );
      return await this.authentication.completeMfa(pending);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('passkey/options')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Options for signing in with a passkey and no password (AUTH-4).',
    description:
      'Names no account: the browser picks a discoverable credential and the assertion says ' +
      'whose it is. An endpoint that took an address here would answer differently for an ' +
      'address that has a passkey.',
  })
  @ApiOkResponse({ type: WebAuthnOptionsDto })
  async passkeyLoginOptions(@Req() request: ContextualRequest): Promise<WebAuthnOptionsDto> {
    const context = buildRequestContext(request);
    const issued = await this.passkeys.authenticationOptions(null, context.country ?? null);
    return {
      challengeId: issued.challengeId,
      expiresAt: issued.expiresAt.toISOString(),
      options: issued.options as unknown as Record<string, unknown>,
    };
  }

  @Post('passkey/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign in with a passkey alone (AUTH-4).',
    description:
      'A passkey is phishing-resistant and bound to the origin, so it stands on its own — no ' +
      'second factor is demanded on top of one. A cloned credential (a signature counter that ' +
      'failed to advance) is refused.',
  })
  @ApiOkResponse({ type: AuthSessionDto })
  @ApiUnauthorizedResponse({ description: 'The assertion did not verify.' })
  @ApiForbiddenResponse({ description: 'The account is suspended, banned, or deleted.' })
  @ApiBadRequestResponse({ description: 'The body is not a WebAuthn assertion.' })
  @ApiConflictResponse({ description: 'Passkeys are switched off for this brand.' })
  async passkeyLogin(
    @Req() request: ContextualRequest,
    @Body() body: PasskeyAssertionDto,
  ): Promise<AuthSessionDto> {
    const context = buildRequestContext(request);

    try {
      const verified = await this.passkeys.verifyAssertion(
        body.challengeId,
        toAssertion(body),
        null,
        context.country ?? null,
      );

      const user = await this.users.findById(verified.userId);
      if (user === null) throw new MfaRejectedError('invalid', 'That passkey is no longer usable.');
      if (!(await this.mfa.passkeysEnabled(user.country))) {
        throw new MfaRejectedError('unavailable', 'Passkeys are not available on this account.');
      }

      // The account-state check, the security alert on a new device and the
      // `AUTH-8` line all live in `openSessionFor`, so a passwordless sign-in
      // is the same sign-in as every other one.
      return await this.authentication.openSessionFor(user, context);
    } catch (error) {
      if (error instanceof PasskeyVerificationError) {
        // Every failure mode answers the same 401. Telling "no such credential"
        // apart from "bad signature" apart from "cloned" would let a caller
        // enumerate registered credential ids, which are stable cross-site
        // identifiers.
        rethrowAsHttp(new MfaRejectedError('invalid', 'That passkey could not be verified.'));
      }
      rethrowAsHttp(error);
    }
  }
}

/**
 * A validated DTO as `@simplewebauthn/server` wants it.
 *
 * The cast is where the two type systems meet: `class-validator` has checked
 * the fields the verification consumes and left the browser's extras alone (see
 * `mfa.dto.ts`), and the library re-reads all of them out of the signed
 * `clientDataJSON` and `authenticatorData` anyway. Nothing here is trusted; it
 * is the signature check that decides.
 */
function toAssertion(body: PasskeyAssertionDto): AuthenticationResponseJSON {
  return {
    id: body.id,
    rawId: body.rawId,
    response: body.response as unknown as AuthenticationResponseJSON['response'],
    ...(body.authenticatorAttachment === undefined
      ? {}
      : { authenticatorAttachment: body.authenticatorAttachment }),
    clientExtensionResults:
      body.clientExtensionResults as unknown as AuthenticationResponseJSON['clientExtensionResults'],
    type: body.type,
  };
}
