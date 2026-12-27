/**
 * `/api/v1/auth/oauth/*` and `/api/v1/me/identities` — social login (`AUTH-1`).
 *
 * **Two start routes and two callback routes, split by whether a session is
 * required**, for the reason `phone.controller.ts` splits its own: a single
 * route that is `@Public()` and then looks for a session by hand is the
 * arrangement that eventually ships without the check. Signing in establishes a
 * session, so those are `@Public()`; connecting a provider to an account you
 * are already in is not.
 *
 * The *flow record* is what actually decides which outcome is possible —
 * `linkToUserId` is written at `start` and read at `callback`, so a linking
 * flow cannot mint a session and a sign-in flow cannot silently attach itself
 * to an account. The route split is what makes that visible; the record is what
 * enforces it.
 *
 * **`@AuthThrottle()`.** These are `/auth/*` routes and they cost a round trip
 * to a provider; the bucket is the same one login and registration use.
 *
 * **No `@Requires()`**, for the reason `auth.controller.ts` gives: signing in
 * is not a plan capability and `FEATURE_KEYS` has no entry for one.
 *
 * `GET /auth/oauth/providers` is public and returns only the providers this
 * deployment can actually complete a sign-in with, so a client renders no
 * button that cannot work.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { OAUTH_PROVIDERS, type OauthProvider } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { AuthThrottle } from '../../../security/throttle-buckets.js';
import { rethrowAsHttp } from '../auth-error.mapper.js';
import { CurrentUser } from '../current-user.decorator.js';
import { AuthSessionDto } from '../dto/auth.dto.js';
import {
  LinkedIdentityListDto,
  OauthCallbackDto,
  OauthProvidersDto,
  OauthStartDto,
  OauthStartResponseDto,
} from '../dto/oauth.dto.js';
import { buildRequestContext, type ContextualRequest } from '../request-context.js';
import { OauthService } from './oauth.service.js';

/** Swagger's description of the one path parameter every route here takes. */
const PROVIDER_PARAM = {
  name: 'provider',
  enum: OAUTH_PROVIDERS,
  description: 'google, apple or facebook.',
} as const;

/**
 * Narrow the path segment to a catalogued provider.
 *
 * The global `ValidationPipe` validates *bodies* against their DTOs and leaves
 * path parameters alone, so without this an arbitrary segment would reach the
 * service and be looked up in a config object that does not have it. A 400 at
 * the boundary is the same answer every other malformed input gets.
 */
const parseProvider = (): ParseEnumPipe =>
  new ParseEnumPipe(OAUTH_PROVIDERS, {
    exceptionFactory: () => new BadRequestException('Unknown sign-in provider.'),
  });

@ApiTags('auth')
@AuthThrottle()
@ApiTooManyRequestsResponse({ description: 'The /auth/* rate limit was exceeded.' })
@Controller({ version: '1' })
export class OauthController {
  constructor(private readonly oauth: OauthService) {}

  @Get('auth/oauth/providers')
  @Public()
  @ApiOperation({
    summary: 'Which social providers this deployment can sign a user in with (AUTH-1).',
    description:
      'A provider appears only when `oauth.providers` has it enabled with a client id **and** ' +
      'its credentials are deployed. A half-configured provider is absent rather than broken.',
  })
  @ApiOkResponse({ type: OauthProvidersDto })
  async providers(): Promise<OauthProvidersDto> {
    return { providers: await this.oauth.available() };
  }

  @Post('auth/oauth/:provider/start')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiParam(PROVIDER_PARAM)
  @ApiOperation({
    summary: 'Begin a social sign-in (AUTH-1).',
    description:
      'Answers with the provider’s authorization URL and an opaque `state`. The PKCE verifier ' +
      'and the nonce stay server-side in Redis for ten minutes, and the `state` is single-use — ' +
      'the callback deletes the record, so a replayed authorization response finds nothing.',
  })
  @ApiOkResponse({ type: OauthStartResponseDto })
  @ApiForbiddenResponse({ description: 'That sign-in method is not available.' })
  async start(
    @Param('provider', parseProvider()) provider: OauthProvider,
    @Body() body: OauthStartDto,
  ): Promise<OauthStartResponseDto> {
    try {
      return await this.oauth.start(provider, undefined, body.appChallenge);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('auth/oauth/:provider/callback')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiParam(PROVIDER_PARAM)
  @ApiOperation({
    summary: 'Complete a social sign-in (AUTH-1).',
    description:
      'Signs the user in, linking or creating an account per the rules in `oauth.service.ts`. ' +
      'A provider address that is unverified and already belongs to an account is **refused** ' +
      '(`link_requires_password`) rather than linked, because auto-linking on an unproven ' +
      'assertion is an account-takeover primitive. A provider that returns no address at all is ' +
      'refused (`email_required`).',
  })
  @ApiOkResponse({ type: AuthSessionDto })
  @ApiForbiddenResponse({
    description: 'The sign-in was refused; `reason` names which rule applied.',
  })
  @ApiConflictResponse({
    description: 'That provider account is connected to a different JEIGER account.',
  })
  async callback(
    @Req() request: ContextualRequest,
    @Param('provider', parseProvider()) provider: OauthProvider,
    @Body() body: OauthCallbackDto,
  ): Promise<AuthSessionDto> {
    const context = buildRequestContext(request, {
      deviceId: body.device?.deviceId,
      platform: body.device?.platform,
    });

    try {
      return await this.oauth.completeSignIn(
        {
          provider,
          code: body.code,
          state: body.state,
          ...(body.iss === undefined ? {} : { issuer: body.iss }),
          ...(body.appVerifier === undefined ? {} : { appVerifier: body.appVerifier }),
          ...(body.user === undefined
            ? {}
            : {
                appleUser: {
                  ...(body.user.name?.firstName === undefined
                    ? {}
                    : { firstName: body.user.name.firstName }),
                  ...(body.user.name?.lastName === undefined
                    ? {}
                    : { lastName: body.user.name.lastName }),
                  ...(body.user.email === undefined ? {} : { email: body.user.email }),
                },
              }),
        },
        context,
      );
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('me/identities/:provider/start')
  // On each route rather than the class: three of the seven here are
  // `@Public()` — signing *in* with a provider cannot require a session — and a
  // class-level `@ApiBearerAuth()` would tell every client otherwise.
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiParam(PROVIDER_PARAM)
  @ApiUnauthorizedResponse({ description: 'Authentication is required.' })
  @ApiOperation({
    summary: 'Begin connecting a provider to the signed-in account (AUTH-1).',
    description:
      'The account this will attach to is recorded **now**, in the flow record, not read from ' +
      'the callback — a callback arrives from a browser redirect that may carry no session, and ' +
      'trusting a claim in it would let anyone attach their provider account to somebody else’s.',
  })
  @ApiOkResponse({ type: OauthStartResponseDto })
  @ApiForbiddenResponse({ description: 'That sign-in method is not available.' })
  async startLink(
    @CurrentUser('id') userId: string,
    @Param('provider', parseProvider()) provider: OauthProvider,
  ): Promise<OauthStartResponseDto> {
    try {
      return await this.oauth.start(provider, userId);
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Post('me/identities/:provider/callback')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiParam(PROVIDER_PARAM)
  @ApiUnauthorizedResponse({ description: 'Authentication is required.' })
  @ApiOperation({ summary: 'Finish connecting a provider (AUTH-1).' })
  @ApiOkResponse({ type: LinkedIdentityListDto })
  @ApiConflictResponse({
    description: 'That provider account is connected to a different JEIGER account.',
  })
  async completeLink(
    @Param('provider', parseProvider()) provider: OauthProvider,
    @Body() body: OauthCallbackDto,
  ): Promise<LinkedIdentityListDto> {
    try {
      return {
        identities: await this.oauth.completeLink({
          provider,
          code: body.code,
          state: body.state,
          ...(body.iss === undefined ? {} : { issuer: body.iss }),
        }),
      };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }

  @Get('me/identities')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'Authentication is required.' })
  @ApiOperation({
    summary: 'The connected accounts on this profile (AUTH-1).',
    description: 'The provider’s `sub` is deliberately not returned — see `LinkedIdentityDto`.',
  })
  @ApiOkResponse({ type: LinkedIdentityListDto })
  async list(@CurrentUser('id') userId: string): Promise<LinkedIdentityListDto> {
    return { identities: await this.oauth.list(userId) };
  }

  @Delete('me/identities/:provider')
  @ApiBearerAuth()
  @ApiParam(PROVIDER_PARAM)
  @ApiUnauthorizedResponse({ description: 'Authentication is required.' })
  @ApiOperation({
    summary: 'Disconnect a provider (AUTH-1).',
    description:
      'Refused when it would leave the account with no way in — no password and no other ' +
      'connected account — because "reconnect it" is not available to someone who has lost ' +
      'access to the provider.',
  })
  @ApiOkResponse({ type: LinkedIdentityListDto })
  @ApiForbiddenResponse({ description: 'Set a password before disconnecting the last method.' })
  async unlink(
    @CurrentUser('id') userId: string,
    @Param('provider', parseProvider()) provider: OauthProvider,
  ): Promise<LinkedIdentityListDto> {
    try {
      return { identities: await this.oauth.unlink(userId, provider) };
    } catch (error) {
      rethrowAsHttp(error);
    }
  }
}
