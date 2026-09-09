/**
 * `/api/v1/me/profile/spotify` — connect and disconnect (`PROF-2`).
 *
 * Feature map §2: "Spotify artists (max 10) | Connect | — | Third-party
 * integration, display limits". Three routes and one property worth stating on
 * every one of them: **no Spotify credential is ever stored or returned.** The
 * code is exchanged inside `SpotifyHttpClient`, the artists come back, the
 * tokens are discarded, and nothing on these routes can carry one.
 *
 * **No `@Requires()`**, for the reason `me-profile.controller.ts` gives.
 * Whether the integration is available at all is `spotify.integration` plus a
 * deployed secret — a configuration question, not an entitlement one — and a
 * disabled integration answers 503 rather than 403, because it is not something
 * a plan can unlock.
 *
 * **The client never builds the authorization URL.** It asks for one, so the
 * scopes are the configured ones: a client assembling its own could request
 * more than the integration needs and the user would be the one granting it.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { ProfileStore } from '../profile.store.js';
import { ProfileEvents } from '../profile.events.js';
import {
  SpotifyAuthorizeResponse,
  SpotifyConnectDto,
  SpotifyConnectResultResponse,
  SpotifyStatusResponse,
} from '../dto/spotify.dto.js';
import { SpotifyDisabledError, SpotifyService, SpotifyStateError } from './spotify.service.js';

/** The slice of the request this reads. */
interface GeoAwareRequest {
  geo?: { country?: string };
}

@ApiTags('profile')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/profile/spotify', version: '1' })
export class MeSpotifyController {
  constructor(
    private readonly spotify: SpotifyService,
    private readonly store: ProfileStore,
    private readonly events: ProfileEvents,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Whether the integration is available, and when it was last used.',
    description:
      '`available` is false when `spotify.integration` is off, has no client id, or the client ' +
      'secret is not deployed — a half-configured integration renders no button rather than a ' +
      'button that cannot work.',
  })
  @ApiOkResponse({ type: SpotifyStatusResponse })
  async status(@CurrentUser() principal: Principal): Promise<SpotifyStatusResponse> {
    const profile = await this.store.find(principal.id);
    return {
      available: await this.spotify.isEnabled(),
      connectedAt: profile?.spotifyConnectedAt?.toISOString() ?? null,
    };
  }

  @Post('authorize')
  @ApiOperation({
    summary: 'Start a connection: where to send the user, and the `state` to send back.',
    description:
      'The `state` is held in Redis against your account for ten minutes and is spent on the ' +
      'first callback, so a replayed callback does nothing and somebody else’s callback cannot ' +
      'attach their Spotify account to your profile.',
  })
  @ApiOkResponse({ type: SpotifyAuthorizeResponse })
  @ApiServiceUnavailableResponse({ description: 'The integration is not configured.' })
  async authorize(@CurrentUser() principal: Principal): Promise<SpotifyAuthorizeResponse> {
    try {
      return await this.spotify.authorizeUrl(principal.id);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Post('connect')
  @ApiOperation({
    summary: 'Finish the connection and store the top artists.',
    description:
      'Capped at the `spotify_artists` field’s `maxSelections` — PROF-2’s ten — by truncating ' +
      'rather than refusing, so a user with fifty top artists gets their top ten. `artistCount` ' +
      'may legitimately be zero for an account Spotify has no listening history for.',
  })
  @ApiOkResponse({ type: SpotifyConnectResultResponse })
  @ApiServiceUnavailableResponse({ description: 'The integration is not configured.' })
  async connect(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Body() body: SpotifyConnectDto,
  ): Promise<SpotifyConnectResultResponse> {
    const profile = await this.store.find(principal.id);

    try {
      const result = await this.spotify.connect(
        {
          userId: principal.id,
          country: request.geo?.country,
          datingEnabled: profile?.datingEnabled ?? false,
        },
        body.code,
        body.state,
      );
      await this.events.publish({ userId: principal.id, change: 'spotify' });
      return result;
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Disconnect: forget the artists and the timestamp.',
    description:
      'There is nothing to revoke at Spotify’s end because nothing was kept — which is the one ' +
      'cost of storing no tokens. Withdrawing JEIGER’s access itself is done in the user’s own ' +
      'Spotify account settings.',
  })
  @ApiNoContentResponse({ description: 'Disconnected.' })
  async disconnect(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
  ): Promise<void> {
    const profile = await this.store.find(principal.id);

    await this.spotify.disconnect({
      userId: principal.id,
      country: request.geo?.country,
      datingEnabled: profile?.datingEnabled ?? false,
    });
    await this.events.publish({ userId: principal.id, change: 'spotify' });
  }
}

/**
 * A disabled integration is a **503**, not a 403.
 *
 * 403 would say "you may not do this", which is an entitlement answer and
 * wrong: nobody may, because the deployment has not configured it. A spent or
 * forged `state` is a 401 — it is a failed proof of who started the flow.
 */
function asHttp(error: unknown): Error {
  if (error instanceof SpotifyDisabledError) return new ServiceUnavailableException(error.message);
  if (error instanceof SpotifyStateError) return new UnauthorizedException(error.message);
  return error as Error;
}
