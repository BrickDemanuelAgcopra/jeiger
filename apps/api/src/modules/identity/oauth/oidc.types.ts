/**
 * The port `oauth.service.ts` talks to, and nothing about `openid-client` in
 * it (`AUTH-1`).
 *
 * The linking rules are the part of social login that has to be right —
 * "an unverified provider address must not adopt an existing account" is an
 * account-takeover boundary — and they should be testable without a network, a
 * discovery document or a signing key. So the protocol lives behind two
 * methods, `OpenIdClientAdapter` implements them with `openid-client`, and
 * `oauth.test.ts` supplies a fake that returns whatever a provider might
 * assert.
 *
 * It is also the seam where the three providers stop being different. Google
 * and Apple are real OpenID Providers with a discovery document; Facebook is a
 * plain OAuth 2.0 server whose identity comes from a Graph API call rather than
 * an ID token. Above this line all three answer the same shape.
 */

import type { OauthProvider } from '@jeiger/contracts';

/** What a client needs to send a browser to a provider, and to get it back. */
export interface OidcAuthorizationRequest {
  readonly authorizationUrl: string;
  /** Opaque handle; the callback presents it and the server looks the rest up. */
  readonly state: string;
  /** Held server-side, never sent to the client. */
  readonly codeVerifier: string;
  /** Bound into the ID token, so a replayed token is detectable. */
  readonly nonce: string;
}

/**
 * Who the provider says this is.
 *
 * `emailVerified` is the field the linking rules turn on, and it is the
 * provider's assertion rather than ours — see `OpenIdClientAdapter` for what
 * each of the three actually sends, and why Facebook's absence of the claim is
 * read the way it is.
 */
export interface OidcIdentity {
  readonly provider: OauthProvider;
  /** The `sub` claim. Opaque, stable, often pairwise. Never shown to a user. */
  readonly subject: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  /** For the first-login display-name capture. Never authoritative. */
  readonly displayName: string | null;
}

/** What the adapter is asked to exchange. */
export interface OidcExchange {
  readonly provider: OauthProvider;
  readonly code: string;
  readonly state: string;
  /** The redirect's `iss` (RFC 9207), exactly as the provider sent it. */
  readonly issuer?: string | undefined;
  readonly codeVerifier: string;
  readonly nonce: string;
  readonly redirectUri: string;
}

export interface OidcClient {
  /** Build the authorization URL, minting PKCE, state and nonce. */
  authorize(input: {
    readonly provider: OauthProvider;
    readonly redirectUri: string;
    /** Put before the random `state`, for whoever receives the redirect to read. */
    readonly statePrefix?: string | undefined;
  }): Promise<OidcAuthorizationRequest>;

  /** Redeem the authorization code and resolve who it belongs to. */
  exchange(input: OidcExchange): Promise<OidcIdentity>;
}

/** One provider's settings, merged from `oauth.providers` and the environment. */
export interface ResolvedOauthProvider {
  readonly provider: OauthProvider;
  readonly clientId: string;
  readonly clientSecret: string | undefined;
  readonly issuerUrl: string | undefined;
  readonly endpoints:
    | { readonly authorization: string; readonly token: string; readonly userinfo?: string }
    | undefined;
  readonly scopes: readonly string[];
  readonly redirectUri: string;
}

/**
 * The DI token for {@link OidcClient}.
 *
 * An interface has no runtime value to inject by, and the alternative — naming
 * `OpenIdClientAdapter` at the call site — would make `oauth.service.ts` depend
 * on the concrete client it exists to be independent of.
 */
export const OIDC_CLIENT = Symbol('jeiger:oidc-client');
