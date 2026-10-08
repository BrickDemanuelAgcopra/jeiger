/**
 * The brands' refusals, rows and the ports they depend on (TASK-107a).
 */

import type { BrandDomainState, BrandRejection, BrandState } from '@jeiger/contracts';

import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';

/** A refusal the controllers map to a status (`brands.http.ts`). */
export class BrandRejectedError extends Error {
  constructor(
    readonly reason: BrandRejection,
    message: string,
    /** For `invalid`: which part of the value its schema refused. */
    readonly fieldErrors: readonly { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'BrandRejectedError';
  }
}

export interface BrandRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly state: BrandState;
  readonly stateReason: string | null;
  readonly operatorPartnerId: string;
  readonly defaultCountry: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface BrandDomainRow {
  readonly id: string;
  readonly brandId: string;
  readonly hostname: string;
  readonly state: BrandDomainState;
  readonly token: string;
  readonly verifiedAt: Date | null;
  readonly createdAt: Date;
}

/**
 * A DNS TXT lookup: each record as the strings it is made of. Rejects with an
 * `ENOTFOUND`/`ENODATA`-coded error when the name has none — the shape of
 * `node:dns/promises`' `resolveTxt`.
 */
export interface DomainTxtResolver {
  resolveTxt(name: string): Promise<string[][]>;
}

export const DOMAIN_TXT_RESOLVER = Symbol.for('jeiger:monetization:domain-txt-resolver');

/** The `cache` Redis role, as the brand directory uses it. */
export type BrandsRedis = RedisKeyValue;
