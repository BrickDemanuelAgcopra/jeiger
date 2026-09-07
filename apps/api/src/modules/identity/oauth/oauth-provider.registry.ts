/**
 * Which social providers are actually usable, and with what (`AUTH-1`).
 *
 * Two sources, joined here and nowhere else:
 *
 *  - `oauth.providers` — the editable half feature map §1 gives the Super
 *    Admin: on/off, client id, issuer or endpoints, scopes, redirect URI.
 *  - the environment — the secret half, because CLAUDE.md admits no exception
 *    to "no hardcoded secrets: env/`ConfigService` only" and the config table
 *    is admin-readable.
 *
 * **A provider is enabled only when both halves are present.** A row switched
 * on before its credentials are deployed is an ordinary ordering mistake during
 * a rollout, and the honest response is to keep the button off and log it at
 * `error` — not to render a sign-in that fails when pressed. The same argument
 * `CaptchaService` makes about an undeployed secret.
 *
 * **The redirect URI is derived when the row does not state one.** It has to
 * match, character for character, what was registered at the provider's
 * console, which this repository cannot know — so the row can override it, and
 * the default is `<notification.web_base_url>/auth/oauth/<provider>/callback`,
 * the origin every other user-facing link is built against.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { OauthProvider } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { OAUTH_CALLBACK_PATH } from '../identity.constants.js';
import type { ResolvedOauthProvider } from './oidc.types.js';

/** Apple's four values travel together or not at all — see `apple-client-secret.ts`. */
export interface AppleCredentials {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKeyPath: string;
}

@Injectable()
export class OauthProviderRegistry {
  private readonly logger = new Logger(OauthProviderRegistry.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly env: EnvService,
  ) {}

  /**
   * Resolve a provider, or `undefined` when it is off or unusable.
   *
   * `undefined` covers three cases the caller treats identically — the row is
   * disabled, the client id is blank, the secret is not deployed — because from
   * the outside they are one fact: this provider is not available.
   */
  async resolve(provider: OauthProvider): Promise<ResolvedOauthProvider | undefined> {
    const providers = await this.config.get('oauth.providers');
    const settings = providers[provider];

    if (!settings.enabled) return undefined;
    if (settings.clientId.length === 0) {
      this.logger.error(`oauth.providers.${provider} is enabled with no clientId; it is off.`);
      return undefined;
    }

    const secret = this.secretFor(provider);
    if (secret === undefined) {
      this.logger.error(
        `oauth.providers.${provider} is enabled but its credentials are not deployed; it is off.`,
      );
      return undefined;
    }

    return {
      provider,
      clientId: settings.clientId,
      clientSecret: secret,
      issuerUrl: settings.issuerUrl,
      endpoints: settings.endpoints,
      scopes: settings.scopes,
      redirectUri: settings.redirectUri ?? (await this.defaultRedirectUri(provider)),
    };
  }

  /**
   * Apple's signing material, when all four values are present.
   *
   * Separate from `secretFor` because Apple's "secret" is not a string: it is a
   * team id, a key id and a mounted `.p8` that together mint a JWT per request.
   */
  appleCredentials(): AppleCredentials | undefined {
    const teamId = this.env.optional('APPLE_OAUTH_TEAM_ID');
    const keyId = this.env.optional('APPLE_OAUTH_KEY_ID');
    const privateKeyPath = this.env.optional('APPLE_OAUTH_PRIVATE_KEY_PATH');

    if (teamId === undefined || keyId === undefined || privateKeyPath === undefined) {
      return undefined;
    }
    return { teamId, keyId, privateKeyPath };
  }

  /** Every provider a client should offer, resolved in one pass. */
  async enabled(): Promise<OauthProvider[]> {
    const providers = await this.config.get('oauth.providers');
    const names = Object.keys(providers) as OauthProvider[];
    const resolved = await Promise.all(names.map(async (name) => this.resolve(name)));
    return names.filter((_name, index) => resolved[index] !== undefined);
  }

  /**
   * The stand-in secret for a provider whose real one is a minted JWT.
   *
   * Apple's is built per request by `OpenIdClientAdapter`; what this returns for
   * Apple is a presence marker so the "is it deployed" check has one answer for
   * all three providers rather than a branch at every call site.
   */
  private secretFor(provider: OauthProvider): string | undefined {
    switch (provider) {
      case 'google':
        return this.env.optional('GOOGLE_OAUTH_CLIENT_SECRET');
      case 'facebook':
        return this.env.optional('FACEBOOK_OAUTH_CLIENT_SECRET');
      case 'apple':
        return this.appleCredentials() === undefined ? undefined : 'apple:minted-per-request';
    }
  }

  private async defaultRedirectUri(provider: OauthProvider): Promise<string> {
    const base = await this.config.get('notification.web_base_url');
    return new URL(`${OAUTH_CALLBACK_PATH}/${provider}/callback`, base).toString();
  }
}
