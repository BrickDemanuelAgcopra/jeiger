/* oxlint-disable no-await-in-loop -- the phrases are searched one at a time on
   purpose: this is a nightly job against a cluster that is simultaneously
   serving searches, and firing two hundred concurrent queries at it to save a
   few seconds of a background run is a trade in the wrong direction. */
/**
 * The nightly "People also search for" build (feature map §5 row 6; ADR-094 §4).
 *
 * In the `api-worker` deployable and nowhere else (`related-queries.jobs.ts`):
 * it runs one search per published phrase and then compares every phrase with
 * every other, which is work PDD §16 keeps out of `api-core`. It ran in the
 * `indexer` until TASK-108z, whose PostgreSQL role is SELECT-only, so every
 * run there was refused at the `DELETE` below.
 *
 * ## What it computes, and what it deliberately cannot
 *
 * Two phrases are related when the documents they **find** overlap. Not when
 * the same person typed both — `search_query_stats` carries no account id and
 * no session id (PRD §12 q67) and `analytics_events` writes `null` into its
 * `user_id`, so this platform has nothing to co-occur by and building it would
 * mean starting a browsing history where there deliberately is none. Confirmed
 * with the user before implementation.
 *
 * The consequence is worth stating rather than hiding: two phrases people
 * genuinely search together but that find different things — "dentist" and
 * "pharmacy" on one errand — are **not** related here, and two phrases nobody
 * ever searched together but that find the same listings are. That is a
 * different relation from the one the shelf's name promises, and it is the one
 * that can be computed from rows that are already public.
 *
 * ## The population is the suggestion panel's, and it passes the same two rules
 *
 * A related phrase is shown to *other* people exactly as a suggestion is, so it
 * clears `search.suggestions.minSearches` as a volume floor **and**
 * `isPublishableQueryText` on top. Neither is sufficient alone — no count fixes
 * an address five hundred people searched for — and reusing the settings rather
 * than adding a second pair is what keeps one answer to "may this phrase be
 * shown to a stranger".
 *
 * ## The set is replaced whole, in one transaction
 *
 * P64's rule for a ranked set: delete, insert, commit, so no reader ever sees
 * two builds at once or a phrase whose relations are half of yesterday's. The
 * table is small — `phraseLimit × maxPerQuery` rows at most — so this is a
 * cheaper and far more honest operation than reconciling it.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  PUBLIC_SEARCH_TYPES,
  isPublishableQueryText,
  queryOverlapScore,
  type SearchEntityType,
  type TypoTolerance,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { SearchIndexService } from '../index/search-index.service.js';
import { buildTextClauses } from '../query/query-builder.js';

export interface RelatedQueriesBuildOutcome {
  /** Phrases considered after the floor and the scrubber. */
  readonly phrases: number;
  /** Ordered pairs written. */
  readonly pairs: number;
  readonly skipped: 'disabled' | 'no_phrases' | null;
}

@Injectable()
export class RelatedQueriesBuilder {
  private readonly logger = new Logger(RelatedQueriesBuilder.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly index: SearchIndexService,
    private readonly config: ConfigStore,
  ) {}

  async build(now = new Date()): Promise<RelatedQueriesBuildOutcome> {
    const settings = await this.config.get('recommendation.related');
    if (!settings.enabled) return { phrases: 0, pairs: 0, skipped: 'disabled' };

    const phrases = await this.population(settings.phraseLimit);
    if (phrases.length < 2) {
      // Fewer than two phrases cannot produce a pair. The table is emptied
      // anyway: yesterday's relations for a phrase that has dropped below the
      // floor must stop being shown, and leaving them would make the floor a
      // rule that only ever adds.
      await this.replace([], now);
      return { phrases: phrases.length, pairs: 0, skipped: 'no_phrases' };
    }

    const types = await this.enabledTypes();
    const typo = await this.config.get('search.typo_tolerance');

    const found = new Map<string, string[]>();
    for (const phrase of phrases) {
      // Sequential rather than `Promise.all`: this is a background job against
      // a cluster that is also serving searches, and firing two hundred
      // concurrent queries at it to save a few seconds of a nightly run is a
      // trade in the wrong direction.
      found.set(phrase, await this.documentsFor(phrase, types, typo, settings.sampleSize));
    }

    const pairs = rankPairs(found, settings.minOverlap, settings.maxPerQuery);
    await this.replace(pairs, now);

    this.logger.log(
      `related queries rebuilt: ${String(phrases.length)} phrases, ${String(pairs.length)} pairs`,
    );
    return { phrases: phrases.length, pairs: pairs.length, skipped: null };
  }

  /* ---------------------------------------------------------------- private */

  /**
   * The phrases this build considers: published, most-searched first.
   *
   * The floor is applied as a `HAVING` so a phrase below it never leaves the
   * database — `SearchAnalyticsService.trending`'s rule, for its reason — and
   * the scrubber is applied here, on what is left.
   */
  private async population(limit: number): Promise<string[]> {
    const suggestions = await this.config.get('search.suggestions');
    const from = new Date(Date.now() - suggestions.trendingDays * 86_400_000)
      .toISOString()
      .slice(0, 10);

    const rows = await this.dataSource.query<{ query: string }[]>(
      `SELECT query
         FROM search_query_stats
        WHERE day >= $1::date
        GROUP BY query
       HAVING SUM(searches) >= $2
        ORDER BY SUM(searches) DESC, query ASC
        LIMIT $3`,
      [from, suggestions.minSearches, limit],
    );

    return rows.map((row) => row.query).filter((query) => isPublishableQueryText(query));
  }

  /**
   * The documents one phrase finds, as ids.
   *
   * A text query and nothing else — no geo, no filters, no ranking. The
   * relation has to mean the same thing for every reader, so it is computed
   * from what the phrase finds *in the directory*, not from what it would find
   * for somebody standing somewhere with some weights set.
   *
   * `_source: false`: only the ids are wanted, and fetching whole documents for
   * two hundred phrases would move megabytes for nothing.
   */
  private async documentsFor(
    phrase: string,
    types: readonly SearchEntityType[],
    typo: TypoTolerance,
    sampleSize: number,
  ): Promise<string[]> {
    try {
      const hits = await this.index.search(types, {
        size: sampleSize,
        track_total_hits: false,
        _source: false,
        query: {
          bool: {
            filter: [{ term: { searchable: true } }],
            should: buildTextClauses({ q: phrase }, typo),
            minimum_should_match: 1,
          },
        },
      });
      return hits.hits.map((hit) => hit.id);
    } catch (error) {
      // One phrase, not the build. A phrase that could not be searched simply
      // has no relations this time.
      this.logger.warn(
        `could not search "${phrase}" while building related queries: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return [];
    }
  }

  /** The whole set, replaced in one transaction. */
  private async replace(
    pairs: readonly { query: string; related: string; score: number; rank: number }[],
    now: Date,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(`DELETE FROM search_related_queries`);
      if (pairs.length === 0) return;

      /*
       * One multi-row INSERT rather than a statement per pair. The set is
       * bounded by `phraseLimit × maxPerQuery` — sixteen hundred rows at the
       * shipped settings — so it fits comfortably inside one statement, and a
       * loop would hold the transaction open for as many round trips.
       */
      const values: unknown[] = [];
      const tuples = pairs.map((pair, position) => {
        const base = position * 5;
        values.push(pair.query, pair.related, pair.score, pair.rank, now);
        return `($${String(base + 1)}, $${String(base + 2)}, $${String(base + 3)}, $${String(base + 4)}, $${String(base + 5)})`;
      });

      await manager.query(
        `INSERT INTO search_related_queries (query, related, score, rank, built_at)
         VALUES ${tuples.join(', ')}`,
        values,
      );
    });
  }

  private async enabledTypes(): Promise<readonly SearchEntityType[]> {
    const rules = await this.config.get('search.index_rules');
    return PUBLIC_SEARCH_TYPES.filter((type) => rules[type]);
  }
}

/**
 * Every phrase's best relations, as rows.
 *
 * Pure and exported for the test: this is the arithmetic that decides what a
 * reader is told, and it is testable without a cluster or a database.
 *
 * Each pair is scored **once** — the overlap is symmetric — and then offered to
 * both phrases, because the top N of a symmetric relation is not symmetric: a
 * broad phrase can be a narrow one's strongest relation without the narrow one
 * being among the broad one's.
 */
export function rankPairs(
  found: ReadonlyMap<string, readonly string[]>,
  minOverlap: number,
  maxPerQuery: number,
): { query: string; related: string; score: number; rank: number }[] {
  const phrases = [...found.keys()];
  const byPhrase = new Map<string, { related: string; score: number }[]>();

  const offer = (query: string, related: string, score: number): void => {
    const existing = byPhrase.get(query);
    if (existing === undefined) byPhrase.set(query, [{ related, score }]);
    else existing.push({ related, score });
  };

  for (let left = 0; left < phrases.length; left += 1) {
    for (let right = left + 1; right < phrases.length; right += 1) {
      const a = phrases[left] as string;
      const b = phrases[right] as string;
      const score = queryOverlapScore(found.get(a) ?? [], found.get(b) ?? []);
      if (score < minOverlap) continue;
      offer(a, b, score);
      offer(b, a, score);
    }
  }

  return [...byPhrase.entries()].flatMap(([query, related]) =>
    related
      // Strongest first, then alphabetically — a total order, so two builds of
      // the same data produce the same rows and a diff is a real change.
      .toSorted((one, two) => two.score - one.score || (one.related < two.related ? -1 : 1))
      .slice(0, maxPerQuery)
      .map((entry, position) => ({
        query,
        related: entry.related,
        score: entry.score,
        rank: position + 1,
      })),
  );
}
