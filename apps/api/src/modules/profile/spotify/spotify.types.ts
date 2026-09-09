/**
 * The narrow port between `SpotifyService` and Spotify itself.
 *
 * A port rather than a direct `fetch` for the reason `VIDEO_PROBE` and
 * `REJECTED_HASH_LOOKUP` are ports: the service's rules — the cap, the refusal
 * when the integration is off, the fact that no token is ever stored — are what
 * the tests need to exercise, and none of them should require a network or a
 * Spotify application. `SpotifyHttpClient` is the one implementation and a fake
 * is three lines.
 */

export const SPOTIFY_CLIENT = Symbol.for('jeiger:profile:spotify');

/** What Spotify's `GET /me/top/artists` gives back, reduced to what is stored. */
export interface SpotifyArtist {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  readonly imageUrl?: string;
}

/** The credentials and endpoints one exchange needs, resolved per request. */
export interface SpotifyCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly tokenUrl: string;
  readonly apiBaseUrl: string;
  readonly redirectUri: string;
}

export interface SpotifyClient {
  /**
   * Exchange an authorization code for a top-artist list.
   *
   * One method, deliberately: the two HTTP calls it makes are two halves of one
   * operation, and splitting them would put an access token on this interface —
   * which is exactly the thing this module has decided never to hold. What
   * crosses the boundary is a list of artists.
   */
  topArtists(
    credentials: SpotifyCredentials,
    authorizationCode: string,
    limit: number,
  ): Promise<SpotifyArtist[]>;
}
