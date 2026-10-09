/**
 * The Spotify integration (`PROF-2`, feature map §2).
 *
 * The property that everything else follows from is asserted first and
 * structurally: **no Spotify credential is stored**. The port has one method
 * and it returns artists, so there is no shape on the boundary that could carry
 * an access or refresh token into the rest of the platform.
 *
 * The rest:
 *
 * - a half-configured integration is **disabled**, not broken — the same rule
 *   `OauthProviderRegistry` and `CaptchaService` follow;
 * - the cap is the catalogue's ten, applied by **truncating**, so a user with
 *   fifty top artists gets their top ten rather than a 422 they cannot act on;
 * - the `state` is single-use and bound to the account that asked for it.
 */

import { describe, expect, it, vi } from 'vitest';

import { ProfileValueService } from '../../../src/modules/profile/fields/profile-value.service.js';
import {
  SPOTIFY_FIELD_KEY,
  SpotifyDisabledError,
  SpotifyService,
  SpotifyStateError,
} from '../../../src/modules/profile/spotify/spotify.service.js';
import type { SpotifyArtist } from '../../../src/modules/profile/spotify/spotify.types.js';
import {
  FakeFieldService,
  FakeProfileStore,
  FakeRedis,
  OTHER,
  USER,
  fakeCatalogs,
  fakeConfig,
  fakeMedia,
} from './support/fakes.js';

const CONFIGURED = {
  enabled: true,
  clientId: 'client-id',
  endpoints: {
    authorization: 'https://accounts.spotify.com/authorize',
    token: 'https://accounts.spotify.com/api/token',
  },
  apiBaseUrl: 'https://api.spotify.com/v1',
  scopes: ['user-top-read'],
};

const artists = (count: number): SpotifyArtist[] =>
  Array.from({ length: count }, (_v, index) => ({ id: `a${index}`, name: `Artist ${index}` }));

function build(
  options: {
    integration?: Record<string, unknown>;
    secret?: string | undefined;
    topArtists?: SpotifyArtist[];
  } = {},
) {
  const store = new FakeProfileStore();
  const redis = new FakeRedis();
  const client = {
    topArtists: vi.fn(async () => options.topArtists ?? artists(3)),
  };

  const config = fakeConfig({
    'spotify.integration': options.integration ?? CONFIGURED,
    'notification.web_base_url': 'https://jeiger.com',
  } as never);

  const values = new ProfileValueService(
    new FakeFieldService() as never,
    fakeCatalogs(),
    store as never,
    fakeConfig(),
    fakeMedia(),
  );

  const service = new SpotifyService(
    config,
    // `'secret' in options` rather than `??`, so a test can say "deployed with
    // no value" — which is the state this rule exists for.
    { optional: () => ('secret' in options ? options.secret : 'shhh') } as never,
    new FakeFieldService() as never,
    values,
    store as never,
    redis as never,
    client as never,
  );

  return { store, redis, client, service };
}

const actor = { userId: USER, country: 'DE', datingEnabled: false };

describe('availability', () => {
  it('is on when the row is enabled and the secret is deployed', async () => {
    expect(await build().service.isEnabled()).toBe(true);
  });

  it('is off when the row is off', async () => {
    const { service } = build({ integration: { ...CONFIGURED, enabled: false } });
    expect(await service.isEnabled()).toBe(false);
    await expect(service.authorizeUrl(USER)).rejects.toBeInstanceOf(SpotifyDisabledError);
  });

  it('is off when the secret is not deployed, however the row reads', async () => {
    // Half a configuration renders no button, rather than a button that cannot
    // work — the rule the OAuth providers already follow.
    const { service } = build({ secret: undefined });
    expect(await service.isEnabled()).toBe(false);
  });

  it('is off when nobody has written a client id', async () => {
    const { service } = build({ integration: { ...CONFIGURED, clientId: '' } });
    expect(await service.isEnabled()).toBe(false);
  });
});

describe('the authorization URL', () => {
  it('is built server-side, with the configured scopes', async () => {
    const { service } = build();
    const { url, state } = await service.authorizeUrl(USER);

    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://accounts.spotify.com/authorize');
    expect(parsed.searchParams.get('client_id')).toBe('client-id');
    expect(parsed.searchParams.get('response_type')).toBe('code');
    // A client assembling its own could ask for more than the integration
    // needs, and the user would be the one granting it.
    expect(parsed.searchParams.get('scope')).toBe('user-top-read');
    expect(parsed.searchParams.get('state')).toBe(state);
  });

  it('derives the callback from `notification.web_base_url` when the row names none', async () => {
    const { service } = build();
    const { url } = await service.authorizeUrl(USER);

    expect(new URL(url).searchParams.get('redirect_uri')).toBe(
      'https://jeiger.com/settings/spotify/callback',
    );
  });

  it('honours a configured redirect URI over the derived one', async () => {
    const { service } = build({
      integration: { ...CONFIGURED, redirectUri: 'https://example.test/cb' },
    });

    expect(new URL((await service.authorizeUrl(USER)).url).searchParams.get('redirect_uri')).toBe(
      'https://example.test/cb',
    );
  });
});

describe('the `state`', () => {
  it('is spent on first use, so a replayed callback does nothing', async () => {
    const { service } = build();
    const { state } = await service.authorizeUrl(USER);

    await expect(service.connect(actor, 'code', state)).resolves.toBeDefined();
    await expect(service.connect(actor, 'code', state)).rejects.toBeInstanceOf(SpotifyStateError);
  });

  it('belongs to the account that asked for it', async () => {
    // Without this, somebody else's callback could attach their Spotify account
    // to this profile.
    const { service } = build();
    const { state } = await service.authorizeUrl(USER);

    await expect(
      service.connect({ ...actor, userId: OTHER }, 'code', state),
    ).rejects.toBeInstanceOf(SpotifyStateError);
  });

  it('gives an unknown `state` the same error as a spent one', async () => {
    // A caller must not be able to learn whether a given `state` was real.
    const { service } = build();
    await expect(service.connect(actor, 'code', 'never-issued')).rejects.toBeInstanceOf(
      SpotifyStateError,
    );
  });
});

describe('connecting', () => {
  it('stores the artists as the catalogue field and records the timestamp', async () => {
    const { store, service } = build();
    const { state } = await service.authorizeUrl(USER);

    const result = await service.connect(actor, 'code', state);

    expect(result.artistCount).toBe(3);
    const [row] = await store.values(USER);
    expect(row?.['fieldId']).toBe(`field-${SPOTIFY_FIELD_KEY}`);
    expect(row?.['value']).toHaveLength(3);
    expect((await store.find(USER))?.['spotifyConnectedAt']).toBeInstanceOf(Date);
  });

  it('truncates to the catalogue’s ten rather than refusing fifty', async () => {
    // PROF-2's limit lives on the `spotify_artists` row as `maxSelections`, and
    // the validator would refuse eleven — so the service selects the top ten,
    // which is what a user pressing Connect meant.
    const { store, service } = build({ topArtists: artists(50) });
    const { state } = await service.authorizeUrl(USER);

    const result = await service.connect(actor, 'code', state);

    expect(result.artistCount).toBe(10);
    expect((await store.values(USER))[0]?.['value']).toHaveLength(10);
  });

  it('records the connection even when Spotify has nothing to say', async () => {
    // Zero is a real answer, and a screen must be able to say "connected, no
    // artists yet" rather than "not connected".
    const { store, service } = build({ topArtists: [] });
    const { state } = await service.authorizeUrl(USER);

    expect((await service.connect(actor, 'code', state)).artistCount).toBe(0);
    expect((await store.find(USER))?.['spotifyConnectedAt']).toBeInstanceOf(Date);
    expect(await store.values(USER)).toEqual([]);
  });

  it('passes the secret to the client and keeps nothing back', async () => {
    const { store, client, service } = build();
    const { state } = await service.authorizeUrl(USER);
    await service.connect(actor, 'code', state);

    expect(client.topArtists).toHaveBeenCalledOnce();
    // Nothing token-shaped reaches the profile: the port returns artists, so
    // there is no shape on the boundary that could carry a credential.
    expect(JSON.stringify(await store.find(USER))).not.toContain('shhh');
    expect(JSON.stringify(await store.values(USER))).not.toMatch(/token/iu);
  });
});

describe('disconnecting', () => {
  it('forgets the artists and the timestamp', async () => {
    const { store, service } = build();
    const { state } = await service.authorizeUrl(USER);
    await service.connect(actor, 'code', state);

    await service.disconnect(actor);

    expect(await store.values(USER)).toEqual([]);
    expect((await store.find(USER))?.['spotifyConnectedAt']).toBeNull();
  });
});
