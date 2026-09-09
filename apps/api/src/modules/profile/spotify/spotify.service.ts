/**
 * Spotify artists on a profile (`PROF-2`, feature map §2: "Spotify artists
 * (max 10) | Connect | — | Third-party integration, display limits").
 *
 * Four decisions, and the first is the one everything else follows from.
 *
 * **No Spotify token is ever stored.** The authorization code is exchanged, the
 * top artists are read once, the list is written as the `spotify_artists` field
 * value, and both tokens are discarded inside `SpotifyHttpClient`. Keeping a
 * refresh token would mean a new AES-256-GCM column, a rotation story and a
 * revocation story — for a display list a user can refresh by pressing Connect
 * again. Whether the list should refresh itself is PRD §12 question 50.
 *
 * **The cap is the catalogue's, not a constant here.** `PROF-2` says ten and
 * that ten is `maxSelections` on the `spotify_artists` row, which
 * `validateProfileFieldValue` already enforces. This service truncates *before*
 * writing so a user with fifty top artists gets their top ten rather than a
 * 422 they cannot act on — the one place a cap is applied twice, deliberately,
 * because the two applications mean different things: this one is a selection
 * and the validator's is a refusal.
 *
 * **The `state` is a Redis key, not a claim.** It is minted here, held for the
 * length of the round trip against the user id that asked for it, and deleted
 * on use — so a callback cannot attach somebody else's Spotify account to this
 * profile, and a replayed callback does nothing.
 *
 * **An undeployed secret resolves the integration disabled.** The same rule
 * `OauthProviderRegistry` and `CaptchaService` follow: `spotify.integration`
 * holds the half an administrator edits and `SPOTIFY_CLIENT_SECRET` holds the
 * other, and half a configuration renders no button.
 */

import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigValueOf } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { EnvService } from '../../../env/env.service.js';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ProfileFieldService } from '../fields/profile-field.service.js';
import { ProfileValueService, type ProfileValueActor } from '../fields/profile-value.service.js';
import { ProfileStore } from '../profile.store.js';
import { SPOTIFY_CLIENT, type SpotifyClient, type SpotifyCredentials } from './spotify.types.js';

/** The catalogue key this integration writes. Not a new field — P16 seeded it. */
export const SPOTIFY_FIELD_KEY = 'spotify_artists';

/** Redis key prefix for a pending connection. */
const STATE_PREFIX = 'spotify:state';

/**
 * How long a `state` is good for.
 *
 * Ten minutes: long enough for a user to read Spotify's consent screen and
 * short enough that an abandoned attempt is not a token somebody can come back
 * to. A protocol bound rather than a product rule, so it is a constant — the
 * same call `argon2.constants.ts` and the OTP throttle buckets make.
 */
const STATE_TTL_SECONDS = 600;

export class SpotifyDisabledError extends Error {
  constructor() {
    super('The Spotify integration is not available.');
    this.name = 'SpotifyDisabledError';
  }
}

export class SpotifyStateError extends Error {
  constructor() {
    super('That Spotify connection has expired or was not started here.');
    this.name = 'SpotifyStateError';
  }
}

@Injectable()
export class SpotifyService {
  private readonly logger = new Logger(SpotifyService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly env: EnvService,
    private readonly fields: ProfileFieldService,
    private readonly values: ProfileValueService,
    private readonly store: ProfileStore,
    @InjectRedis('cache') private readonly redis: RedisKeyValue,
    @Inject(SPOTIFY_CLIENT) private readonly client: SpotifyClient,
  ) {}

  /** Whether a client should render the Connect button at all. */
  async isEnabled(): Promise<boolean> {
    const settings = await this.config.get('spotify.integration');
    return (
      settings.enabled &&
      settings.clientId.length > 0 &&
      this.env.optional('SPOTIFY_CLIENT_SECRET') !== undefined
    );
  }

  /**
   * Where to send the user, and the `state` that proves the callback is theirs.
   *
   * The URL is built here rather than by the client so the scopes are the
   * configured ones: a client that assembled its own could ask for more than
   * the integration needs, and the user would be the one granting it.
   */
  async authorizeUrl(userId: string): Promise<{ url: string; state: string }> {
    const settings = await this.requireEnabled();

    const state = randomUUID();
    await this.redis.set(`${STATE_PREFIX}:${state}`, userId, 'EX', STATE_TTL_SECONDS);

    const url = new URL(settings.endpoints.authorization);
    url.searchParams.set('client_id', settings.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', await this.redirectUri());
    url.searchParams.set('scope', settings.scopes.join(' '));
    url.searchParams.set('state', state);

    return { url: url.toString(), state };
  }

  /**
   * Finish the connection: exchange the code, store the artists.
   *
   * Returns how many artists were stored, which is what a settings screen shows
   * — and `0` is a real answer, for an account whose listening history Spotify
   * has nothing to say about.
   */
  async connect(
    actor: ProfileValueActor,
    code: string,
    state: string,
  ): Promise<{ artistCount: number }> {
    const settings = await this.requireEnabled();
    await this.consumeState(state, actor.userId);

    const field = await this.fields.byKey(SPOTIFY_FIELD_KEY);
    // `maxSelections` is `PROF-2`'s ten. `null` would mean the platform states
    // no cap, in which case Spotify's own page size is the only bound.
    const limit = field.maxSelections ?? 50;

    const credentials: SpotifyCredentials = {
      clientId: settings.clientId,
      // `requireEnabled` has already refused an undeployed secret, so the
      // fallback here is unreachable rather than a default.
      clientSecret: this.env.optional('SPOTIFY_CLIENT_SECRET') ?? '',
      tokenUrl: settings.endpoints.token,
      apiBaseUrl: settings.apiBaseUrl,
      redirectUri: await this.redirectUri(),
    };

    const artists = (await this.client.topArtists(credentials, code, limit)).slice(0, limit);

    if (artists.length === 0) {
      // Nothing to store, but the connection happened — recorded so the screen
      // can say "connected, no artists yet" rather than "not connected".
      await this.store.upsert(actor.userId, { spotifyConnectedAt: new Date() });
      return { artistCount: 0 };
    }

    await this.values.put(actor, SPOTIFY_FIELD_KEY, { value: artists });
    await this.store.upsert(actor.userId, { spotifyConnectedAt: new Date() });

    this.logger.log(`stored ${artists.length} Spotify artist(s) for ${actor.userId}`);
    return { artistCount: artists.length };
  }

  /**
   * Disconnect: forget the artists and the timestamp.
   *
   * There is nothing to revoke at Spotify's end because nothing was kept —
   * which is the one place the "store no tokens" decision costs something. A
   * user who wants JEIGER's access itself withdrawn does it in their Spotify
   * account settings, and PRD §12 question 50 records that.
   */
  async disconnect(actor: ProfileValueActor): Promise<void> {
    await this.values.remove(actor, SPOTIFY_FIELD_KEY);
    await this.store.upsert(actor.userId, { spotifyConnectedAt: null });
  }

  private async requireEnabled(): Promise<SpotifySettings> {
    const settings = await this.config.get('spotify.integration');
    if (
      !settings.enabled ||
      settings.clientId.length === 0 ||
      this.env.optional('SPOTIFY_CLIENT_SECRET') === undefined
    ) {
      throw new SpotifyDisabledError();
    }
    return settings;
  }

  /**
   * The callback URI, which must match what the Spotify application registers.
   *
   * Derived from `notification.web_base_url` when the row names none — the
   * origin every other user-facing link is built against, and the same
   * arrangement `OauthProviderRegistry` uses.
   */
  private async redirectUri(): Promise<string> {
    const settings = await this.config.get('spotify.integration');
    if (settings.redirectUri !== undefined) return settings.redirectUri;

    const base = await this.config.get('notification.web_base_url');
    return new URL('/settings/spotify/callback', base).toString();
  }

  /**
   * Spend the `state`.
   *
   * Read, compare, delete — and a mismatch is the same error as an expiry, so
   * a caller cannot learn whether a given `state` belonged to somebody else.
   */
  private async consumeState(state: string, userId: string): Promise<void> {
    const key = `${STATE_PREFIX}:${state}`;
    const owner = await this.redis.get(key);
    await this.redis.del(key);
    if (owner !== userId) throw new SpotifyStateError();
  }
}

/**
 * The `spotify.integration` row, named from the catalogue.
 *
 * `ConfigValueOf` rather than a hand-written interface, so the schema in
 * `config-keys.ts` and what this service expects cannot drift — an
 * administrator-editable endpoint list is exactly the thing that would.
 */
type SpotifySettings = ConfigValueOf<'spotify.integration'>;
