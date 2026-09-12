/**
 * `SpotifyHttpClient` — the two calls, and what never leaves them (`PROF-2`).
 *
 * The service above this is tested through a fake `SpotifyClient`; nothing else
 * reaches the real one, and it is the only place in the profile module that
 * holds a third-party credential. What is asserted here, with `fetch` stubbed:
 *
 * 1. **The requests are the ones Spotify documents.** HTTP Basic on the token
 *    endpoint (the only credential form it accepts), the authorization-code
 *    grant with the same `redirect_uri`, and a bearer token on the read.
 * 2. **No Spotify token reaches a return value or a log line.** The access token
 *    is a local for the length of one call, `refresh_token` is never read, and a
 *    failure log carries the status and nothing else — the token response body
 *    can echo the code that was sent.
 * 3. **`limit` is clamped into Spotify's 1..50**, because a request over the cap
 *    is a 400 and the number comes from a `config` row somebody can edit.
 * 4. **An artist is reduced to four fields, and a malformed one is dropped** —
 *    not defaulted. `value_json` must not be able to gain a field nobody decided
 *    to store, and a list with one broken entry is still worth showing.
 * 5. **`apiBaseUrl` keeps its path.** `new URL('me/top/artists', '…/v1')` drops
 *    the `v1`, which is a silent 404 against a correct configuration.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  SpotifyExchangeError,
  SpotifyHttpClient,
} from '../../../src/modules/profile/spotify/spotify-http.client.js';

const CREDENTIALS = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  tokenUrl: 'https://accounts.spotify.com/api/token',
  apiBaseUrl: 'https://api.spotify.com/v1',
  redirectUri: 'https://jeiger.app/settings/spotify',
} as never;

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/**
 * Stub `fetch` with one response per call, in order.
 *
 * `json()` is only defined where the handler returns a body, so a test that
 * reaches a parse it did not expect fails loudly rather than seeing `undefined`.
 */
const stubFetch = (responses: readonly { status: number; body?: unknown }[]): { calls: Call[] } => {
  const calls: Call[] = [];
  let index = 0;

  vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const response = responses[index++];
    if (response === undefined) throw new Error('unexpected extra fetch');
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => response.body,
    };
  });

  return { calls };
};

const artist = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'a1',
  name: 'Caetano Veloso',
  external_urls: { spotify: 'https://open.spotify.com/artist/a1' },
  images: [{ url: 'https://i.scdn.co/image/1' }],
  followers: { total: 1_000_000 },
  popularity: 70,
  genres: ['mpb'],
  uri: 'spotify:artist:a1',
  ...over,
});

describe('SpotifyHttpClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('exchanges the code with HTTP Basic and the same redirect_uri', async () => {
    const { calls } = stubFetch([
      { status: 200, body: { access_token: 'at', refresh_token: 'rt' } },
      { status: 200, body: { items: [] } },
    ]);

    await new SpotifyHttpClient().topArtists(CREDENTIALS, 'the-code', 10);

    expect(calls[0]?.url).toBe('https://accounts.spotify.com/api/token');
    expect(calls[0]?.init?.method).toBe('POST');
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers['Authorization']).toBe(
      `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`,
    );
    expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(String(calls[0]?.init?.body)).toBe(
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'the-code',
        redirect_uri: 'https://jeiger.app/settings/spotify',
      }).toString(),
    );
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('reads the top artists with a bearer token, keeping the base path', async () => {
    const { calls } = stubFetch([
      { status: 200, body: { access_token: 'at' } },
      { status: 200, body: { items: [artist()] } },
    ]);

    await new SpotifyHttpClient().topArtists(CREDENTIALS, 'code', 5);

    // `new URL('me/top/artists', 'https://api.spotify.com/v1')` would drop `v1`
    // and 404 against a correct configuration.
    expect(calls[1]?.url).toBe('https://api.spotify.com/v1/me/top/artists?limit=5');
    const headers = calls[1]?.init?.headers as Record<string, string> | undefined;
    expect(headers?.['Authorization']).toBe('Bearer at');
  });

  it('keeps a base URL that already ends in a slash intact', async () => {
    const { calls } = stubFetch([
      { status: 200, body: { access_token: 'at' } },
      { status: 200, body: { items: [] } },
    ]);

    await new SpotifyHttpClient().topArtists(
      { ...(CREDENTIALS as object), apiBaseUrl: 'https://api.spotify.com/v1/' } as never,
      'code',
      5,
    );

    expect(calls[1]?.url).toBe('https://api.spotify.com/v1/me/top/artists?limit=5');
  });

  it.each([
    [0, '1'],
    [1, '1'],
    [50, '50'],
    [500, '50'],
    [-3, '1'],
  ])('clamps a limit of %i to %s, Spotify’s 1..50', async (asked, sent) => {
    const { calls } = stubFetch([
      { status: 200, body: { access_token: 'at' } },
      { status: 200, body: { items: [] } },
    ]);

    await new SpotifyHttpClient().topArtists(CREDENTIALS, 'code', asked);

    expect(new URL(calls[1]?.url ?? '').searchParams.get('limit')).toBe(sent);
  });

  it('reduces an artist to the four fields the profile stores', async () => {
    stubFetch([
      { status: 200, body: { access_token: 'at' } },
      { status: 200, body: { items: [artist()] } },
    ]);

    const artists = await new SpotifyHttpClient().topArtists(CREDENTIALS, 'code', 5);

    expect(artists).toEqual([
      {
        id: 'a1',
        name: 'Caetano Veloso',
        url: 'https://open.spotify.com/artist/a1',
        imageUrl: 'https://i.scdn.co/image/1',
      },
    ]);
  });

  it('omits the url and image rather than defaulting them', async () => {
    stubFetch([
      { status: 200, body: { access_token: 'at' } },
      {
        status: 200,
        body: {
          items: [
            artist({ id: 'a2', external_urls: undefined, images: undefined }),
            artist({ id: 'a3', external_urls: null, images: [] }),
            artist({ id: 'a4', external_urls: { spotify: 42 }, images: [{ url: 42 }] }),
            artist({ id: 'a5', external_urls: { spotify: '' }, images: ['not an object'] }),
          ],
        },
      },
    ]);

    const artists = await new SpotifyHttpClient().topArtists(CREDENTIALS, 'code', 5);

    expect(artists).toEqual([
      { id: 'a2', name: 'Caetano Veloso' },
      { id: 'a3', name: 'Caetano Veloso' },
      { id: 'a4', name: 'Caetano Veloso' },
      // An empty string is still a string, so it survives: the guard is about
      // the type, and an empty `url` renders as no link anyway.
      { id: 'a5', name: 'Caetano Veloso', url: '' },
    ]);
  });

  it('drops a malformed entry and keeps the rest', async () => {
    stubFetch([
      { status: 200, body: { access_token: 'at' } },
      {
        status: 200,
        body: {
          items: [
            null,
            'a string',
            artist({ id: 42 }),
            artist({ name: undefined }),
            artist({ id: 'good' }),
          ],
        },
      },
    ]);

    const artists = await new SpotifyHttpClient().topArtists(CREDENTIALS, 'code', 5);

    expect(artists.map((a) => a.id)).toEqual(['good']);
  });

  it.each([{}, { items: null }, { items: 'nope' }])(
    'answers an empty list for a body of %j',
    async (body) => {
      stubFetch([
        { status: 200, body: { access_token: 'at' } },
        { status: 200, body },
      ]);

      expect(await new SpotifyHttpClient().topArtists(CREDENTIALS, 'code', 5)).toEqual([]);
    },
  );

  it('throws a token-stage error on a refused exchange, logging only the status', async () => {
    stubFetch([{ status: 400, body: { error: 'invalid_grant', code: 'the-code' } }]);
    const client = new SpotifyHttpClient();
    const logger = (client as unknown as { logger: { warn: (message: string) => void } }).logger;
    const logged: string[] = [];
    vi.spyOn(logger, 'warn').mockImplementation((message: unknown) => {
      logged.push(String(message));
    });

    await expect(client.topArtists(CREDENTIALS, 'the-code', 5)).rejects.toMatchObject({
      stage: 'token',
      status: 400,
    });

    expect(logged[0]).toBe('Spotify token exchange failed with 400');
    // The body can echo the authorization code, so nothing from it is logged.
    expect(logged.join('\n')).not.toContain('the-code');
  });

  it.each([{}, { access_token: '' }, { access_token: 42 }])(
    'throws a token-stage error when a 200 carries %j instead of a token',
    async (body) => {
      stubFetch([{ status: 200, body }]);

      await expect(
        new SpotifyHttpClient().topArtists(CREDENTIALS, 'code', 5),
      ).rejects.toBeInstanceOf(SpotifyExchangeError);
    },
  );

  it('throws an artists-stage error when the read is refused', async () => {
    stubFetch([
      { status: 200, body: { access_token: 'at' } },
      { status: 403, body: { error: { message: 'Insufficient client scope' } } },
    ]);

    const client = new SpotifyHttpClient();
    const logged: string[] = [];
    const logger = (client as unknown as { logger: { warn: (message: string) => void } }).logger;
    vi.spyOn(logger, 'warn').mockImplementation((message: unknown) => {
      logged.push(String(message));
    });

    await expect(client.topArtists(CREDENTIALS, 'code', 5)).rejects.toMatchObject({
      stage: 'artists',
      status: 403,
    });
    expect(logged[0]).toBe('Spotify top-artists read failed with 403');
  });

  it('names the stage and status in the message, and nothing else', async () => {
    // The message reaches a 502 body, so it must not carry a credential or a
    // vendor's free-text error.
    expect(new SpotifyExchangeError('token', 400).message).toBe(
      'Spotify refused the token request (400).',
    );
    expect(new SpotifyExchangeError('artists', 429).name).toBe('SpotifyExchangeError');
  });
});
