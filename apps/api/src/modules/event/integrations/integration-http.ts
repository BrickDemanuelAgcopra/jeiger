/**
 * The HTTP both integrations speak: the OAuth 2.0 token endpoint and a JSON REST
 * API behind a bearer token (`EVT-8`, `EVT-9`).
 *
 * One narrow `fetch` port, injected, so a unit test supplies a few lines of fake
 * rather than intercepting the network — the `SiteVerifyCaptchaProvider`
 * arrangement. **Every call is bounded** by `INTEGRATION_TIMEOUT_MS`, and **no
 * provider response body is ever put in an error message**: a token endpoint's
 * error body can echo the code or the client id, and error messages end up in
 * logs and in `last_error`.
 *
 * ## The token endpoint (RFC 6749 §4.1.3, §6; RFC 7636)
 *
 * Zoom authenticates the client with HTTP Basic (its OAuth guide); Google takes
 * `client_id` and `client_secret` in the form body (its web-server guide). Both
 * accept PKCE (`code_verifier`). A refresh may or may not return a new refresh
 * token — Zoom always rotates it, Google usually does not — so the caller keeps
 * the old one when none comes back.
 */

import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import type { ResolvedIntegrationProvider } from './integration-provider.registry.js';

export const INTEGRATION_TIMEOUT_MS = 10_000;

/** The slice of `fetch` the integrations use. */
export type IntegrationFetch = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string | URLSearchParams;
    signal: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const INTEGRATION_FETCH = Symbol.for('jeiger:event:integration-fetch');

/** A provider call failed. `status` is the HTTP status, or 0 for a network failure. */
export class IntegrationHttpError extends Error {
  constructor(
    readonly status: number,
    readonly operation: string,
  ) {
    super(`${operation} failed with ${status === 0 ? 'a network error' : `HTTP ${status}`}`);
    this.name = 'IntegrationHttpError';
  }

  /** The token was refused: the connection needs to be made again. */
  get isAuthorizationFailure(): boolean {
    return this.status === 400 || this.status === 401 || this.status === 403;
  }
}

export interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAt: Date | null;
  readonly scopes: string[];
}

/** RFC 7636 S256: a 256-bit verifier and its challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

@Injectable()
export class IntegrationHttp {
  constructor(@Inject(INTEGRATION_FETCH) private readonly fetchImpl: IntegrationFetch) {}

  async exchangeCode(
    provider: ResolvedIntegrationProvider,
    code: string,
    codeVerifier: string,
    now: Date = new Date(),
  ): Promise<TokenSet> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: provider.redirectUri,
      code_verifier: codeVerifier,
    });
    return this.token(provider, body, 'token exchange', now);
  }

  async refresh(
    provider: ResolvedIntegrationProvider,
    refreshToken: string,
    now: Date = new Date(),
  ): Promise<TokenSet> {
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken });
    return this.token(provider, body, 'token refresh', now);
  }

  /** Best effort: a revocation that fails leaves a token that expires on its own. */
  async revoke(provider: ResolvedIntegrationProvider, token: string): Promise<boolean> {
    if (provider.revokeUrl === undefined) return false;
    try {
      const response = await this.fetchImpl(provider.revokeUrl, {
        method: 'POST',
        headers: this.clientHeaders(provider),
        body: this.clientBody(provider, new URLSearchParams({ token })),
        signal: AbortSignal.timeout(INTEGRATION_TIMEOUT_MS),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /** A JSON call against the provider's API. `undefined` for a response with no body (204). */
  async api(
    provider: ResolvedIntegrationProvider,
    accessToken: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    operation: string,
    payload?: unknown,
  ): Promise<unknown> {
    let response: Awaited<ReturnType<IntegrationFetch>>;
    try {
      response = await this.fetchImpl(`${provider.apiBaseUrl.replace(/\/$/u, '')}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json',
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(INTEGRATION_TIMEOUT_MS),
      });
    } catch {
      throw new IntegrationHttpError(0, operation);
    }
    if (!response.ok) throw new IntegrationHttpError(response.status, operation);
    if (response.status === 204) return undefined;
    try {
      return await response.json();
    } catch {
      return undefined;
    }
  }

  private async token(
    provider: ResolvedIntegrationProvider,
    body: URLSearchParams,
    operation: string,
    now: Date,
  ): Promise<TokenSet> {
    let response: Awaited<ReturnType<IntegrationFetch>>;
    try {
      response = await this.fetchImpl(provider.tokenUrl, {
        method: 'POST',
        headers: this.clientHeaders(provider),
        body: this.clientBody(provider, body),
        signal: AbortSignal.timeout(INTEGRATION_TIMEOUT_MS),
      });
    } catch {
      throw new IntegrationHttpError(0, operation);
    }
    if (!response.ok) throw new IntegrationHttpError(response.status, operation);

    const payload = (await response.json()) as Record<string, unknown>;
    const accessToken = payload['access_token'];
    if (typeof accessToken !== 'string' || accessToken.length === 0) {
      throw new IntegrationHttpError(502, operation);
    }
    const expiresIn = payload['expires_in'];
    const refreshToken = payload['refresh_token'];
    const scope = payload['scope'];
    return {
      accessToken,
      refreshToken:
        typeof refreshToken === 'string' && refreshToken.length > 0 ? refreshToken : null,
      expiresAt:
        typeof expiresIn === 'number' && Number.isFinite(expiresIn)
          ? new Date(now.getTime() + expiresIn * 1_000)
          : null,
      scopes:
        typeof scope === 'string' ? scope.split(/[\s,]+/u).filter((entry) => entry.length > 0) : [],
    };
  }

  /** Zoom: HTTP Basic client authentication. */
  private clientHeaders(provider: ResolvedIntegrationProvider): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    };
    if (provider.provider === 'zoom') {
      headers['authorization'] =
        `Basic ${Buffer.from(`${provider.clientId}:${provider.clientSecret}`).toString('base64')}`;
    }
    return headers;
  }

  /** Google: client credentials in the form body. */
  private clientBody(
    provider: ResolvedIntegrationProvider,
    body: URLSearchParams,
  ): URLSearchParams {
    if (provider.provider === 'google_calendar') {
      body.set('client_id', provider.clientId);
      body.set('client_secret', provider.clientSecret);
    }
    return body;
  }
}
