/**
 * Design with Canva (TASK-177 · `EVT-18`; PRD §12 q1269, q1286; PDD §8.13).
 *
 * ## Connecting
 *
 * 1. `connect` — a signed-in person asks to connect. A 256-bit `state` and a
 *    PKCE verifier (S256) are held in Redis for an hour **against that
 *    person's id and session**, with the event to come back to, and Canva's
 *    authorization URL is returned.
 * 2. Canva redirects the browser to the web's `/api/canva/callback`, which
 *    forwards `code` and `state` here **with the same session**. The state is
 *    consumed before anything is checked, and only the one caller whose delete
 *    removed it may use it (single use, even for two callbacks at once). It
 *    must be the caller's, from the same session: anybody else's connects
 *    nothing.
 * 3. `api-core` exchanges the code — the only process holding
 *    `CANVA_CLIENT_SECRET` — and seals both tokens with `CREDENTIAL_VAULT`.
 *
 * Canva is **available** only when the flag `canva` is on, `canva.client_id`
 * is set, the secret is deployed, the derived redirect URI is one of
 * `canva.redirect_uris`, and the configured Canva URLs pass `allowedUrl`.
 *
 * ## Refresh rotation
 *
 * Canva answers every refresh with a new refresh token and **each refresh
 * token works once**. Two requests refreshing the same connection at once
 * would spend it twice, and the second would fail. So a refresh runs inside a
 * transaction holding the connection's row lock (`FOR UPDATE`): the second
 * request waits, re-reads, finds a fresh access token and uses it. The new
 * pair is stored in the same transaction. A refused refresh marks the
 * connection `reconnect`.
 *
 * ## Designs and imports
 *
 * One design per (person, event), opened at 1080×1080 and reopened later
 * through `GET /v1/designs/{id}` for a fresh edit URL. Importing exports it as
 * a PNG, waits for the job, downloads it **server-side** from an allow-listed
 * host with a size cap, and hands the file to `MediaService.ingest` as an
 * image of the event — so it meets every MED-* check a picked file does. The
 * web then makes it the event's cover (`cover_media_id`) through the event's
 * own `PATCH`, as it does for an uploaded cover; this module never writes the
 * event. Both need the caller to manage the event's media (an editor).
 */

import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { CanvaCallbackResult, CanvaConnectStart, CanvaStatus } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { EnvService } from '../../../env/env.service.js';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import type { Principal } from '../../identity/identity.types.js';
import type { MediaRow } from '../media/entities/media.entity.js';
import { MediaService } from '../media/media.service.js';
import { MediaOwnerRegistry } from '../media/owners/media-owner.registry.js';
import { CanvaConnectionRow, CanvaDesignRow } from './canva.entities.js';
import {
  allowedUrl,
  CANVA_SCOPES,
  CanvaDownloadError,
  CanvaHttp,
  CanvaHttpError,
  pkcePair,
  type CanvaClient,
  type CanvaTokens,
} from './canva-http.js';

/**
 * How long a started connection may wait at Canva: an hour, because somebody
 * may be signing up for Canva, confirming an email or setting up two-step
 * sign-in first. Ten minutes refused the owner's own 20-minute walk on prod
 * (TASK-234, 2026-11-09). Still single-use and bound to the account and session.
 */
export const CANVA_STATE_TTL_SECONDS = 3_600;
const STATE_PREFIX = 'canva:state:v1';
/** An access token this close to expiry is refreshed before use. */
export const CANVA_REFRESH_SKEW_MS = 60_000;
/** How often an import asks whether the export job has finished. */
export const CANVA_EXPORT_POLL_MS = 1_000;
/** The web path Canva redirects back to (registered at Canva, q1269). */
export const CANVA_CALLBACK_PATH = '/api/canva/callback';
const DESIGN_TITLE = 'JEIGER event poster';

const CANVA_API_HOSTS = ['api.canva.com'];
const CANVA_AUTHORIZE_HOSTS = ['www.canva.com'];
const CANVA_EDIT_HOSTS = ['.canva.com'];

export type CanvaRejection =
  | 'unavailable'
  | 'not_connected'
  | 'reconnect'
  | 'invalid_state'
  | 'refused'
  | 'forbidden'
  | 'no_design'
  | 'export_failed'
  | 'export_pending'
  | 'upstream';

export class CanvaRejectedError extends Error {
  constructor(
    readonly reason: CanvaRejection,
    message: string,
  ) {
    super(message);
    this.name = 'CanvaRejectedError';
  }
}

interface StateRecord {
  readonly userId: string;
  readonly sessionId: string;
  readonly codeVerifier: string;
  readonly eventId: string | null;
}

export interface CanvaExportSection {
  readonly connection: {
    status: string;
    scopes: string[];
    connectedAt: string;
    displayName: string | null;
  } | null;
  readonly designs: {
    eventId: string;
    canvaDesignId: string;
    createdAt: string;
    importedAt: string | null;
  }[];
}

export interface ResolvedCanva {
  readonly client: CanvaClient;
  readonly authorizeUrl: string;
  readonly redirectUri: string;
}

@Injectable()
export class CanvaService {
  private readonly logger = new Logger(CanvaService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly http: CanvaHttp,
    private readonly config: ConfigStore,
    private readonly env: EnvService,
    private readonly flags: FlagsService,
    private readonly owners: MediaOwnerRegistry,
    private readonly media: MediaService,
    @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
    @InjectRedis('cache') private readonly redis: RedisKeyValue,
  ) {}

  /**
   * Everything needed to talk to Canva, or `undefined` when it is unavailable.
   *
   * The flag is read for the caller, so a `beta` cohort reaches exactly the
   * people in it: while Canva reviews the app only its team can connect, and
   * the owner turns it on for themselves alone (PRD §12 q1269, 2026-10-31).
   */
  async resolve(userId: string): Promise<ResolvedCanva | undefined> {
    if (!(await this.flags.isOn('canva', { userId }))) return undefined;
    const [clientId, redirectUris, authorizeUrl, apiBaseUrl, webBase] = await Promise.all([
      this.config.get('canva.client_id'),
      this.config.get('canva.redirect_uris'),
      this.config.get('canva.authorize_url'),
      this.config.get('canva.api_base_url'),
      this.config.get('notification.web_base_url'),
    ]);
    const clientSecret = this.env.optional('CANVA_CLIENT_SECRET');
    if (clientId.length === 0 || clientSecret === undefined || clientSecret.length === 0) {
      return undefined;
    }
    const redirectUri = new URL(CANVA_CALLBACK_PATH, webBase).toString();
    if (!redirectUris.includes(redirectUri)) {
      this.logger.error(`${redirectUri} is not in canva.redirect_uris; Canva is unavailable.`);
      return undefined;
    }
    const production = this.production();
    if (
      allowedUrl(authorizeUrl, CANVA_AUTHORIZE_HOSTS, production) === undefined ||
      allowedUrl(apiBaseUrl, CANVA_API_HOSTS, production) === undefined
    ) {
      this.logger.error('canva.authorize_url or canva.api_base_url is not Canva; it is off.');
      return undefined;
    }
    return { client: { clientId, clientSecret, apiBaseUrl }, authorizeUrl, redirectUri };
  }

  async status(userId: string): Promise<CanvaStatus> {
    const [resolved, row] = await Promise.all([this.resolve(userId), this.find(userId)]);
    return {
      available: resolved !== undefined,
      connected: row !== undefined,
      status: row?.status ?? null,
      displayName: row?.displayName ?? null,
    };
  }

  /** Step 1. */
  async connect(
    principal: Principal,
    eventId: string | null,
    now: Date = new Date(),
  ): Promise<CanvaConnectStart> {
    const resolved = await this.require(principal.id);
    const state = randomBytes(32).toString('base64url');
    const { verifier, challenge } = pkcePair();
    const record: StateRecord = {
      userId: principal.id,
      sessionId: principal.sessionId,
      codeVerifier: verifier,
      eventId,
    };
    await this.redis.set(
      `${STATE_PREFIX}:${state}`,
      JSON.stringify(record),
      'EX',
      CANVA_STATE_TTL_SECONDS,
    );
    const url = new URL(resolved.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', resolved.client.clientId);
    url.searchParams.set('redirect_uri', resolved.redirectUri);
    url.searchParams.set('scope', CANVA_SCOPES.join(' '));
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return {
      authorizationUrl: url.toString(),
      expiresAt: new Date(now.getTime() + CANVA_STATE_TTL_SECONDS * 1_000).toISOString(),
    };
  }

  /** Steps 2 and 3. */
  async complete(
    principal: Principal,
    code: string,
    state: string,
    now: Date = new Date(),
  ): Promise<CanvaCallbackResult> {
    const key = `${STATE_PREFIX}:${state}`;
    const raw = await this.redis.get(key);
    // Consumed before anything else is checked, so a state is spent by any
    // attempt; and only the caller whose delete removed it goes on, so two
    // callbacks racing with one state cannot both use it.
    const won = raw !== null && (await this.redis.del(key)) === 1;
    const record = won ? parseState(raw) : undefined;
    if (record?.userId !== principal.id || record.sessionId !== principal.sessionId) {
      throw new CanvaRejectedError(
        'invalid_state',
        'That Canva connection has expired or was not started here. Start again.',
      );
    }
    const resolved = await this.require(principal.id);
    let tokens: CanvaTokens;
    try {
      tokens = await this.http.exchangeCode(
        resolved.client,
        code,
        record.codeVerifier,
        resolved.redirectUri,
        now,
      );
    } catch (error) {
      if (error instanceof CanvaHttpError) {
        throw new CanvaRejectedError('refused', 'Canva refused the connection. Start again.');
      }
      throw error;
    }
    await this.dataSource.manager.query(
      `INSERT INTO canva_connections
         (user_id, access_token_encrypted, refresh_token_encrypted, access_expires_at, scopes,
          status, last_error)
       VALUES ($1, $2, $3, $4, $5, 'connected', NULL)
       ON CONFLICT (user_id) DO UPDATE
         SET access_token_encrypted = EXCLUDED.access_token_encrypted,
             refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
             access_expires_at = EXCLUDED.access_expires_at,
             scopes = EXCLUDED.scopes,
             status = 'connected',
             last_error = NULL,
             updated_at = now()`,
      [principal.id, ...this.sealed(tokens)],
    );
    await this.recordProfile(principal.id, resolved.client, tokens.accessToken);
    return { eventId: record.eventId };
  }

  /**
   * Keep the connected account's display name, so the form can say who is
   * connected (Canva's experience guidelines). Best effort: a profile Canva
   * does not answer leaves the name empty and the connection working.
   */
  private async recordProfile(userId: string, client: CanvaClient, token: string): Promise<void> {
    let displayName: string | null;
    try {
      ({ displayName } = await this.http.getProfile(client, token));
    } catch (error) {
      this.logger.warn(
        `could not read the Canva profile: ${error instanceof CanvaHttpError ? error.status : 'unknown'}`,
      );
      return;
    }
    await this.dataSource.manager.update(CanvaConnectionRow, { userId }, { displayName });
  }

  /** Remove the connection; the refresh token is revoked at Canva, best effort. */
  async disconnect(userId: string): Promise<boolean> {
    const row = await this.find(userId);
    if (row === undefined) return false;
    await this.revoke(row);
    const result = await this.dataSource.manager.delete(CanvaConnectionRow, { userId });
    return (result.affected ?? 0) > 0;
  }

  /** Open this event's design in Canva: created the first time, reopened after. */
  async openDesign(principal: Principal, eventId: string): Promise<{ editUrl: string }> {
    await this.requireEditor(principal, eventId);
    const resolved = await this.require(principal.id);
    const existing = await this.dataSource.manager.findOne(CanvaDesignRow, {
      where: { userId: principal.id, eventId },
    });
    const design = await this.withToken(principal.id, resolved, async (token) => {
      if (existing !== null) {
        try {
          return await this.http.getDesign(resolved.client, token, existing.canvaDesignId);
        } catch (error) {
          // Deleted in Canva: start a new one rather than strand the host.
          if (!(error instanceof CanvaHttpError && error.status === 404)) throw error;
        }
      }
      return this.http.createDesign(resolved.client, token, DESIGN_TITLE);
    });
    if (existing === null || existing.canvaDesignId !== design.id) {
      await this.dataSource.manager.query(
        `INSERT INTO canva_designs (user_id, event_id, canva_design_id) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, event_id) DO UPDATE
           SET canva_design_id = EXCLUDED.canva_design_id, imported_at = NULL`,
        [principal.id, eventId, design.id],
      );
    }
    const editUrl = allowedUrl(design.editUrl, CANVA_EDIT_HOSTS, this.production());
    if (editUrl === undefined) throw new CanvaHttpError(502, 'design edit url');
    return { editUrl: editUrl.toString() };
  }

  /** Bring this event's design back as a `poster` upload. */
  async importDesign(
    principal: Principal,
    eventId: string,
    now: () => number = Date.now,
  ): Promise<MediaRow> {
    await this.requireEditor(principal, eventId);
    const resolved = await this.require(principal.id);
    const design = await this.dataSource.manager.findOne(CanvaDesignRow, {
      where: { userId: principal.id, eventId },
    });
    if (design === null) {
      throw new CanvaRejectedError('no_design', 'Open Canva and make a design first.');
    }
    const [hosts, maxBytes, waitSeconds] = await Promise.all([
      this.config.get('canva.export_hosts'),
      this.config.get('canva.export_max_bytes'),
      this.config.get('canva.export_wait_seconds'),
    ]);

    const source = await this.withToken(principal.id, resolved, async (token) => {
      let job = await this.http.createExport(resolved.client, token, design.canvaDesignId);
      const deadline = now() + waitSeconds * 1_000;
      while (job.status === 'in_progress' && now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop -- polling: each ask waits for the last
        await sleep(CANVA_EXPORT_POLL_MS);
        // oxlint-disable-next-line no-await-in-loop -- polling: each ask waits for the last
        job = await this.http.getExport(resolved.client, token, job.id);
      }
      return job;
    });
    if (source.status === 'in_progress') {
      throw new CanvaRejectedError('export_pending', 'Canva is still preparing it. Try again.');
    }
    const url =
      source.status === 'success' && source.urls[0] !== undefined
        ? allowedUrl(source.urls[0], hosts, this.production())
        : undefined;
    if (url === undefined) {
      throw new CanvaRejectedError('export_failed', 'Canva could not export that design.');
    }

    const path = join(this.scratchDirectory(), `canva-${randomBytes(16).toString('hex')}.png`);
    let size: number;
    try {
      size = await this.http.download(url, path, maxBytes);
    } catch (error) {
      if (error instanceof CanvaDownloadError) {
        throw new CanvaRejectedError(
          'export_failed',
          error.reason === 'too_large'
            ? 'That design is too large to bring back.'
            : 'Canva could not export that design.',
        );
      }
      throw error;
    }
    // `ingest` removes the file whatever happens.
    const row = await this.media.ingest(
      principal,
      { ownerType: 'event', ownerId: eventId },
      { path, size },
    );
    await this.dataSource.manager.update(
      CanvaDesignRow,
      { id: design.id },
      { importedAt: new Date() },
    );
    return row;
  }

  /** Erasure: revoke at Canva (best effort), then delete both tables' rows. */
  async erase(userId: string): Promise<{ connections: number; designs: number }> {
    const row = await this.find(userId);
    if (row !== undefined) await this.revoke(row);
    return this.dataSource.transaction(async (manager) => {
      const connections = await manager.delete(CanvaConnectionRow, { userId });
      const designs = await manager.delete(CanvaDesignRow, { userId });
      return { connections: connections.affected ?? 0, designs: designs.affected ?? 0 };
    });
  }

  /** AUTH-6 export: what is connected and which designs exist — never a token. */
  async exportFor(userId: string): Promise<CanvaExportSection> {
    const [row, designs] = await Promise.all([
      this.find(userId),
      this.dataSource.manager.find(CanvaDesignRow, {
        where: { userId },
        order: { createdAt: 'ASC' },
      }),
    ]);
    return {
      connection:
        row === undefined
          ? null
          : {
              status: row.status,
              scopes: row.scopes,
              connectedAt: row.createdAt.toISOString(),
              displayName: row.displayName,
            },
      designs: designs.map((design) => ({
        eventId: design.eventId,
        canvaDesignId: design.canvaDesignId,
        createdAt: design.createdAt.toISOString(),
        importedAt: design.importedAt?.toISOString() ?? null,
      })),
    };
  }

  /**
   * Run `use` with a usable access token. A 401 from Canva on a token believed
   * valid marks the connection `reconnect`.
   */
  private async withToken<T>(
    userId: string,
    resolved: ResolvedCanva,
    use: (token: string) => Promise<T>,
  ): Promise<T> {
    let tokenInHand = false;
    try {
      const token = await this.accessToken(userId, resolved);
      tokenInHand = true;
      return await use(token);
    } catch (error) {
      if (tokenInHand && error instanceof CanvaHttpError && error.status === 401) {
        await this.markReconnect(userId, 'api-http-401');
        throw new CanvaRejectedError('reconnect', 'Connect Canva again.');
      }
      // A refresh Canva did not answer (429, 5xx, the network) or a call that
      // failed: nothing is marked, the person tries again.
      if (error instanceof CanvaHttpError) {
        throw new CanvaRejectedError('upstream', 'Canva did not answer. Try again.');
      }
      throw error;
    }
  }

  /** A token valid for at least `CANVA_REFRESH_SKEW_MS`, refreshed under the row lock if needed. */
  async accessToken(
    userId: string,
    resolved: ResolvedCanva,
    now: () => Date = () => new Date(),
  ): Promise<string> {
    const fresh = (row: CanvaConnectionRow): boolean =>
      row.accessExpiresAt.getTime() - CANVA_REFRESH_SKEW_MS > now().getTime();

    const row = await this.find(userId);
    if (row === undefined) {
      throw new CanvaRejectedError('not_connected', 'Connect your Canva account first.');
    }
    if (row.status === 'reconnect')
      throw new CanvaRejectedError('reconnect', 'Connect Canva again.');
    if (fresh(row))
      return this.vault.open('canva_connections.access_token', row.accessTokenEncrypted);

    const outcome = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(CanvaConnectionRow, {
        where: { userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (locked === null) return { kind: 'gone' as const };
      if (locked.status === 'reconnect') return { kind: 'reconnect' as const };
      // Another request refreshed while this one waited for the lock.
      if (fresh(locked)) {
        return {
          kind: 'token' as const,
          token: this.vault.open('canva_connections.access_token', locked.accessTokenEncrypted),
        };
      }
      let tokens: CanvaTokens;
      try {
        tokens = await this.http.refresh(
          resolved.client,
          this.vault.open('canva_connections.refresh_token', locked.refreshTokenEncrypted),
          now(),
        );
      } catch (error) {
        if (error instanceof CanvaHttpError && error.isAuthorizationFailure) {
          await manager.update(
            CanvaConnectionRow,
            { id: locked.id },
            { status: 'reconnect', lastError: `refresh-http-${error.status}` },
          );
          return { kind: 'reconnect' as const };
        }
        throw error;
      }
      const [access, refresh, expiresAt, scopes] = this.sealed(tokens);
      await manager.update(
        CanvaConnectionRow,
        { id: locked.id },
        {
          accessTokenEncrypted: access,
          refreshTokenEncrypted: refresh,
          accessExpiresAt: expiresAt,
          ...(scopes.length === 0 ? {} : { scopes }),
          lastError: null,
          updatedAt: new Date(),
        },
      );
      return { kind: 'token' as const, token: tokens.accessToken };
    });
    switch (outcome.kind) {
      case 'token':
        return outcome.token;
      case 'gone':
        throw new CanvaRejectedError('not_connected', 'Connect your Canva account first.');
      case 'reconnect':
        throw new CanvaRejectedError('reconnect', 'Connect Canva again.');
    }
  }

  private async find(userId: string): Promise<CanvaConnectionRow | undefined> {
    return (
      (await this.dataSource.manager.findOne(CanvaConnectionRow, { where: { userId } })) ??
      undefined
    );
  }

  private async markReconnect(userId: string, reason: string): Promise<void> {
    await this.dataSource.manager.update(
      CanvaConnectionRow,
      { userId },
      { status: 'reconnect', lastError: reason },
    );
  }

  private async revoke(row: CanvaConnectionRow): Promise<void> {
    const resolved = await this.resolveForRevoke();
    if (resolved === undefined) return;
    try {
      // Revoking the refresh token ends its whole lineage and the consent.
      await this.http.revoke(
        resolved,
        this.vault.open('canva_connections.refresh_token', row.refreshTokenEncrypted),
      );
    } catch (error) {
      this.logger.warn(
        `could not revoke a Canva connection: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }

  /** Revoking needs the client, not the flag: a connection made before the flag went off. */
  private async resolveForRevoke(): Promise<CanvaClient | undefined> {
    const [clientId, apiBaseUrl] = await Promise.all([
      this.config.get('canva.client_id'),
      this.config.get('canva.api_base_url'),
    ]);
    const clientSecret = this.env.optional('CANVA_CLIENT_SECRET');
    if (clientId.length === 0 || clientSecret === undefined || clientSecret.length === 0) {
      return undefined;
    }
    if (allowedUrl(apiBaseUrl, CANVA_API_HOSTS, this.production()) === undefined) return undefined;
    return { clientId, clientSecret, apiBaseUrl };
  }

  private async require(userId: string): Promise<ResolvedCanva> {
    const resolved = await this.resolve(userId);
    if (resolved === undefined) {
      throw new CanvaRejectedError('unavailable', 'Design with Canva is not available.');
    }
    return resolved;
  }

  private async requireEditor(principal: Principal, eventId: string): Promise<void> {
    if (!(await this.owners.canManage('event', eventId, principal))) {
      throw new CanvaRejectedError('forbidden', 'Only the event’s hosts can design its poster.');
    }
  }

  private sealed(tokens: CanvaTokens): [Buffer, Buffer, Date, string[]] {
    return [
      this.vault.seal('canva_connections.access_token', tokens.accessToken),
      this.vault.seal('canva_connections.refresh_token', tokens.refreshToken),
      tokens.expiresAt,
      tokens.scopes,
    ];
  }

  private production(): boolean {
    return this.env.isProduction;
  }

  private scratchDirectory(): string {
    const configured = this.env.optional('MEDIA_TMP_DIR');
    return configured === undefined || configured.length === 0 ? tmpdir() : configured;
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

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
