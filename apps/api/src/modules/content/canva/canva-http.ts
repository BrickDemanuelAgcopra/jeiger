/**
 * The HTTP Design with Canva speaks (TASK-177 · `EVT-18`; PRD §12 q1286).
 *
 * Every shape here was read from Canva's Connect API reference on 2026-10-24:
 *
 * - **Token** `POST <api>/v1/oauth/token`, form-encoded, the client
 *   authenticated with HTTP Basic (`client_id:client_secret`):
 *   `grant_type=authorization_code` with `code`, `code_verifier` and the
 *   `redirect_uri` the authorization used; `grant_type=refresh_token` with
 *   `refresh_token`. Both answer `access_token`, `refresh_token`,
 *   `expires_in`, `scope`. **Every refresh answers a new refresh token and each
 *   one works once**, so a refresh answer without one is refused here rather
 *   than kept with the spent token.
 * - **Revoke** `POST <api>/v1/oauth/revoke`, Basic, form `token`.
 * - **Designs** `POST <api>/v1/designs` (`design:content:write`) and
 *   `GET <api>/v1/designs/{id}` (`design:meta:read`), both `{ design: { id,
 *   urls: { edit_url } } }`.
 * - **Exports** `POST <api>/v1/exports` and `GET <api>/v1/exports/{id}`
 *   (`design:content:read`), both `{ job: { id, status, urls?, error? } }`.
 *
 * One `fetch` port, injected, so a unit test supplies a fake. **Every call is
 * bounded**, and **no response body is ever put in an error**: a token
 * endpoint's error can echo the code, and errors reach logs and `last_error`.
 *
 * ## Where a URL may point
 *
 * The token endpoint receives the client secret, an export URL is fetched by
 * this server, and an edit URL is handed to a browser — so each is checked
 * with `allowedUrl`: in production, `https` on Canva's own host (or the
 * export hosts the config lists); outside production a loopback address is
 * also accepted, which is how the tests' fake Canva is reached. A config row
 * edited to point elsewhere leaves Canva unavailable instead of sending the
 * secret there.
 */

import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { open, rm } from 'node:fs/promises';

import { Inject, Injectable } from '@nestjs/common';
import { CANVA_DESIGN_PX } from '@jeiger/contracts';

export const CANVA_TIMEOUT_MS = 10_000;
/** A download is larger than a JSON answer. */
export const CANVA_DOWNLOAD_TIMEOUT_MS = 30_000;

/** The slice of `fetch` Canva needs: the global one in production. */
export type CanvaFetch = typeof fetch;
export const CANVA_FETCH = Symbol.for('jeiger:content:canva-fetch');

/**
 * The scopes requested, each with the endpoint that needs it (q1286). Canva's
 * `asset:read` and `asset:write` are not requested: nothing here uploads to
 * the Canva library or reads from it. `profile:read` is, since Canva's review
 * of Version 2 (2026-11-08): its experience guidelines ask an integration to
 * show which Canva account is connected, and the display name is the one
 * detail it can read.
 */
export const CANVA_SCOPE_ENDPOINTS = {
  'design:content:write': ['POST /v1/designs'],
  'design:meta:read': ['GET /v1/designs/{designId}'],
  'design:content:read': ['POST /v1/exports', 'GET /v1/exports/{exportId}'],
  'profile:read': ['GET /v1/users/me/profile'],
} as const;
export const CANVA_SCOPES = Object.keys(
  CANVA_SCOPE_ENDPOINTS,
) as (keyof typeof CANVA_SCOPE_ENDPOINTS)[];

/** A Canva call failed. `status` is the HTTP status, or 0 for a network failure. */
export class CanvaHttpError extends Error {
  constructor(
    readonly status: number,
    readonly operation: string,
  ) {
    super(`${operation} failed with ${status === 0 ? 'a network error' : `HTTP ${status}`}`);
    this.name = 'CanvaHttpError';
  }

  /** The token or grant was refused: the person connects again. */
  get isAuthorizationFailure(): boolean {
    return this.status === 400 || this.status === 401 || this.status === 403;
  }
}

/** A download refused before or while it was read. */
export class CanvaDownloadError extends Error {
  constructor(readonly reason: 'host' | 'status' | 'too_large' | 'network') {
    super(`the Canva export could not be downloaded (${reason})`);
    this.name = 'CanvaDownloadError';
  }
}

export interface CanvaClient {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly apiBaseUrl: string;
}

export interface CanvaTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: Date;
  readonly scopes: string[];
}

export interface CanvaExportJob {
  readonly id: string;
  readonly status: 'in_progress' | 'success' | 'failed';
  readonly urls: string[];
}

/**
 * RFC 7636 S256, as Canva's authentication guide asks: a verifier of 43–128
 * characters from `[A-Za-z0-9-._~]` (64 random bytes → 86 base64url
 * characters) and its SHA-256, base64url-encoded.
 */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(64).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * May this URL be used? `hosts` are exact names, or `.canva.com` for any
 * subdomain and the apex. Outside production a loopback URL is also allowed.
 */
export function allowedUrl(
  raw: string,
  hosts: readonly string[],
  production: boolean,
): URL | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '') return undefined;
  if (!production && LOOPBACK.has(url.hostname) && /^https?:$/u.test(url.protocol)) return url;
  if (url.protocol !== 'https:' || url.port !== '') return undefined;
  const host = url.hostname;
  const matched = hosts.some((allowed) =>
    allowed.startsWith('.')
      ? host === allowed.slice(1) || host.endsWith(allowed)
      : host === allowed,
  );
  return matched ? url : undefined;
}

@Injectable()
export class CanvaHttp {
  constructor(@Inject(CANVA_FETCH) private readonly fetchImpl: CanvaFetch) {}

  async exchangeCode(
    client: CanvaClient,
    code: string,
    codeVerifier: string,
    redirectUri: string,
    now: Date = new Date(),
  ): Promise<CanvaTokens> {
    return this.token(
      client,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      }),
      'token exchange',
      now,
    );
  }

  async refresh(client: CanvaClient, refreshToken: string, now: Date = new Date()) {
    return this.token(
      client,
      new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
      'token refresh',
      now,
    );
  }

  /** Best effort: a revocation that fails leaves tokens that expire or are never used. */
  async revoke(client: CanvaClient, token: string): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${base(client)}/v1/oauth/revoke`, {
        method: 'POST',
        headers: basicHeaders(client),
        body: new URLSearchParams({ token }),
        signal: AbortSignal.timeout(CANVA_TIMEOUT_MS),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async createDesign(
    client: CanvaClient,
    accessToken: string,
    title: string,
  ): Promise<{ id: string; editUrl: string }> {
    const payload = await this.api(client, accessToken, 'POST', '/v1/designs', 'create design', {
      type: 'type_and_asset',
      design_type: { type: 'custom', width: CANVA_DESIGN_PX, height: CANVA_DESIGN_PX },
      title,
    });
    return designOf(payload, 'create design');
  }

  async getDesign(
    client: CanvaClient,
    accessToken: string,
    designId: string,
  ): Promise<{ id: string; editUrl: string }> {
    const payload = await this.api(
      client,
      accessToken,
      'GET',
      `/v1/designs/${encodeURIComponent(designId)}`,
      'get design',
    );
    return designOf(payload, 'get design');
  }

  /** The connected account's display name, to show who is connected; `null` when Canva has none. */
  async getProfile(
    client: CanvaClient,
    accessToken: string,
  ): Promise<{ displayName: string | null }> {
    const payload = await this.api(
      client,
      accessToken,
      'GET',
      '/v1/users/me/profile',
      'get profile',
    );
    const name = (payload as { profile?: { display_name?: unknown } } | null)?.profile
      ?.display_name;
    return {
      displayName:
        typeof name === 'string' && name.trim().length > 0 ? name.trim().slice(0, 200) : null,
    };
  }

  async createExport(
    client: CanvaClient,
    accessToken: string,
    designId: string,
  ): Promise<CanvaExportJob> {
    const payload = await this.api(client, accessToken, 'POST', '/v1/exports', 'create export', {
      design_id: designId,
      // The first page only: the poster is one square image.
      format: { type: 'png', width: CANVA_DESIGN_PX, height: CANVA_DESIGN_PX, pages: [1] },
    });
    return jobOf(payload, 'create export');
  }

  async getExport(
    client: CanvaClient,
    accessToken: string,
    exportId: string,
  ): Promise<CanvaExportJob> {
    const payload = await this.api(
      client,
      accessToken,
      'GET',
      `/v1/exports/${encodeURIComponent(exportId)}`,
      'get export',
    );
    return jobOf(payload, 'get export');
  }

  /**
   * Stream an export to `path`, refusing redirects and anything over
   * `maxBytes` — counted as it arrives, not trusted from `content-length`.
   * The URL must already have passed `allowedUrl`. Returns the size.
   */
  async download(url: URL, path: string, maxBytes: number): Promise<number> {
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(CANVA_DOWNLOAD_TIMEOUT_MS),
      });
    } catch {
      throw new CanvaDownloadError('network');
    }
    if (!response.ok || response.body === null) throw new CanvaDownloadError('status');
    const declared = Number(response.headers.get('content-length') ?? Number.NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body.cancel();
      throw new CanvaDownloadError('too_large');
    }

    const file = await open(path, 'wx', 0o600);
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new CanvaDownloadError('too_large');
        await file.write(chunk);
      }
    } catch (error) {
      await file.close();
      await rm(path, { force: true });
      throw error instanceof CanvaDownloadError ? error : new CanvaDownloadError('network');
    }
    await file.close();
    return size;
  }

  private async api(
    client: CanvaClient,
    accessToken: string,
    method: 'GET' | 'POST',
    path: string,
    operation: string,
    payload?: unknown,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${base(client)}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json',
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(CANVA_TIMEOUT_MS),
      });
    } catch {
      throw new CanvaHttpError(0, operation);
    }
    if (!response.ok) throw new CanvaHttpError(response.status, operation);
    try {
      return await response.json();
    } catch {
      throw new CanvaHttpError(502, operation);
    }
  }

  private async token(
    client: CanvaClient,
    body: URLSearchParams,
    operation: string,
    now: Date,
  ): Promise<CanvaTokens> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${base(client)}/v1/oauth/token`, {
        method: 'POST',
        headers: basicHeaders(client),
        body,
        signal: AbortSignal.timeout(CANVA_TIMEOUT_MS),
      });
    } catch {
      throw new CanvaHttpError(0, operation);
    }
    if (!response.ok) throw new CanvaHttpError(response.status, operation);

    let payload: Record<string, unknown>;
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new CanvaHttpError(502, operation);
    }
    const accessToken = payload['access_token'];
    const refreshToken = payload['refresh_token'];
    const expiresIn = payload['expires_in'];
    const scope = payload['scope'];
    if (
      typeof accessToken !== 'string' ||
      accessToken.length === 0 ||
      // Canva rotates on every grant: an answer without a new one is not usable.
      typeof refreshToken !== 'string' ||
      refreshToken.length === 0 ||
      typeof expiresIn !== 'number' ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0
    ) {
      throw new CanvaHttpError(502, operation);
    }
    return {
      accessToken,
      refreshToken,
      expiresAt: new Date(now.getTime() + expiresIn * 1_000),
      scopes:
        typeof scope === 'string' ? scope.split(/\s+/u).filter((entry) => entry.length > 0) : [],
    };
  }
}

function base(client: CanvaClient): string {
  return client.apiBaseUrl.replace(/\/+$/u, '');
}

function basicHeaders(client: CanvaClient): Record<string, string> {
  return {
    authorization: `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}`,
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
}

function designOf(payload: unknown, operation: string): { id: string; editUrl: string } {
  const design = (payload as { design?: { id?: unknown; urls?: { edit_url?: unknown } } } | null)
    ?.design;
  const id = design?.id;
  const editUrl = design?.urls?.edit_url;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(id) || typeof editUrl !== 'string') {
    throw new CanvaHttpError(502, operation);
  }
  return { id, editUrl };
}

function jobOf(payload: unknown, operation: string): CanvaExportJob {
  const job = (payload as { job?: { id?: unknown; status?: unknown; urls?: unknown } } | null)?.job;
  const status = job?.status;
  if (
    typeof job?.id !== 'string' ||
    (status !== 'in_progress' && status !== 'success' && status !== 'failed')
  ) {
    throw new CanvaHttpError(502, operation);
  }
  const urls = Array.isArray(job.urls)
    ? job.urls.filter((url): url is string => typeof url === 'string')
    : [];
  return { id: job.id, status, urls };
}
