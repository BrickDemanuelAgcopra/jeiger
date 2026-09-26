/**
 * `POST /api/v1/public/oauth/token` — the client-credentials grant (RFC 6749
 * §4.4; feature map §36 row 2 "OAuth clients/secrets").
 *
 * The route **is** authentication — there is no principal yet — so it is
 * `@Public()`, carries no `@Requires()` (there is nobody whose plan could be
 * asked; `api.access` is asked of the application's business on every call the
 * token makes) and is waived `no-principal` in the `@Requires` sweep. It sits in the
 * `auth` throttle bucket, the one sized for guessing secrets. The client may
 * authenticate in the body or with HTTP Basic (§2.3.1); errors use the
 * platform's envelope rather than §5.2's `{error}` shape (PRD §12 q752).
 */

import { Body, Controller, Headers, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { ApiTokenResponse } from '@jeiger/contracts';

import { Public } from '../../../../common/decorators/public.decorator.js';
import { AuthThrottle } from '../../../../security/throttle-buckets.js';
import { OauthTokenService } from '../gateway/oauth-token.service.js';
import { ApiTokenResponseDto, OauthTokenBodyDto } from '../public-api.dto.js';
import { PublicApiRejectedError, translatePublicApiError } from '../public-api.errors.js';

@ApiTags('public-api')
@Controller({ path: 'public/oauth', version: '1' })
export class PublicOauthController {
  constructor(private readonly tokens: OauthTokenService) {}

  @Post('token')
  @Public()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Exchange an OAuth client’s id and secret for an access token.',
    description:
      'Client credentials only. `scope` narrows the token to some of the client’s scopes; omitted, ' +
      'it carries all of them that the application’s tier includes.',
  })
  @ApiOkResponse({ type: ApiTokenResponseDto })
  @ApiUnauthorizedResponse({
    description: '`invalid_credential`: the client could not be authenticated.',
  })
  async token(
    @Body() body: OauthTokenBodyDto,
    @Headers('authorization') authorization?: string,
  ): Promise<ApiTokenResponse> {
    return translatePublicApiError(async () => {
      const basic = basicCredentials(authorization);
      const clientId = body.client_id ?? basic?.id;
      const clientSecret = body.client_secret ?? basic?.secret;
      if (clientId === undefined || clientSecret === undefined) {
        throw new PublicApiRejectedError(
          'invalid_credential',
          'Send client_id and client_secret in the body, or as HTTP Basic credentials.',
        );
      }
      return this.tokens.grant({ clientId, clientSecret, scope: body.scope });
    });
  }
}

function basicCredentials(
  header: string | undefined,
): { readonly id: string; readonly secret: string } | undefined {
  const match = header === undefined ? null : /^Basic\s+([A-Za-z0-9+/=]+)$/iu.exec(header.trim());
  if (match?.[1] === undefined) return undefined;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon <= 0) return undefined;
  // §2.3.1: both halves are form-urlencoded before being joined.
  try {
    return {
      id: decodeURIComponent(decoded.slice(0, colon)),
      secret: decodeURIComponent(decoded.slice(colon + 1)),
    };
  } catch {
    return undefined;
  }
}
