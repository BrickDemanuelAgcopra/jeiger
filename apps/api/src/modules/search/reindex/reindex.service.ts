/* oxlint-disable no-await-in-loop -- a rebuild is sequential on purpose. The
   walk is a keyset, so each page needs the previous page's last id; and a
   `Promise.all` over the batches would open hundreds of concurrent PostgreSQL
   reads and OpenSearch bulk writes from a job whose whole point is to be
   unhurried and to leave the cluster serving while it runs. */
/**
 * The full reindex, and the daily re-expansion of opening hours.
 *
 * ## Upsert-everything, then sweep what the run did not write
 *
 * The textbook alternative is to build a new index and move the alias. It is
 * rejected here for one concrete reason: documents written by change-data
 * capture *during* the build go to the old index, and the alias swap throws
 * them away. Recovering them means a delta pass, a dual write or a freeze, and
 * all three are complexity paid for an operation that runs a few times a year.
 *
 * So a run walks the source, upserts every document into the **live** index
 * stamped with the run id, and then deletes everything in the index not
 * carrying that stamp. The properties that follow are exactly the ones a
 * reindex needs:
 *
 *  - **Idempotent.** Two runs leave the identical set of documents. Nothing
 *    accumulates, because a document is written by id and the sweep is a
 *    difference rather than an increment.
 *  - **Concurrent CDC is safe.** An event landing mid-run writes the current
 *    document with no run stamp — and would then be swept. So the sweep is
 *    scoped by `indexedAt` as well: only documents written *before this run
 *    started* and not stamped by it are stale. A CDC write during the run is
 *    newer than the run start, so it survives.
 *  - **Interruptible.** A run that dies leaves a consistent, slightly stale
 *    index rather than a half-built one, because nothing was ever deleted in
 *    advance.
 *
 * ## The alias exists for the case this does not cover
 *
 * A *mapping* change — a new analyzer from a synonym edit, a `knn_vector` field
 * turned on — cannot be applied to a live index. That is what
 * `<alias>-000001` and the index template are for, and it is a deliberate
 * future operation rather than one P21 ships: the mapping is put on every boot,
 * and an existing index keeps the mapping it was created with until somebody
 * rebuilds it.
 */

import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { SEARCH_ENTITY_TYPES, type SearchEntityType } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  OPEN_WINDOW_REFRESH_BATCH,
  OPEN_WINDOW_REFRESH_MARGIN_DAYS,
  REINDEX_BULK_SIZE,
  REINDEX_SCAN_SIZE,
} from '../search.constants.js';
import { DocumentEmbedder } from '../index/document-embedder.service.js';
import { SearchDocumentRegistry } from '../index/document-source.registry.js';
import { SearchIndexService } from '../index/search-index.service.js';
import type { SearchDocument } from '../index/search-document.types.js';

/** What one index's rebuild did. */
export interface ReindexOutcome {
  readonly index: SearchEntityType;
  readonly indexed: number;
  readonly removed: number;
  readonly swept: number;
  readonly runId: string;
  readonly skipped?: 'disabled' | 'no_source';
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

@Injectable()
export class ReindexService {
  private readonly logger = new Logger(ReindexService.name);

  constructor(
    private readonly registry: SearchDocumentRegistry,
    private readonly index: SearchIndexService,
    private readonly config: ConfigStore,
    private readonly embedder: DocumentEmbedder,
  ) {}

  /** Rebuild several indexes, or every enabled one when none is named. */
  async reindexAll(indexes?: readonly SearchEntityType[]): Promise<ReindexOutcome[]> {
    // `createMissing`, never `ensureIndexes`: this runs in the indexer, whose
    // OpenSearch user may not put templates (TASK-108n).
    await this.index.createMissing();

    const outcomes: ReindexOutcome[] = [];
    for (const index of indexes ?? SEARCH_ENTITY_TYPES) {
      outcomes.push(await this.reindex(index));
    }
    return outcomes;
  }

  /**
   * Rebuild one index.
   *
   * @param runId Supplied by a retrying job so a redelivery continues the same
   * run rather than starting one whose sweep would delete the first run's work.
   */
  async reindex(index: SearchEntityType, runId = newRunId()): Promise<ReindexOutcome> {
    const rules = await this.config.get('search.index_rules');
    if (!rules[index]) {
      // Not an error, and not a reason to empty the index either — see
      // `createMissing`. An administrator turning a type off wants it to stop
      // appearing, and turning it back on should not require a data recovery.
      return { index, indexed: 0, removed: 0, swept: 0, runId, skipped: 'disabled' };
    }

    const source = this.registry.sourceFor(index);
    if (source === undefined) {
      return { index, indexed: 0, removed: 0, swept: 0, runId, skipped: 'no_source' };
    }

    /*
     * A refusal the *last* run was given must not decide this one. An operator
     * who turned `ai.enabled` back on wants the next run to embed, and a run is
     * minutes while a pod is days — so every run asks the vendor once more.
     */
    this.embedder.begin();

    const startedAt = new Date();
    let indexed = 0;
    let removed = 0;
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
        const deletions: string[] = [];

        documents.forEach((document, position) => {
          if (document == null) deletions.push(batch[position] as string);
          else writes.push(document);
        });

        const outcome = await this.index.bulk(index, writes, deletions, runId);
        indexed += outcome.indexed;
        removed += outcome.deleted;
      }
    } while (cursor !== null);

    // Without this the sweep would run against an index that has not yet made
    // the run's own writes visible, and would delete every document it just
    // wrote.
    await this.index.refresh(index);
    const swept = await this.sweep(index, runId, startedAt);

    this.logger.log(
      `Reindexed ${index}: ${indexed} written, ${removed} removed, ${swept} swept (run ${runId})`,
    );
    return { index, indexed, removed, swept, runId };
  }

  /**
   * Re-expand the opening hours of documents whose horizon is running out
   * (`SRCH-3`, "open now … at index refresh").
   *
   * A document carries concrete UTC opening intervals up to `openWindowsUntil`.
   * Past that point the business would report itself permanently shut, because
   * no window would contain `now`. This finds the ones approaching that edge
   * and asks their source to rebuild them.
   *
   * Deliberately *not* a re-expansion in place: the document is rebuilt from
   * the source, so a schedule edited while the horizon was still valid is
   * picked up here too — belt and braces over the `business.updated` event that
   * should already have done it.
   */
  async refreshOpenWindows(): Promise<number> {
    const source = this.registry.sourceFor('business');
    if (source === undefined) return 0;

    const horizon = new Date(
      Date.now() + OPEN_WINDOW_REFRESH_MARGIN_DAYS * MS_PER_DAY,
    ).toISOString();

    const expiring = await this.index.search(['business'], {
      size: OPEN_WINDOW_REFRESH_BATCH,
      _source: false,
      query: {
        bool: {
          filter: [{ range: { openWindowsUntil: { lt: horizon } } }],
        },
      },
      sort: [{ openWindowsUntil: { order: 'asc' } }],
    });

    if (expiring.hits.length === 0) return 0;

    let refreshed = 0;
    for (const batch of chunk(
      expiring.hits.map((hit) => hit.id),
      REINDEX_BULK_SIZE,
    )) {
      const documents = await source.load(batch);
      const writes: SearchDocument[] = [];
      const deletions: string[] = [];

      documents.forEach((document, position) => {
        if (document == null) deletions.push(batch[position] as string);
        else writes.push(document);
      });

      const outcome = await this.index.bulk('business', writes, deletions);
      refreshed += outcome.indexed;
    }

    this.logger.log(`Re-expanded opening hours for ${refreshed} listings`);
    return refreshed;
  }

  /* ---------------------------------------------------------------- private */

  /**
   * Delete what this run did not write.
   *
   * Two conditions, and the second is what makes the sweep safe to run while
   * change-data capture is live: a document is stale only if it lacks this
   * run's stamp **and** was written before the run started. A CDC write during
   * the run has a later `indexedAt` and survives, which is right — it is the
   * newest truth about that entity, newer than anything the walk read.
   */
  private async sweep(index: SearchEntityType, runId: string, startedAt: Date): Promise<number> {
    return this.index.removeStaleBefore(index, runId, startedAt);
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

/**
 * A run id.
 *
 * Time-ordered and unique. Time-ordered so an operator reading a document's
 * `indexRun` can tell which rebuild wrote it without a lookup table; unique so
 * two runs started in the same second cannot sweep each other's work.
 */
function newRunId(): string {
  return `${new Date().toISOString().replaceAll(/[:.]/gu, '-')}-${randomUUID().slice(0, 8)}`;
}
