/* oxlint-disable no-await-in-loop -- a rebuild is sequential for the reasons
   `reindex.service.ts` gives about its own walk, and for one more: two types
   rebuilding at once would hold two extra indices' worth of shards open on a
   cluster that is still serving every search. */
/**
 * The rebuild that **replaces the index behind the alias** — what a mapping
 * change needs and what `ReindexService` deliberately does not do (`SRCH-2`,
 * P83b; ADR-092).
 *
 * ## Why there are two of these, and when each one is right
 *
 * `ReindexService` upserts into the live index and sweeps what it did not
 * write. That is the right operation almost always: it is idempotent,
 * interruptible, safe beside change-data capture, and the index stays complete
 * throughout. What it cannot do is change the index's **mapping or analyzers**,
 * because neither can be altered on a live index — so turning `search.vector`
 * on, or editing `search.synonyms`, leaves an index that keeps the shape it was
 * created with and quietly ignores the new setting. Worse for the vector:
 * `dynamic: 'strict'` **rejects the whole document** when it carries a field
 * the mapping lacks, so an indexer that started attaching embeddings to an old
 * index would stop indexing those listings altogether.
 *
 * So this builds a **new index with the mapping as configured now** and moves
 * the alias onto it.
 *
 * ## The reason the old code refused to swap, and what buys the swap back
 *
 * `reindex.service.ts` states it exactly: "documents written by change-data
 * capture *during* the build go to the old index, and the alias swap throws
 * them away." That is true of a naive swap and it is the whole problem.
 *
 * The answer here is **dual writing, marked in OpenSearch's own metadata**. The
 * new index is created carrying a second alias, `<alias>-building`;
 * `SearchIndexService.writeTargetsOf` resolves that alias before every write
 * and, while it exists, writes and deletes land in **both** indices. The live
 * alias never includes the new index, so no reader sees a half-built one and
 * nothing is ever returned twice. When the walk finishes, one atomic
 * `_aliases` call moves the live alias and drops the building alias together —
 * there is no instant at which the alias resolves to nothing or to both.
 *
 * Four cases, and all four land correctly:
 *
 * | when the row changed              | what happens                                          |
 * | --------------------------------- | ----------------------------------------------------- |
 * | before the walk reaches it        | the walk reads PostgreSQL and writes the new value     |
 * | after the walk has passed it      | the CDC write dual-writes into the new index           |
 * | deleted before the walk reaches it | `load` answers `null`; it is never written             |
 * | deleted after the walk passed it   | the CDC delete dual-writes and removes it              |
 *
 * ## The one race, and the four seconds that close it
 *
 * The dual-write target is cached for `BUILD_TARGET_CACHE_MS`, because asking
 * OpenSearch before every CDC write would double the calls on the indexer's hot
 * path. A handler holding an entry populated *before* the building alias
 * existed would write to the live index alone — and if that write landed after
 * the walk had already passed the row, the new index would keep a stale
 * document.
 *
 * So the rebuild **waits `REBUILD_DUAL_WRITE_SETTLE_MS` — twice the cache
 * lifetime — after claiming its target and before starting the walk**. Every
 * cache entry read from that moment on was populated at most one lifetime ago,
 * which is after the alias was created. The window is closed by arithmetic
 * rather than by hoping, and it costs four seconds on an operation that takes
 * minutes.
 *
 * ## It is not idempotent, and says so
 *
 * A retried rebuild starts a *new* index; the abandoned one is deleted on the
 * way out, or left behind for an operator if the process died. That is why the
 * job is `UnrecoverableError` on failure rather than retried — the safe
 * outcome of a failed rebuild is "nothing changed", which is what leaving the
 * alias where it is achieves.
 */

import { setTimeout as delay } from 'node:timers/promises';

import { Injectable, Logger } from '@nestjs/common';
import { SEARCH_ENTITY_TYPES, type SearchEntityType } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { DocumentEmbedder } from '../index/document-embedder.service.js';
import {
  SearchDocumentRegistry,
  type SearchDocumentSource,
} from '../index/document-source.registry.js';
import { SearchIndexService } from '../index/search-index.service.js';
import type { SearchDocument } from '../index/search-document.types.js';
import {
  REBUILD_DUAL_WRITE_SETTLE_MS,
  REINDEX_BULK_SIZE,
  REINDEX_SCAN_SIZE,
} from '../search.constants.js';

/** What one index's rebuild did. */
export interface RebuildOutcome {
  readonly index: SearchEntityType;
  readonly written: number;
  /** The index the alias now points at. */
  readonly target: string;
  /** What the alias pointed at before, and has been deleted. */
  readonly replaced: readonly string[];
  readonly embedded: number;
  readonly skipped?: 'disabled' | 'no_source';
}

@Injectable()
export class RebuildService {
  private readonly logger = new Logger(RebuildService.name);

  constructor(
    private readonly registry: SearchDocumentRegistry,
    private readonly index: SearchIndexService,
    private readonly embedder: DocumentEmbedder,
    private readonly config: ConfigStore,
  ) {}

  /** Rebuild several indexes, or every one when none is named. */
  async rebuildAll(indexes?: readonly SearchEntityType[]): Promise<RebuildOutcome[]> {
    const outcomes: RebuildOutcome[] = [];
    for (const index of indexes ?? SEARCH_ENTITY_TYPES) {
      outcomes.push(await this.rebuild(index));
    }
    return outcomes;
  }

  /**
   * Rebuild one index into a new one and move the alias onto it.
   *
   * @param settleMs How long to wait between claiming the target and walking —
   * the four seconds the header argues for. A parameter only so the unit suite
   * does not sleep once per case for a property it is not asserting; nothing in
   * the application passes it, and the settle itself is proved against a real
   * cluster in `search-semantic.integration.test.ts`.
   */
  async rebuild(
    index: SearchEntityType,
    settleMs: number = REBUILD_DUAL_WRITE_SETTLE_MS,
  ): Promise<RebuildOutcome> {
    const rules = await this.config.get('search.index_rules');
    if (!rules[index]) {
      // The `ReindexService` rule: a type an administrator turned off should
      // stop appearing, and turning it back on must not require a recovery. A
      // rebuild that emptied it would be exactly that.
      return { index, written: 0, target: '', replaced: [], embedded: 0, skipped: 'disabled' };
    }

    const source = this.registry.sourceFor(index);
    if (source === undefined) {
      return { index, written: 0, target: '', replaced: [], embedded: 0, skipped: 'no_source' };
    }

    const target = await this.index.createBuildTarget(index);
    this.logger.log(`Rebuilding ${index} into ${target}`);
    this.embedder.begin();

    try {
      // Nothing is walked until every in-flight change-data-capture handler is
      // certain to see the new target. See the header for the arithmetic.
      if (settleMs > 0) await delay(settleMs);

      const { written, embedded } = await this.walk(index, source, target);

      // The sweep `ReindexService` needs has no counterpart here: the new index
      // started empty, so it holds exactly what the walk put in it.
      await this.index.refreshIndex(target);
      const replaced = await this.index.promoteBuildTarget(index, target);
      for (const old of replaced) await this.index.dropIndex(old);

      this.logger.log(
        `Rebuilt ${index}: ${written} documents (${embedded} embedded) into ${target}; dropped ${
          replaced.join(', ') || 'nothing'
        }`,
      );
      return { index, written, target, replaced, embedded };
    } catch (error) {
      // Leave the alias exactly where it was. A failed rebuild costs a wasted
      // index and no availability, which is the outcome worth guaranteeing.
      await this.index.abandonBuildTarget(index, target);
      throw error;
    }
  }

  /* ---------------------------------------------------------------- private */

  /** The source walk, writing only into the index being built. */
  private async walk(
    index: SearchEntityType,
    source: SearchDocumentSource,
    target: string,
  ): Promise<{ written: number; embedded: number }> {
    let written = 0;
    let embedded = 0;
    let cursor: string | null = null;

    do {
      const page: { ids: readonly string[]; cursor: string | null } = await source.scan(
        cursor,
        REINDEX_SCAN_SIZE,
      );
      cursor = page.cursor;

      for (const batch of chunk(page.ids, REINDEX_BULK_SIZE)) {
        const documents = await source.load(batch);
        const writes: SearchDocument[] = [];
        documents.forEach((document) => {
          if (document != null) writes.push(document);
        });

        // No deletions: the target started empty, so "should not be indexed" is
        // expressed by simply not writing it. Passing ids to delete from an
        // index that has never held them would be a bulk of no-ops.
        const outcome = await this.index.bulk(index, writes, [], undefined, target);
        written += outcome.indexed;
        embedded += outcome.embedded;
      }
    } while (cursor !== null);

    return { written, embedded };
  }
}

/** Ids in fixed-size batches. */
function chunk<T>(values: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < values.length; start += size) {
    batches.push(values.slice(start, start + size));
  }
  return batches;
}
