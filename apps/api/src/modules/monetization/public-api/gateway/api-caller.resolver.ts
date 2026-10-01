/**
 * Who is calling the public API, and may they? (P91 · ADR-118 §6.)
 *
 * One credential per request — an API key (`x-jeiger-api-key`, or
 * `Authorization: Bearer jk_…`) or an OAuth access token (`Bearer jat_…`) —
 * resolved to its application and tier in one query, then held to five rules
 * in the order a client can act on them:
 *
 * 1. the credential exists and is live (401 `invalid_credential`);
 * 2. the application is not suspended (403 `suspended`), and has no unpaid
 *    invoice (402 `past_due`, P91b — lifted the moment the last one is paid);
 * 3. a key's address allow-list admits the caller (403 `address_not_allowed`);
 * 4. the application's pinned version is still served (403 `version_retired`);
 * 5. the owner — a business, or (P100h) a Pro Network — may still hold API
 *    access (403 `access_denied`, `can()`'s step under `details.denied`) — asked
 *    per call, cached for a minute, because a plan can lapse while a key sits in
 *    somebody's server.
 *
 * The credential's scopes are narrowed to what the tier sells **now**, so moving
 * an application to a smaller tier takes effect on its next call — and to what
 * its owner may hold at all, so a network's credential never reads `leads`
 * whatever it carries (`apiScopesForOwner`, PRD §12 q922).
 */

import { BlockList, isIP } from 'node:net';

import { Injectable, Logger } from '@nestjs/common';
import {
  API_ACCESS_TOKEN_PREFIX,
  API_KEY_PREFIX,
  apiScopesForOwner,
  looksLikeApiSecret,
  planSellsScope,
} from '@jeiger/contracts';

import { hashBearerToken } from '../../../../common/bearer-token.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { ApiAccessService } from '../access/api-access.service.js';
import { KEY_TOUCH_INTERVAL_MS } from '../public-api.constants.js';
import { PublicApiRejectedError, accessDenied } from '../public-api.errors.js';
import { ownerOf } from '../public-api.owner.js';
import { PublicApiStore } from '../public-api.store.js';
import type { ApiCaller } from '../public-api.types.js';
import { OauthTokenService } from './oauth-token.service.js';

export interface ApiCallerResolution {
  readonly caller: ApiCaller;
  /** The pinned version is announced as deprecated (`api.deprecated_versions`). */
  readonly deprecated: boolean;
}

@Injectable()
export class ApiCallerResolver {
  private readonly logger = new Logger(ApiCallerResolver.name);

  constructor(
    private readonly store: PublicApiStore,
    private readonly tokens: OauthTokenService,
    private readonly access: ApiAccessService,
    private readonly config: ConfigStore,
  ) {}

  async resolve(
    credential: string | undefined,
    address: string | undefined,
    now = new Date(),
  ): Promise<ApiCallerResolution> {
    const caller = heldByOwner(await this.authenticate(credential, address));

    if (caller.application.status !== 'active') {
      throw new PublicApiRejectedError('suspended', 'This application is suspended.', {
        suspendedReason: caller.application.suspendedReason,
      });
    }
    if (caller.application.billingStatus === 'past_due') {
      throw new PublicApiRejectedError(
        'past_due',
        'An invoice for this application is unpaid. Pay it in the developer portal to resume calls.',
      );
    }

    const [supported, deprecatedVersions] = await Promise.all([
      this.config.get('api.supported_versions'),
      this.config.get('api.deprecated_versions'),
    ]);
    if (!supported.includes(caller.application.apiVersion)) {
      throw new PublicApiRejectedError(
        'version_retired',
        `Version ${caller.application.apiVersion} is no longer served.`,
        { supported },
      );
    }

    const owner = ownerOf(caller.application);
    const access = await this.access.cached(owner);
    if (!access.allowed) throw accessDenied(owner.type, access.reason, access.upgradePath);

    if (caller.credential.kind === 'key') this.touch(caller.credential, now);
    return { caller, deprecated: deprecatedVersions.includes(caller.application.apiVersion) };
  }

  private async authenticate(
    credential: string | undefined,
    address: string | undefined,
  ): Promise<ApiCaller> {
    if (credential !== undefined && looksLikeApiSecret(credential, API_KEY_PREFIX)) {
      const found = await this.store.keyByHash(hashBearerToken(credential));
      if (found?.credential.status !== 'active') throw invalidCredential();
      if (!addressAllowed(address, found.credential.allowedCidrs)) {
        throw new PublicApiRejectedError(
          'address_not_allowed',
          'This key may not be used from this address.',
        );
      }
      return {
        application: found.application,
        plan: found.plan,
        scopes: found.credential.scopes.filter((scope) => planSellsScope(found.plan, scope)),
        credential: {
          kind: 'key',
          id: found.credential.id,
          lastUsedAt: found.credential.lastUsedAt,
        },
      };
    }
    if (credential !== undefined && looksLikeApiSecret(credential, API_ACCESS_TOKEN_PREFIX)) {
      const resolved = await this.tokens.resolve(credential);
      if (resolved === null) throw invalidCredential();
      const { join, scopes } = resolved;
      return {
        application: join.application,
        plan: join.plan,
        // The token's scopes, still held by the client and still sold by the tier.
        scopes: scopes.filter(
          (scope) => join.credential.scopes.includes(scope) && planSellsScope(join.plan, scope),
        ),
        credential: { kind: 'oauth', id: join.credential.id },
      };
    }
    throw invalidCredential();
  }

  /** `last_used_at`, at most once per interval — never awaited, never failing the call. */
  private touch(credential: { id: string; lastUsedAt: Date | null }, now: Date): void {
    const before = new Date(now.getTime() - KEY_TOUCH_INTERVAL_MS);
    if (credential.lastUsedAt !== null && credential.lastUsedAt >= before) return;
    this.store.touchKey(credential.id, now, before).catch((error: unknown) => {
      this.logger.warn(
        `could not record the use of key ${credential.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    });
  }
}

/** P100h · the scopes the application's owner may hold at all, whatever the credential carries. */
function heldByOwner(caller: ApiCaller): ApiCaller {
  const holdable = apiScopesForOwner(ownerOf(caller.application).type);
  return { ...caller, scopes: caller.scopes.filter((scope) => holdable.includes(scope)) };
}

function invalidCredential(): PublicApiRejectedError {
  return new PublicApiRejectedError(
    'invalid_credential',
    'Send a live API key in x-jeiger-api-key, or a key or access token as a Bearer credential.',
  );
}

/**
 * An empty list admits everybody; otherwise the caller's address must fall in
 * one of the ranges. An address that cannot be read is **not** admitted by a
 * non-empty list — an allow-list that let "unknown" through would be a list
 * anybody could pass by hiding.
 */
export function addressAllowed(address: string | undefined, cidrs: readonly string[]): boolean {
  if (cidrs.length === 0) return true;
  if (address === undefined) return false;
  const normalised =
    address.startsWith('::ffff:') && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
  const family = isIP(normalised);
  if (family === 0) return false;
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [network, bits] = cidr.split('/');
    const networkFamily = network === undefined ? 0 : isIP(network);
    if (network === undefined || bits === undefined || networkFamily === 0) continue;
    list.addSubnet(network, Number(bits), networkFamily === 4 ? 'ipv4' : 'ipv6');
  }
  return list.check(normalised, family === 4 ? 'ipv4' : 'ipv6');
}
