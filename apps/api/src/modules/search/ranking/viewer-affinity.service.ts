/**
 * The `interest` term's input, resolved once per search (`SRCH-4`; ADR-093).
 *
 * `QueryEmbeddingService`'s sibling on the same hot path, and it has the same
 * three rules for the same reasons — cached, bounded, and never an error.
 *
 * **Cached, keyed by the account.** The registry's contributors are database
 * reads in other modules: the groups somebody belongs to and the events they
 * have said yes to. Neither changes between two pages of one result list, and
 * running them per search would put two joins in front of every keystroke of a
 * type-ahead. A few minutes of Redis turns "per search" into "per reader, now
 * and then".
 *
 * **The wait is bounded here.** A contributor that *throws* is already dropped
 * by the registry; a contributor that is merely slow is not, and nothing below
 * this line would stop one holding an API replica open. So the whole resolution
 * is raced, and losing the race means the same thing as having no affinity.
 *
 * **Nothing here throws.** An unreachable cache, a missing registry, a slow
 * module: all of them are a search that ranks on the other five terms, which is
 * a marginally less personal result list rather than a broken directory. The
 * `QA-1` rule that every way of not having an answer collapses into the one the
 * caller can act on.
 *
 * ## The cap is a query bound, not a product rule
 *
 * A `terms` clause naming ten thousand ids is a different query from one naming
 * fifty, and somebody who has joined four hundred groups would build it. The
 * cap is a constant with an argument rather than a config row for the reason
 * `SUGGEST_ENTITY_LIMIT` is: it protects the cluster, and an administrator
 * raising a product number must not be able to raise it by accident.
 *
 * ## The signature is what keeps the cursor honest
 *
 * A viewer's affinity is part of the ordering, so it is part of what
 * `fingerprintOf` hashes. Joining a group mid-scroll therefore invalidates the
 * cursor and serves page one, rather than resuming a *new* ordering at an old
 * position — the rule the mode already follows (P83b), applied to the other
 * thing that moves results around.
 */

import { createHash } from 'node:crypto';

import { Injectable, Logger, Optional } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import {
  SEARCH_CACHE_PREFIXES,
  VIEWER_AFFINITY_MAX_TERMS,
  VIEWER_AFFINITY_RACE_MS,
  VIEWER_AFFINITY_TTL_SECONDS,
} from '../search.constants.js';
import {
  EMPTY_VIEWER_AFFINITY,
  ViewerAffinityRegistry,
  type ViewerAffinity,
} from './viewer-affinity.registry.js';

@Injectable()
export class ViewerAffinityService {
  private readonly logger = new Logger(ViewerAffinityService.name);

  constructor(
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    /*
     * `@Optional()` for the reason the ads port is on `SearchService`: a
     * composition root that builds the query side without the registry must run
     * an unpersonalised search rather than refuse to start. Its absence is one
     * of the ways this answers "no affinity".
     */
    @Optional() private readonly registry?: ViewerAffinityRegistry,
  ) {}

  /**
   * What this account cares about, or nothing at all.
   *
   * One value for "logged out", "no contributor in this process", "nobody has
   * joined anything", "the cache and every module were slow" and "Redis is
   * down", because a search does the same thing about all five.
   */
  async affinityOf(userId: string | undefined): Promise<ViewerAffinity> {
    if (userId === undefined || this.registry === undefined) return EMPTY_VIEWER_AFFINITY;

    const key = `${SEARCH_CACHE_PREFIXES.viewerAffinity}${userId}`;
    const cached = await this.readCached(key);
    if (cached !== null) return cached;

    const resolved = await this.resolve(userId);
    if (resolved === null) return EMPTY_VIEWER_AFFINITY;

    const capped = capAffinity(resolved);
    await this.writeCached(key, capped);
    return capped;
  }

  /* ---------------------------------------------------------------- private */

  /** The registry, raced against this service's own bound. */
  private async resolve(userId: string): Promise<ViewerAffinity | null> {
    const asked = this.registry?.affinityOf(userId).catch((error: unknown) => {
      // The registry already swallows a contributor's throw; this catches the
      // registry itself failing, and — as in `QueryEmbeddingService` — it is
      // on the promise rather than only in a `try`, because the race leaves
      // the slower promise running and an unattended rejection takes the
      // process down.
      this.logger.debug(
        `no affinity for ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    });

    return Promise.race([
      asked ?? Promise.resolve(null),
      new Promise<null>((resolve) => {
        const timer = setTimeout(() => {
          resolve(null);
        }, VIEWER_AFFINITY_RACE_MS);
        // The replica must be able to shut down while a module is hanging.
        timer.unref?.();
      }),
    ]);
  }

  private async readCached(key: string): Promise<ViewerAffinity | null> {
    try {
      const raw = await this.cache.get(key);
      if (raw === null) return null;
      const parsed: unknown = JSON.parse(raw);
      return readAffinity(parsed);
    } catch {
      // An unreachable cache costs two joins, never a search.
      return null;
    }
  }

  private async writeCached(key: string, affinity: ViewerAffinity): Promise<void> {
    try {
      await this.cache.set(key, JSON.stringify(affinity), 'EX', VIEWER_AFFINITY_TTL_SECONDS);
    } catch {
      /* The answer is in hand; failing to keep it is not a failure. */
    }
  }
}

/**
 * A cached value read back defensively.
 *
 * Shaped rather than cast, the phone client's rule applied to a store: the key
 * belongs to this service, but a value of the wrong shape — an older format, a
 * key collision, a hand-edited row — would otherwise reach a `terms` clause and
 * 400 the whole search.
 */
function readAffinity(value: unknown): ViewerAffinity | null {
  if (typeof value !== 'object' || value === null) return null;
  const { categoryIds, topicIds } = value as Record<string, unknown>;
  if (!isIdList(categoryIds) || !isIdList(topicIds)) return null;
  return { categoryIds, topicIds };
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/**
 * The cap, applied per vocabulary.
 *
 * The first N of a sorted list rather than a sample, so a reader's affinity is
 * stable between two pages of one scroll — a random cut would change the
 * signature on every request and expire every cursor it minted.
 */
export function capAffinity(affinity: ViewerAffinity): ViewerAffinity {
  return {
    categoryIds: affinity.categoryIds.slice(0, VIEWER_AFFINITY_MAX_TERMS),
    topicIds: affinity.topicIds.slice(0, VIEWER_AFFINITY_MAX_TERMS),
  };
}

/**
 * A short, stable digest of an affinity — the half of the cursor fingerprint
 * that is about the reader rather than about the query.
 *
 * Hashed rather than carried whole for two reasons: a cursor is a URL
 * parameter, and a cursor that *listed* somebody's group topics would be a
 * shareable link disclosing what they are interested in.
 */
export function affinitySignature(affinity: ViewerAffinity): string {
  if (affinity.categoryIds.length === 0 && affinity.topicIds.length === 0) return '';
  return createHash('sha256')
    .update(`${affinity.categoryIds.join(',')}\u0000${affinity.topicIds.join(',')}`, 'utf8')
    .digest('base64url')
    .slice(0, 16);
}
