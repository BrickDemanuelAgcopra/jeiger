/**
 * `openid-client` behind the `OidcClient` port (`AUTH-1`).
 *
 * Everything vendor-specific about Google, Apple and Facebook is in this file,
 * and `oauth.service.ts` — where the account-linking rules live — sees none of
 * it.
 *
 * **Two kinds of provider.** Google and Apple publish a discovery document, so
 * `discovery()` builds their `Configuration` and the identity comes out of the
 * ID token. Facebook's document advertises only `id_token` response types and
 * carries **no `token_endpoint` at all**, so the authorization-code flow cannot
 * be driven from it; it is configured by explicit endpoints and its identity
 * comes from a Graph API call. `oauth.providers` is shaped around exactly that
 * split, and its Graph version is a config value so bumping it is not a deploy.
 *
 * **What `emailVerified` means, per provider**, because the linking rules turn
 * on it:
 *
 *  - **Google** sends `email_verified` as a boolean. Taken as given.
 *  - **Apple** sends `email_verified` as a boolean *or* the string `"true"` —
 *    both forms are in the wild. A private-relay address is verified by
 *    construction: Apple owns the relay.
 *  - **Facebook** has no such claim anywhere in the Graph `me` response. Its
 *    `email` field is only populated for an address Facebook has confirmed, so
 *    a returned address is treated as verified. Recorded as PRD §12 question
 *    22, with the note that an administrator who disagrees turns the provider
 *    off — which is a config write.
 *
 * **PKCE always, state always.** `openid-client`'s own guidance is to send PKCE
 * regardless of what the server advertises, because it is backwards compatible;
 * `state` is sent as well because it is what ties the callback to the record in
 * Redis holding the verifier. `nonce` is sent to every provider that issues an
 * ID token, so a token minted for a different request cannot be replayed into
 * this one.
 *
 * **Configurations are cached per provider**, because building one for a
 * discovered provider is an HTTPS fetch. Apple's client secret is *not* cached
 * with it: it is a JWT minted per exchange, so the Configuration is rebuilt for
 * Apple on each token request. The cost is one ES256 signature.
 *
 * **Building an authorization URL does not mint a secret.** Only the token
 * endpoint ever sees one, and asking for Apple's would mean reading and
 * importing a `.p8` to produce a redirect — work that is not needed, and a
 * failure mode (an unreadable key file) that would break a sign-in *page* over
 * something only the exchange requires.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { OauthProvider } from '@jeiger/contracts';
import * as client from 'openid-client';
import type { CryptoKey } from 'jose';

import { OauthRejectedError } from '../identity.types.js';
import { loadAppleSigningKey, mintAppleClientSecret } from './apple-client-secret.js';
import { OauthProviderRegistry, type AppleCredentials } from './oauth-provider.registry.js';
import type {
  OidcAuthorizationRequest,
  OidcClient,
  OidcExchange,
  OidcIdentity,
  ResolvedOauthProvider,
} from './oidc.types.js';

/** How long a discovered `Configuration` is reused before it is fetched again. */
export const DISCOVERY_CACHE_MS = 10 * 60 * 1_000;

/** The Graph fields a Facebook identity is built from. */
interface FacebookProfile {
  readonly id?: unknown;
  readonly email?: unknown;
  readonly name?: unknown;
}

@Injectable()
export class OpenIdClientAdapter implements OidcClient {
  private readonly logger = new Logger(OpenIdClientAdapter.name);
  private readonly discovered = new Map<string, { at: number; config: client.Configuration }>();
  private appleKey: Promise<CryptoKey> | undefined;

  constructor(private readonly providers: OauthProviderRegistry) {}

  async authorize(input: {
    provider: OauthProvider;
    redirectUri: string;
    statePrefix?: string | undefined;
  }): Promise<OidcAuthorizationRequest> {
    const settings = await this.require(input.provider);
    const config = await this.configurationFor(settings, { purpose: 'authorize' });

    const codeVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    const state = `${input.statePrefix ?? ''}${client.randomState()}`;
    const nonce = client.randomNonce();

    const parameters: Record<string, string> = {
      redirect_uri: input.redirectUri,
      scope: settings.scopes.join(' '),
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    };

    // Apple returns the user's name and email in a *form post*, and only on the
    // first authorization — a query-string response mode would drop them.
    if (input.provider === 'apple') parameters['response_mode'] = 'form_post';

    return {
      authorizationUrl: client.buildAuthorizationUrl(config, parameters).href,
      state,
      codeVerifier,
      nonce,
    };
  }

  async exchange(input: OidcExchange): Promise<OidcIdentity> {
    const settings = await this.require(input.provider);
    const config = await this.configurationFor(settings, {
      purpose: 'exchange',
      // Apple's secret is a JWT with a five-minute life, so a cached
      // Configuration would eventually present an expired one.
      fresh: input.provider === 'apple',
    });

    // `openid-client` reads the authorization response out of a URL, which is
    // what a redirect handler would have. This server receives the code and
    // state in a POST body, so the URL is rebuilt from them — the values are
    // the same, and rebuilding is what lets the mobile clients, which never see
    // a browser redirect, use the identical code path.
    const currentUrl = new URL(settings.redirectUri);
    currentUrl.searchParams.set('code', input.code);
    currentUrl.searchParams.set('state', input.state);
    // RFC 9207. Google's discovery document declares
    // `authorization_response_iss_parameter_supported`, so the library refuses a
    // response without `iss`; leaving it out failed every Google sign-in
    // (TASK-306). Passed on as received: the library compares it with the
    // discovered issuer, and filling in our own value would defeat that check.
    if (input.issuer !== undefined) currentUrl.searchParams.set('iss', input.issuer);

    let tokens;
    try {
      tokens = await client.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: input.codeVerifier,
        expectedState: input.state,
        // Facebook's code flow issues no ID token, so a nonce expectation would
        // refuse every successful exchange.
        ...(input.provider === 'facebook' ? {} : { expectedNonce: input.nonce }),
      });
    } catch (error) {
      // The provider refused the code, or the response did not match what was
      // asked for. Never surfaced verbatim: it can carry the code back.
      this.logger.warn(
        `${input.provider} refused an authorization code: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
    }

    return input.provider === 'facebook'
      ? this.facebookIdentity(config, settings, tokens.access_token)
      : identityFromClaims(input.provider, tokens.claims());
  }

  private async require(provider: OauthProvider): Promise<ResolvedOauthProvider> {
    const settings = await this.providers.resolve(provider);
    if (settings === undefined) {
      throw new OauthRejectedError('provider_disabled', 'That sign-in method is not available.');
    }
    return settings;
  }

  /**
   * Build (or reuse) the `Configuration` for one provider.
   *
   * `purpose` decides whether a client secret is needed at all — only the token
   * endpoint sees one — and `fresh` skips the cache, which is what Apple's
   * per-exchange JWT needs.
   *
   * The cache is only *read* for an exchange, and only written there too: an
   * authorization-only Configuration carries no usable secret, and serving one
   * to a later token request would fail the exchange in a way nothing explains.
   */
  private async configurationFor(
    settings: ResolvedOauthProvider,
    options: { purpose: 'authorize' | 'exchange'; fresh?: boolean },
  ): Promise<client.Configuration> {
    const usable = options.purpose === 'exchange' && options.fresh !== true;
    const cached = this.discovered.get(settings.provider);
    if (usable && cached !== undefined && Date.now() - cached.at < DISCOVERY_CACHE_MS) {
      return cached.config;
    }

    const secret =
      options.purpose === 'exchange'
        ? await this.clientSecretFor(settings)
        : (settings.clientSecret ?? '');
    const config =
      settings.endpoints === undefined
        ? await client.discovery(new URL(this.issuerOf(settings)), settings.clientId, secret)
        : new client.Configuration(
            {
              // A hand-written metadata document for a server that does not
              // publish a usable one. `issuer` is required by the type and by
              // the issuer-identification check; the endpoints are the row's.
              issuer: new URL(settings.endpoints.authorization).origin,
              authorization_endpoint: settings.endpoints.authorization,
              token_endpoint: settings.endpoints.token,
            },
            settings.clientId,
            secret,
          );

    if (options.purpose === 'exchange') {
      this.discovered.set(settings.provider, { at: Date.now(), config });
    }
    return config;
  }

  private issuerOf(settings: ResolvedOauthProvider): string {
    if (settings.issuerUrl === undefined) {
      throw new OauthRejectedError(
        'provider_disabled',
        'That sign-in method is not configured correctly.',
      );
    }
    return settings.issuerUrl;
  }

  /** Apple's is minted per exchange; the other two are the environment's. */
  private async clientSecretFor(settings: ResolvedOauthProvider): Promise<string> {
    if (settings.provider !== 'apple') return settings.clientSecret ?? '';

    const credentials = this.providers.appleCredentials();
    if (credentials === undefined) {
      throw new OauthRejectedError('provider_disabled', 'That sign-in method is not available.');
    }
    return mintAppleClientSecret(
      { teamId: credentials.teamId, keyId: credentials.keyId, clientId: settings.clientId },
      await this.signingKey(credentials),
    );
  }

  private async signingKey(credentials: AppleCredentials): Promise<CryptoKey> {
    this.appleKey ??= loadAppleSigningKey(credentials.privateKeyPath);
    return this.appleKey;
  }

  /**
   * Facebook's identity, from the Graph API.
   *
   * Its authorization-code flow issues an access token and no ID token, so
   * there are no claims to read. `fetchProtectedResource` is used rather than a
   * bare `fetch` so the request goes through the same configured client — one
   * place that knows about timeouts and the custom fetch, rather than two.
   */
  private async facebookIdentity(
    config: client.Configuration,
    settings: ResolvedOauthProvider,
    accessToken: string,
  ): Promise<OidcIdentity> {
    const userinfo = settings.endpoints?.userinfo;
    if (userinfo === undefined) {
      throw new OauthRejectedError(
        'provider_disabled',
        'That sign-in method is not configured correctly.',
      );
    }

    const response = await client.fetchProtectedResource(
      config,
      accessToken,
      new URL(userinfo),
      'GET',
    );
    if (!response.ok) {
      throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
    }

    const profile = (await response.json()) as FacebookProfile;
    const subject = typeof profile.id === 'string' ? profile.id : undefined;
    if (subject === undefined) {
      throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
    }

    const email = typeof profile.email === 'string' ? profile.email : null;
    return {
      provider: 'facebook',
      subject,
      email,
      // See the header: Facebook publishes no `email_verified`, and only ever
      // returns an address it has confirmed.
      emailVerified: email !== null,
      displayName: typeof profile.name === 'string' ? profile.name : null,
    };
  }
}

/**
 * Read an identity out of an ID token's claims.
 *
 * Exported so the unit tests can drive the claim-shape cases — Apple's string
 * `"true"`, a missing address, a missing name — without a provider.
 */
export function identityFromClaims(
  provider: OauthProvider,
  claims: Record<string, unknown> | undefined,
): OidcIdentity {
  if (claims === undefined || typeof claims['sub'] !== 'string') {
    throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
  }

  const email = typeof claims['email'] === 'string' ? claims['email'] : null;
  const verified = claims['email_verified'];

  return {
    provider,
    subject: claims['sub'],
    email,
    // Apple sends this as a boolean or as the string "true"; both are in the
    // wild, and reading only the boolean would treat every Apple account as
    // unverified — which under the linking rules refuses every Apple sign-in
    // whose address already has a JEIGER account.
    emailVerified: email !== null && (verified === true || verified === 'true'),
    displayName: typeof claims['name'] === 'string' ? claims['name'] : null,
  };
}
