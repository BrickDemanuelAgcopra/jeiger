/**
 * The two HTTP calls the Spotify integration makes, and nothing else
 * (`PROF-2`, feature map §2).
 *
 * `POST /api/token` with HTTP Basic credentials, then
 * `GET /v1/me/top/artists` with the access token — both exactly as Spotify's
 * Web API documentation writes them (Authorization Code flow; the token
 * endpoint documents the Basic header as the only credential form).
 *
 * **The access token never leaves this function.** It is a local variable for
 * the length of one `topArtists` call and the refresh token is not read at all.
 * That is the whole point of the port's single method: there is no shape on the
 * boundary that could carry a Spotify credential into the rest of the platform,
 * so "we do not store third-party tokens" is a property of the types rather
 * than a rule somebody has to remember.
 *
 * `undici`'s global `fetch` rather than a client library: two requests, one
 * form body, one bearer header. A dependency here would be a dependency for
 * `URLSearchParams`.
 */

import { Injectable, Logger } from '@nestjs/common';

import type { SpotifyArtist, SpotifyClient, SpotifyCredentials } from './spotify.types.js';

/** Spotify's cap on `GET /me/top/artists`. A request over it is a 400. */
const SPOTIFY_MAX_LIMIT = 50;

/**
 * How long either call may take before it is abandoned.
 *
 * A resource bound rather than a product rule — the kind of number
 * `media.constants.ts` keeps in code: a profile edit that hangs on a third
 * party's outage is a request holding a connection for nothing.
 */
const REQUEST_TIMEOUT_MS = 10_000;

export class SpotifyExchangeError extends Error {
  constructor(
    readonly stage: 'token' | 'artists',
    readonly status: number,
  ) {
    super(`Spotify refused the ${stage} request (${status}).`);
    this.name = 'SpotifyExchangeError';
  }
}

@Injectable()
export class SpotifyHttpClient implements SpotifyClient {
  private readonly logger = new Logger(SpotifyHttpClient.name);

  async topArtists(
    credentials: SpotifyCredentials,
    authorizationCode: string,
    limit: number,
  ): Promise<SpotifyArtist[]> {
    const accessToken = await this.exchange(credentials, authorizationCode);
    return this.readTopArtists(credentials, accessToken, limit);
  }

  private async exchange(
    credentials: SpotifyCredentials,
    authorizationCode: string,
  ): Promise<string> {
    const basic = Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString(
      'base64',
    );

    const response = await fetch(credentials.tokenUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: credentials.redirectUri,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      // The body of a token failure can echo the code that was sent, so the
      // log gets the status and nothing else.
      this.logger.warn(`Spotify token exchange failed with ${response.status}`);
      throw new SpotifyExchangeError('token', response.status);
    }

    const body = (await response.json()) as { access_token?: unknown };
    if (typeof body.access_token !== 'string' || body.access_token.length === 0) {
      throw new SpotifyExchangeError('token', response.status);
    }

    // `refresh_token` is deliberately not read. Storing one would mean a new
    // encrypted credential column for a display list — see the module README.
    return body.access_token;
  }

  private async readTopArtists(
    credentials: SpotifyCredentials,
    accessToken: string,
    limit: number,
  ): Promise<SpotifyArtist[]> {
    const url = new URL('me/top/artists', ensureTrailingSlash(credentials.apiBaseUrl));
    url.searchParams.set('limit', String(Math.min(Math.max(limit, 1), SPOTIFY_MAX_LIMIT)));

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      this.logger.warn(`Spotify top-artists read failed with ${response.status}`);
      throw new SpotifyExchangeError('artists', response.status);
    }

    const body = (await response.json()) as { items?: unknown };
    return Array.isArray(body.items) ? body.items.flatMap((item) => toArtist(item)) : [];
  }
}

/**
 * One artist, reduced to the four fields the profile stores.
 *
 * Everything else Spotify returns — followers, popularity, genres, the URI —
 * is dropped here rather than filtered later, so a field nobody decided to
 * store cannot arrive in `value_json` by accident.
 */
function toArtist(item: unknown): SpotifyArtist[] {
  if (typeof item !== 'object' || item === null) return [];
  const record = item as Record<string, unknown>;

  const id = record['id'];
  const name = record['name'];
  if (typeof id !== 'string' || typeof name !== 'string') return [];

  const external = record['external_urls'];
  const url =
    typeof external === 'object' && external !== null
      ? (external as Record<string, unknown>)['spotify']
      : undefined;

  const images = record['images'];
  const firstImage = Array.isArray(images) ? images[0] : undefined;
  const imageUrl =
    typeof firstImage === 'object' && firstImage !== null
      ? (firstImage as Record<string, unknown>)['url']
      : undefined;

  return [
    {
      id,
      name,
      ...(typeof url === 'string' ? { url } : {}),
      ...(typeof imageUrl === 'string' ? { imageUrl } : {}),
    },
  ];
}

/** `new URL('me/top/artists', '…/v1')` would drop the `v1`. */
function ensureTrailingSlash(base: string): string {
  return base.endsWith('/') ? base : `${base}/`;
}
