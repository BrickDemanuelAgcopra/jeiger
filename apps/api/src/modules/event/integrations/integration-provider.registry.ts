/**
 * Which calendar and meeting integrations are usable, and with what (`EVT-8`,
 * `EVT-9`; feature map §11 "Zoom OAuth", "integration mgmt").
 *
 * The `OauthProviderRegistry` arrangement, for a second kind of connection: the
 * editable half is the `integrations.oauth` row, the secret half is the
 * environment (`ZOOM_OAUTH_CLIENT_SECRET`, `GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET`),
 * and **a provider is available only when both are present** — a row switched on
 * before its secret is deployed renders no "Connect" button and logs at `error`.
 *
 * **The redirect URI is derived when the row does not state one**:
 * `<notification.web_base_url>/settings/integrations/<provider>/callback`, the web
 * page that receives the provider's redirect and hands `code` and `state` to
 * `POST /me/integrations/:provider/callback`. The row can override it, because it
 * must match what was registered at the provider's console character for character.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { EventIntegrationProvider, IntegrationOauthProvider } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import { ConfigStore } from '../../config/config-store.service.js';

/** A provider with both halves, ready to use. Never logged, never returned. */
export interface ResolvedIntegrationProvider extends Omit<
  IntegrationOauthProvider,
  'enabled' | 'redirectUri'
> {
  readonly provider: EventIntegrationProvider;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

/** The web path the provider redirects back to. */
export const INTEGRATION_CALLBACK_PATH = '/settings/integrations';

@Injectable()
export class IntegrationProviderRegistry {
  private readonly logger = new Logger(IntegrationProviderRegistry.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly env: EnvService,
  ) {}

  /** The provider, or `undefined` when it is off, has no client id, or has no deployed secret. */
  async resolve(
    provider: EventIntegrationProvider,
  ): Promise<ResolvedIntegrationProvider | undefined> {
    const settings = (await this.config.get('integrations.oauth'))[provider];
    if (!settings.enabled) return undefined;
    if (settings.clientId.length === 0) {
      this.logger.error(`integrations.oauth.${provider} is enabled with no clientId; it is off.`);
      return undefined;
    }
    const clientSecret = this.secretFor(provider);
    if (clientSecret === undefined) {
      this.logger.error(
        `integrations.oauth.${provider} is enabled but its secret is not deployed; it is off.`,
      );
      return undefined;
    }
    const { enabled: _enabled, redirectUri, ...rest } = settings;
    return {
      ...rest,
      provider,
      clientSecret,
      redirectUri: redirectUri ?? (await this.defaultRedirectUri(provider)),
    };
  }

  private secretFor(provider: EventIntegrationProvider): string | undefined {
    switch (provider) {
      case 'zoom':
        return this.env.optional('ZOOM_OAUTH_CLIENT_SECRET');
      case 'google_calendar':
        return this.env.optional('GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET');
    }
  }

  private async defaultRedirectUri(provider: EventIntegrationProvider): Promise<string> {
    const base = await this.config.get('notification.web_base_url');
    return new URL(`${INTEGRATION_CALLBACK_PATH}/${provider}/callback`, base).toString();
  }
}
