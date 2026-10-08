/**
 * Which brands a request can be for, and by which hostnames (TASK-107a ·
 * `MON-4`; ADR-011 §2).
 *
 * Asked on every request while `white_label` is on, so it is **one snapshot**
 * — every active brand and each of its verified hostnames — kept under one
 * Redis key rather than a key per hostname. A key per name would let anybody
 * fill the cache with tombstones by sending made-up `Host` headers; a snapshot
 * has exactly one entry however a request is addressed, and brands are few.
 *
 * Every write to a brand or a domain calls {@link invalidate} after its commit.
 * A failed delete is logged, and {@link SNAPSHOT_TTL_SECONDS} bounds how long a
 * stale snapshot can answer (q1171). A Redis outage falls through to
 * PostgreSQL; a PostgreSQL failure throws, and the middleware answers 503
 * rather than guessing which storefront a request is on.
 */

import { Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import { BrandsStore } from './brands.store.js';
import type { BrandsRedis } from './brands.types.js';

// v2 (TASK-107b): a brand carries its id and operator, so a v1 snapshot is never read back.
export const BRAND_DIRECTORY_CACHE_KEY = 'brands:directory:v2';
export const SNAPSHOT_TTL_SECONDS = 300;

export interface DirectoryBrand {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  /** TASK-107b · the `brand`-kind partner whose `fee_schedule` rows price this brand's movements. */
  readonly operatorPartnerId: string;
}

/** The snapshot, as kept in Redis. */
interface Snapshot {
  readonly brands: Record<string, DirectoryBrand>;
  readonly hosts: Record<string, string>;
}

/** What one request is answered from. */
export class BrandDirectorySnapshot {
  constructor(private readonly snapshot: Snapshot) {}

  /** The active brand this hostname is a verified domain of, or `null`. */
  brandOfHost(hostname: string | undefined): DirectoryBrand | null {
    if (hostname === undefined) return null;
    const slug = Object.hasOwn(this.snapshot.hosts, hostname)
      ? this.snapshot.hosts[hostname]
      : undefined;
    return slug === undefined ? null : this.brand(slug);
  }

  /** The active brand with this slug, or `null`. */
  brand(slug: string): DirectoryBrand | null {
    return Object.hasOwn(this.snapshot.brands, slug) ? (this.snapshot.brands[slug] ?? null) : null;
  }
}

@Injectable()
export class BrandDirectory {
  private readonly logger = new Logger(BrandDirectory.name);

  constructor(
    private readonly store: BrandsStore,
    @InjectRedis('cache') private readonly redis: BrandsRedis,
  ) {}

  async snapshot(): Promise<BrandDirectorySnapshot> {
    const cached = await this.cached();
    if (cached !== null) return new BrandDirectorySnapshot(cached);

    const rows = await this.store.directory();
    const brands: Record<string, DirectoryBrand> = {};
    const hosts: Record<string, string> = {};
    for (const row of rows) {
      brands[row.slug] = {
        id: row.id,
        slug: row.slug,
        name: row.name,
        operatorPartnerId: row.operatorPartnerId,
      };
      if (row.hostname !== null) hosts[row.hostname] = row.slug;
    }
    const snapshot: Snapshot = { brands, hosts };

    try {
      await this.redis.set(
        BRAND_DIRECTORY_CACHE_KEY,
        JSON.stringify(snapshot),
        'EX',
        SNAPSHOT_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn(`brand directory not cached: ${String(error)}`);
    }
    return new BrandDirectorySnapshot(snapshot);
  }

  /** After every committed write to a brand or a domain. */
  async invalidate(): Promise<void> {
    try {
      await this.redis.del(BRAND_DIRECTORY_CACHE_KEY);
    } catch (error) {
      this.logger.error(
        `brand directory not invalidated; it is stale for up to ${SNAPSHOT_TTL_SECONDS}s: ${String(error)}`,
      );
    }
  }

  private async cached(): Promise<Snapshot | null> {
    try {
      const raw = await this.redis.get(BRAND_DIRECTORY_CACHE_KEY);
      if (raw === null) return null;
      const parsed = JSON.parse(raw) as Partial<Snapshot>;
      if (typeof parsed.brands !== 'object' || typeof parsed.hosts !== 'object') return null;
      return parsed as Snapshot;
    } catch (error) {
      this.logger.warn(`brand directory cache unreadable; reading PostgreSQL: ${String(error)}`);
      return null;
    }
  }
}
