/**
 * Connecting a Zoom or Google Calendar account, and using it later (`EVT-8`,
 * `EVT-9`; feature map §11 "Zoom integration", "Google Calendar").
 *
 * ## The flow
 *
 * 1. `start` — a signed-in person asks to connect. A 256-bit `state` and a PKCE
 *    verifier are held in Redis for ten minutes **against that person's id**, and
 *    the authorization URL is returned for the client to open.
 * 2. The provider redirects the browser to the web callback page, which posts
 *    `code` and `state` to `complete` **with the same session**. The state is
 *    consumed (single use) and must belong to the caller and the provider named:
 *    a callback carrying somebody else's state connects nothing, so nobody can
 *    attach their Zoom account to another JEIGER account.
 * 3. The code is exchanged; the tokens are sealed with `CREDENTIAL_VAULT` and
 *    stored. Reconnecting replaces the row.
 *
 * ## Using a connection
 *
 * `accessToken` returns a token valid for at least `REFRESH_SKEW_MS`, refreshing
 * and storing the rotated pair first when needed. **A refusal from the provider
 * marks the connection `error`** and throws `IntegrationUnavailableError`, so a
 * revoked Zoom app stops being retried every night and a client can show
 * "reconnect". A network failure does not: it is somebody else's outage.
 */

import { randomBytes } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  EVENT_INTEGRATION_PROVIDERS,
  type EventIntegrationProvider,
  type IntegrationConnectionView,
} from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import { EventRejectedError } from '../event-errors.js';
import { IntegrationConnectionStore } from './integration-connection.store.js';
import {
  IntegrationHttp,
  IntegrationHttpError,
  pkcePair,
  type TokenSet,
} from './integration-http.js';
import {
  IntegrationProviderRegistry,
  type ResolvedIntegrationProvider,
} from './integration-provider.registry.js';

/** How long a connection attempt may take: a protocol bound, like `OAUTH_STATE_TTL_SECONDS`. */
export const INTEGRATION_STATE_TTL_SECONDS = 600;
const STATE_PREFIX = 'event:integration:state:v1';
/** A token this close to expiry is refreshed before use. */
export const REFRESH_SKEW_MS = 60_000;

interface StateRecord {
  readonly userId: string;
  readonly provider: EventIntegrationProvider;
  readonly codeVerifier: string;
  readonly startedAt: number;
}

/** No usable connection: not connected, not available, or refused by the provider. */
export class IntegrationUnavailableError extends Error {
  constructor(
    readonly provider: EventIntegrationProvider,
    readonly why: 'not_available' | 'not_connected' | 'reconnect',
  ) {
    super(`The ${provider} connection is ${why.replace('_', ' ')}.`);
    this.name = 'IntegrationUnavailableError';
  }
}

@Injectable()
export class IntegrationConnections {
  private readonly logger = new Logger(IntegrationConnections.name);

  constructor(
    private readonly registry: IntegrationProviderRegistry,
    private readonly store: IntegrationConnectionStore,
    private readonly http: IntegrationHttp,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
    @InjectRedis('cache') private readonly redis: RedisKeyValue,
  ) {}

  /** Every provider, whether it can be connected and whether this person has. */
  async list(userId: string): Promise<IntegrationConnectionView[]> {
    const [rows, available] = await Promise.all([
      this.store.listFor(userId),
      Promise.all(
        EVENT_INTEGRATION_PROVIDERS.map(async (provider) => this.registry.resolve(provider)),
      ),
    ]);
    return EVENT_INTEGRATION_PROVIDERS.map((provider, index) => {
      const row = rows.find((candidate) => candidate.provider === provider);
      return {
        provider,
        available: available[index] !== undefined,
        connected: row !== undefined,
        status: row?.status ?? null,
        connectedAt: row?.createdAt.toISOString() ?? null,
      };
    });
  }

  /** Step 1. */
  async start(
    userId: string,
    provider: EventIntegrationProvider,
    now: Date = new Date(),
  ): Promise<{ authorizationUrl: string; expiresAt: Date }> {
    const resolved = await this.requireProvider(provider);
    const state = randomBytes(32).toString('base64url');
    const { verifier, challenge } = pkcePair();
    const record: StateRecord = {
      userId,
      provider,
      codeVerifier: verifier,
      startedAt: now.getTime(),
    };
    await this.redis.set(
      `${STATE_PREFIX}:${state}`,
      JSON.stringify(record),
      'EX',
      INTEGRATION_STATE_TTL_SECONDS,
    );

    const url = new URL(resolved.authorizationUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', resolved.clientId);
    url.searchParams.set('redirect_uri', resolved.redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    if (resolved.scopes.length > 0) url.searchParams.set('scope', resolved.scopes.join(' '));
    if (provider === 'google_calendar') {
      // A refresh token is only issued for offline access, and only re-issued on consent.
      url.searchParams.set('access_type', 'offline');
      url.searchParams.set('prompt', 'consent');
      url.searchParams.set('include_granted_scopes', 'true');
    }
    return {
      authorizationUrl: url.toString(),
      expiresAt: new Date(now.getTime() + INTEGRATION_STATE_TTL_SECONDS * 1_000),
    };
  }

  /** Steps 2 and 3. */
  async complete(
    userId: string,
    provider: EventIntegrationProvider,
    code: string,
    state: string,
    now: Date = new Date(),
  ): Promise<IntegrationConnectionView> {
    const key = `${STATE_PREFIX}:${state}`;
    const raw = await this.redis.get(key);
    // Consumed before anything else is checked, so a state is spent by any attempt.
    if (raw !== null) await this.redis.del(key);
    const record = parseState(raw);
    if (record?.userId !== userId || record.provider !== provider) {
      throw new EventRejectedError(
        'invalid',
        'That connection has expired or was not started here. Start again.',
        { field: 'state' },
      );
    }

    const resolved = await this.requireProvider(provider);
    let tokens: TokenSet;
    try {
      tokens = await this.http.exchangeCode(resolved, code, record.codeVerifier, now);
    } catch (error) {
      if (error instanceof IntegrationHttpError) {
        throw new EventRejectedError(
          'invalid',
          `The ${label(provider)} connection was refused. Start again.`,
          {
            field: 'code',
          },
        );
      }
      throw error;
    }
    if (provider === 'google_calendar' && tokens.refreshToken === null) {
      // Without offline access every sync after the first hour would fail.
      throw new EventRejectedError(
        'invalid',
        'Google did not grant offline access to your calendar. Start again and allow it.',
        { field: 'code' },
      );
    }

    await this.store.upsert(userId, provider, this.seal(tokens));
    const view = (await this.list(userId)).find((entry) => entry.provider === provider);
    /* c8 ignore next -- `list` covers every provider */
    if (view === undefined) throw new Error(`no view for ${provider}`);
    return view;
  }

  /** Remove a connection; the tokens are revoked at the provider on a best-effort basis. */
  async disconnect(userId: string, provider: EventIntegrationProvider): Promise<boolean> {
    const row = await this.store.find(userId, provider);
    if (row === undefined) return false;
    const resolved = await this.registry.resolve(provider);
    if (resolved !== undefined) {
      try {
        const token =
          row.refreshTokenEncrypted === null
            ? this.vault.open(
                'event_integration_connections.access_token',
                row.accessTokenEncrypted,
              )
            : this.vault.open(
                'event_integration_connections.refresh_token',
                row.refreshTokenEncrypted,
              );
        await this.http.revoke(resolved, token);
      } catch (error) {
        this.logger.warn(
          `could not revoke a ${provider} connection: ${error instanceof Error ? error.name : 'unknown'}`,
        );
      }
    }
    return this.store.delete(userId, provider);
  }

  /**
   * A usable access token and the provider it is for.
   *
   * @throws IntegrationUnavailableError when there is none to be had.
   */
  async accessToken(
    userId: string,
    provider: EventIntegrationProvider,
    now: Date = new Date(),
  ): Promise<{ token: string; provider: ResolvedIntegrationProvider }> {
    const resolved = await this.registry.resolve(provider);
    if (resolved === undefined) throw new IntegrationUnavailableError(provider, 'not_available');
    const row = await this.store.find(userId, provider);
    if (row === undefined) throw new IntegrationUnavailableError(provider, 'not_connected');
    if (row.status === 'error') throw new IntegrationUnavailableError(provider, 'reconnect');

    const fresh =
      row.accessExpiresAt === null ||
      row.accessExpiresAt.getTime() - REFRESH_SKEW_MS > now.getTime();
    if (fresh) {
      return {
        token: this.vault.open(
          'event_integration_connections.access_token',
          row.accessTokenEncrypted,
        ),
        provider: resolved,
      };
    }
    if (row.refreshTokenEncrypted === null) {
      await this.store.markError(row.id, 'expired');
      throw new IntegrationUnavailableError(provider, 'reconnect');
    }

    try {
      const tokens = await this.http.refresh(
        resolved,
        this.vault.open('event_integration_connections.refresh_token', row.refreshTokenEncrypted),
        now,
      );
      await this.store.storeRefreshed(row.id, this.seal(tokens));
      return { token: tokens.accessToken, provider: resolved };
    } catch (error) {
      if (error instanceof IntegrationHttpError && error.isAuthorizationFailure) {
        await this.store.markError(row.id, `refresh-http-${error.status}`);
        throw new IntegrationUnavailableError(provider, 'reconnect');
      }
      throw error;
    }
  }

  /** The provider refused a token the connection believed valid: stop using it. */
  async markRefused(
    userId: string,
    provider: EventIntegrationProvider,
    status: number,
  ): Promise<void> {
    const row = await this.store.find(userId, provider);
    if (row !== undefined) await this.store.markError(row.id, `api-http-${status}`);
  }

  private seal(tokens: TokenSet) {
    return {
      accessTokenEncrypted: this.vault.seal(
        'event_integration_connections.access_token',
        tokens.accessToken,
      ),
      refreshTokenEncrypted:
        tokens.refreshToken === null
          ? null
          : this.vault.seal('event_integration_connections.refresh_token', tokens.refreshToken),
      accessExpiresAt: tokens.expiresAt,
      scopes: tokens.scopes,
    };
  }

  private async requireProvider(
    provider: EventIntegrationProvider,
  ): Promise<ResolvedIntegrationProvider> {
    const resolved = await this.registry.resolve(provider);
    if (resolved === undefined) {
      throw new EventRejectedError(
        'integration_unavailable',
        `${label(provider)} is not available.`,
        {
          provider,
        },
      );
    }
    return resolved;
  }
}

function parseState(raw: string | null): StateRecord | undefined {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as StateRecord;
  } catch {
    return undefined;
  }
}

function label(provider: EventIntegrationProvider): string {
  return provider === 'zoom' ? 'Zoom' : 'Google Calendar';
}
