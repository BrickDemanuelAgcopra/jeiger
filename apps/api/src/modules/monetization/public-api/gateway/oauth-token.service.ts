/**
 * The client-credentials grant (RFC 6749 §4.4) — `POST /public/oauth/token`.
 *
 * **Client credentials only.** The public API reads public records and a
 * business's own leads, so there is no person whose consent a user-delegation
 * flow would collect (PRD §12 q750). A client proves itself with its id and
 * secret; the answer is an opaque 256-bit access token (`jat_…`), held in Redis
 * under its SHA-256 for `public_api.oauth_token_ttl_seconds` — never in
 * PostgreSQL, because a token is a cache of a decision the client row makes.
 *
 * Revoking the client ends every token at once: resolving a token re-reads the
 * client row, so a live token for a revoked client is an unknown token. Redis
 * unreachable means no token can be issued or read — the grant and every
 * token-authenticated call **fail closed**, and API keys keep working.
 */

import { timingSafeEqual } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
  API_ACCESS_TOKEN_PREFIX,
  API_CLIENT_SECRET_PREFIX,
  PUBLIC_API_SCOPES,
  looksLikeApiSecret,
  planSellsScope,
  type ApiTokenResponse,
  type PublicApiScope,
} from '@jeiger/contracts';
import { z } from 'zod';

import { hashBearerToken, mintPrefixedSecret } from '../../../../common/bearer-token.js';
import { InjectRedis } from '../../../../infra/redis/redis.decorators.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { redisKeys } from '../public-api.constants.js';
import { PublicApiRejectedError } from '../public-api.errors.js';
import { PublicApiStore, type CredentialJoin } from '../public-api.store.js';
import type { ApiOauthClientRow, PublicApiRedis } from '../public-api.types.js';

const TokenRecordSchema = z
  .object({ clientId: z.uuid(), scopes: z.array(z.enum(PUBLIC_API_SCOPES)) })
  .strict();

export interface OauthGrantRequest {
  readonly clientId: string;
  readonly clientSecret: string;
  /** RFC 6749 §3.3: space-delimited; absent means every scope the client holds. */
  readonly scope?: string | undefined;
}

@Injectable()
export class OauthTokenService {
  constructor(
    private readonly store: PublicApiStore,
    private readonly config: ConfigStore,
    @InjectRedis('cache') private readonly redis: PublicApiRedis,
  ) {}

  async grant(request: OauthGrantRequest): Promise<ApiTokenResponse> {
    const found = await this.store.clientByClientId(request.clientId);
    if (
      found === null ||
      !looksLikeApiSecret(request.clientSecret, API_CLIENT_SECRET_PREFIX) ||
      !sameHash(hashBearerToken(request.clientSecret), found.credential.secretHash) ||
      found.credential.status !== 'active'
    ) {
      // One answer for every way this can fail, so the endpoint says nothing
      // about which client ids exist.
      throw invalidClient();
    }
    const held = this.liveScopes(found);
    const asked =
      request.scope === undefined || request.scope.trim() === ''
        ? held
        : request.scope.trim().split(/\s+/u);
    const unknown = asked.filter((scope) => !held.includes(scope as PublicApiScope));
    if (unknown.length > 0) {
      throw new PublicApiRejectedError('scope', 'The client may not ask for those scopes.', {
        scopes: unknown,
      });
    }
    const scopes = [...new Set(asked)] as PublicApiScope[];
    const ttl = await this.config.get('public_api.oauth_token_ttl_seconds');
    const minted = mintPrefixedSecret(API_ACCESS_TOKEN_PREFIX);
    try {
      await this.redis.set(
        redisKeys.token(minted.hash),
        JSON.stringify({ clientId: found.credential.id, scopes }),
        'EX',
        ttl,
      );
    } catch {
      throw new PublicApiRejectedError('unmetered', 'Tokens cannot be issued right now.');
    }
    return {
      access_token: minted.token,
      token_type: 'Bearer',
      expires_in: ttl,
      scope: scopes.join(' '),
    };
  }

  /** The client behind a token, still live — or `null`. Throws only when Redis cannot answer. */
  async resolve(
    token: string,
  ): Promise<{ join: CredentialJoin<ApiOauthClientRow>; scopes: PublicApiScope[] } | null> {
    if (!looksLikeApiSecret(token, API_ACCESS_TOKEN_PREFIX)) return null;
    let raw: string | null;
    try {
      raw = await this.redis.get(redisKeys.token(hashBearerToken(token)));
    } catch {
      throw new PublicApiRejectedError('unmetered', 'Tokens cannot be checked right now.');
    }
    if (raw === null) return null;
    const record = TokenRecordSchema.safeParse(JSON.parse(raw));
    if (!record.success) return null;
    const join = await this.store.clientById(record.data.clientId);
    if (join?.credential.status !== 'active') return null;
    return { join, scopes: record.data.scopes };
  }

  /** The client's scopes the tier still sells. */
  private liveScopes(found: CredentialJoin<ApiOauthClientRow>): PublicApiScope[] {
    return found.credential.scopes.filter((scope) => planSellsScope(found.plan, scope));
  }
}

function invalidClient(): PublicApiRejectedError {
  return new PublicApiRejectedError('invalid_credential', 'The client could not be authenticated.');
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
