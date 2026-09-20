/**
 * "Suggested interests" — feature map §5 row 6's third shape (ADR-094 §1).
 *
 * The other two names on that row answer result cards and phrases; this one
 * answers **taxonomy topics**, so it has its own route and its own type rather
 * than being forced into the shelf union.
 *
 * ## It is co-occurrence over public rows, and nothing about a person
 *
 * A topic is suggested because it appears **on the same searchable documents**
 * as the topics this reader already follows. The whole computation is a `terms`
 * aggregation over the index: the pool is documents carrying at least one topic
 * the viewer has affinity for, the aggregation counts every *other* topic on
 * those documents, and the viewer's own are removed from the answer.
 *
 * So nothing here reads a profile, a like or a membership. The viewer arrives
 * as taxonomy ids through `ViewerAffinityRegistry` — the seam P83c built for
 * exactly this — and the counts are counts of **rows**, never of people.
 *
 * ## A reader with no affinity gets the market's topics, not an empty list
 *
 * A visitor, or somebody who has joined nothing, has no topics to co-occur
 * with. The pool is then every searchable document, which makes the answer
 * "what this directory is mostly about" — the most useful thing that can be
 * said to somebody the platform knows nothing about, and the one that does not
 * require knowing anything.
 *
 * `GET /taxonomy/topics/trending` is deliberately **not** reused for that case
 * and is not replaced by it. Trending counts `topic_assignments` created inside
 * a window across the whole platform; this counts searchable documents, filters
 * to what the reader already cares about, and is bounded by the same
 * `search.index_rules` every other read here obeys. They are two questions, and
 * folding them together would make one of the two answers wrong.
 *
 * ## Topics only — not the profile's `interests` catalogue
 *
 * PRD §12 q573: the profile's `interests` field is `content_catalog_items`
 * keys, a third vocabulary with no mapping to categories or topics, and
 * guessing that a topic slug equals an interest key would suggest on a
 * coincidence. What the index carries is `topicIds`, so that is what is
 * counted, and a suggestion is a topic.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { SuggestedInterest, SearchEntityType } from '@jeiger/contracts';
import { PUBLIC_SEARCH_TYPES } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { TopicService } from '../../taxonomy/topics/topic.service.js';
import { SearchIndexService } from '../index/search-index.service.js';
import { ViewerAffinityRegistry } from '../ranking/viewer-affinity.registry.js';
import { SUGGESTED_INTEREST_CANDIDATES } from '../search.constants.js';

export interface SuggestedInterestsContext {
  readonly region?: string | undefined;
  readonly userId?: string | undefined;
}

@Injectable()
export class SuggestedInterestsService {
  private readonly logger = new Logger(SuggestedInterestsService.name);

  constructor(
    private readonly index: SearchIndexService,
    private readonly config: ConfigStore,
    private readonly topics: TopicService,
    private readonly affinity: ViewerAffinityRegistry,
  ) {}

  async suggest(
    context: SuggestedInterestsContext,
    requestedLimit?: number,
  ): Promise<SuggestedInterest[]> {
    const configContext = context.region === undefined ? {} : { region: context.region };
    const [types, limit] = await Promise.all([
      this.enabledTypes(configContext),
      this.resolveLimit(requestedLimit, configContext),
    ]);
    if (types.length === 0) return [];

    const known = await this.affinityTopicIds(context.userId);

    /*
     * The aggregation asks for more buckets than the answer needs, because the
     * viewer's own topics are removed *after* counting: asking for exactly
     * `limit` and then dropping the ones they already have would return fewer
     * than promised for precisely the readers with the most affinity.
     */
    const buckets = await this.countTopics(types, known, limit + known.length);
    const wanted = buckets.filter((bucket) => !known.includes(bucket.key)).slice(0, limit);
    if (wanted.length === 0) return [];

    return this.label(wanted);
  }

  /* ---------------------------------------------------------------- private */

  /** What this reader already follows, or nothing at all. Never throws. */
  private async affinityTopicIds(userId: string | undefined): Promise<string[]> {
    if (userId === undefined) return [];
    // The registry already leaves a throwing contributor out; this catches the
    // registry itself being unreachable, which means "suggest from the market"
    // rather than "fail the page".
    try {
      const affinity = await this.affinity.affinityOf(userId);
      return [...affinity.topicIds];
    } catch (error) {
      this.logger.error(
        'could not read viewer affinity for suggested interests: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return [];
    }
  }

  /**
   * The counts: topics on the documents this reader's topics appear on.
   *
   * `size: 0` — no hits are wanted, only the aggregation. With no known topics
   * the pool is every searchable document of the enabled types, which is the
   * market answer the header describes.
   */
  private async countTopics(
    types: readonly SearchEntityType[],
    known: readonly string[],
    buckets: number,
  ): Promise<{ key: string; count: number }[]> {
    const filter: Record<string, unknown>[] = [{ term: { searchable: true } }];
    if (known.length > 0) filter.push({ terms: { topicIds: [...known] } });

    const aggregations = await this.index.aggregate(types, {
      size: 0,
      track_total_hits: false,
      query: { bool: { filter } },
      aggs: {
        topics: {
          terms: {
            field: 'topicIds',
            size: Math.min(buckets, SUGGESTED_INTEREST_CANDIDATES),
            // Ordered by count and then by key, so two topics carried by the
            // same number of rows come back in the same order on two replicas.
            order: [{ _count: 'desc' }, { _key: 'asc' }],
          },
        },
      },
    });

    return bucketsOf(aggregations);
  }

  /**
   * Turn topic ids into what a reader sees.
   *
   * `TopicService.list()` rather than a read per id: the topic catalogue is a
   * curated list an administrator maintains, not an unbounded table, and one
   * query is cheaper than twenty. A topic the aggregation counted but the
   * catalogue no longer lists — merged or deleted since the document was
   * indexed — is dropped rather than shown with its id as a name.
   *
   * `disabled` topics are dropped too. `list()` returns them because an
   * administrator's screens need them; a suggestion is an invitation to browse
   * something, and inviting somebody into a topic that has been switched off is
   * a worse answer than one fewer suggestion.
   */
  private async label(
    counted: readonly { key: string; count: number }[],
  ): Promise<SuggestedInterest[]> {
    const catalogue = await this.topics.list();
    const byId = new Map(
      catalogue.filter((topic) => topic.status === 'active').map((topic) => [topic.id, topic]),
    );

    return counted.flatMap((bucket) => {
      const topic = byId.get(bucket.key);
      return topic === undefined
        ? []
        : [
            {
              topicId: topic.id,
              slug: topic.slug,
              label: topic.name,
              documentCount: bucket.count,
            },
          ];
    });
  }

  private async enabledTypes(configContext: {
    region?: string;
  }): Promise<readonly SearchEntityType[]> {
    const rules = await this.config.get('search.index_rules', configContext);
    return PUBLIC_SEARCH_TYPES.filter((type) => rules[type]);
  }

  private async resolveLimit(
    requested: number | undefined,
    configContext: { region?: string },
  ): Promise<number> {
    const [fallback, ceiling] = await Promise.all([
      this.config.get('search.default_result_count', configContext),
      this.config.get('search.max_result_count', configContext),
    ]);
    return Math.min(requested ?? fallback, ceiling);
  }
}

/**
 * The aggregation response, narrowed once.
 *
 * The OpenSearch client types `aggregations` as an open record, so the shape
 * this reads is asserted here rather than at the call site — the seam where an
 * untyped HTTP response becomes a typed one, which is exactly where
 * `SearchIndexService.search` narrows `hits`.
 */
function bucketsOf(aggregations: unknown): { key: string; count: number }[] {
  if (typeof aggregations !== 'object' || aggregations === null) return [];
  const topics = (aggregations as { topics?: { buckets?: unknown } }).topics;
  if (!Array.isArray(topics?.buckets)) return [];

  return topics.buckets.flatMap((bucket: unknown) => {
    if (typeof bucket !== 'object' || bucket === null) return [];
    const { key, doc_count: count } = bucket as { key?: unknown; doc_count?: unknown };
    return typeof key === 'string' && typeof count === 'number' ? [{ key, count }] : [];
  });
}
