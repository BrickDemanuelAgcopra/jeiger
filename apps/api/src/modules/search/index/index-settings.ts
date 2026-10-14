/**
 * The analyzers and the mapping every JEIGER index is created with (PDD §11).
 *
 * Pure functions over the two administrator settings that reach the mapping —
 * `search.synonyms` and `search.vector` — so the whole of "what does an index
 * look like" is testable without a cluster, and so the query builder's tests
 * can assert against the same field names the mapping declares.
 *
 * ## Why this is not in `infra/opensearch`
 *
 * `index-template.runner.ts` reserved `INDEX_TEMPLATES` for P21 and it stays
 * empty, because the mapping turned out to depend on `ConfigStore`: the synonym
 * graph is an administrator's list and the vector field's existence is an
 * administrator's decision. An infra module that read a `config` row to build a
 * template would be infra depending on a domain module, which is backwards. So
 * `IndexTemplateRunner` — which is generic and stateless — stays where it is
 * and `modules/search` supplies the definitions.
 *
 * ## Synonyms are search-time, and absent when there are none
 *
 * `synonym_graph` may only appear in a *search* analyzer, which is what makes
 * "tea" find a document indexed as "chai" without the document having been
 * reindexed with both words. The filter is **omitted entirely** when the list
 * is empty rather than declared with `synonyms: []`: an empty synonym filter is
 * the kind of edge case an analyzer implementation is entitled to reject, and a
 * rejected analyzer takes the whole index — and therefore every search — with
 * it. `lenient: true` is the second layer: one malformed rule that slipped past
 * `SearchSynonymsSchema` is skipped rather than fatal.
 *
 * Changing the list therefore requires the index to be rebuilt, because
 * analyzers are index settings. `/admin/search/reindex` is the answer, and
 * `search.typo_tolerance` — which is a *query* parameter — is deliberately not
 * in here, so the setting people change most often needs nothing rebuilt.
 *
 * ## Attributes are three dynamic templates, and that is the whole of PDD §11's
 * "admin-added attributes become filterable without code changes"
 *
 * A new attribute is a new field, and a new field in a `dynamic: 'strict'`
 * mapping is a rejected document. The three `path_match` templates are what let
 * `attributes.bool.*`, `attributes.terms.*` and `attributes.number.*` accept
 * anything an administrator catalogues while every *other* unexpected field is
 * still refused — which is what catches a source that starts writing a field
 * the mapping does not have, instead of silently dropping it.
 */

import type { SearchSynonyms, SearchVector } from '@jeiger/contracts';

import { ANALYZER_NAMES } from '../search.constants.js';

/** What the mapping needs from configuration. */
export interface IndexSettingsInput {
  readonly synonyms: SearchSynonyms;
  readonly vector: SearchVector;
}

/** A `text` field: folded at index time, synonym-expanded at query time. */
function textField(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'text',
    analyzer: ANALYZER_NAMES.text,
    search_analyzer: ANALYZER_NAMES.textSearch,
    ...extra,
  };
}

/** The analysis block: two analyzers, and a synonym filter only when there is one. */
export function buildAnalysis(synonyms: SearchSynonyms): Record<string, unknown> {
  const base = ['lowercase', 'asciifolding'];
  const hasSynonyms = synonyms.length > 0;

  return {
    ...(hasSynonyms
      ? {
          filter: {
            [ANALYZER_NAMES.synonymFilter]: {
              type: 'synonym_graph',
              synonyms: [...synonyms],
              // One bad rule is skipped rather than breaking every search.
              lenient: true,
            },
          },
        }
      : {}),
    analyzer: {
      [ANALYZER_NAMES.text]: { type: 'custom', tokenizer: 'standard', filter: base },
      [ANALYZER_NAMES.textSearch]: {
        type: 'custom',
        tokenizer: 'standard',
        filter: hasSynonyms ? [...base, ANALYZER_NAMES.synonymFilter] : base,
      },
    },
  };
}

/**
 * The index settings.
 *
 * `number_of_shards: 1` because every JEIGER index is small enough for one
 * shard for a long time, and one shard makes relevance scoring exact — BM25's
 * document frequencies are per shard, so a multi-shard index of a few thousand
 * documents ranks slightly differently on every query depending on which shard
 * a term landed in. Replicas are left to the cluster, so a single-node local or
 * CI cluster and a three-node production one both get what they should.
 *
 * `index.knn` is on only when a vector field exists: it allocates memory per
 * shard for the graph, which is not something to pay for a field nobody writes.
 */
export function buildSettings(input: IndexSettingsInput): Record<string, unknown> {
  return {
    'index.number_of_shards': 1,
    ...(input.vector.enabled ? { 'index.knn': true } : {}),
    analysis: buildAnalysis(input.synonyms),
  };
}

/**
 * The mapping, shared by all five indexes.
 *
 * One mapping rather than five: the indexes differ in what they *hold*, not in
 * what a field means. See `search-document.types.ts` for why that is the right
 * trade, and note the consequence — a field added for one entity type is
 * present, and empty, in the other four.
 */
export function buildMappings(input: IndexSettingsInput): Record<string, unknown> {
  return {
    /*
     * Strict, and the reason is the failure it prevents. With `dynamic: true`
     * a document source that started sending an unexpected field would have it
     * silently guessed at — a date as `text`, an id as a number — and the first
     * sign would be a filter that stopped matching. With `strict` the write
     * fails loudly, at the indexer, naming the field. The three dynamic
     * templates below are the deliberate exception.
     */
    dynamic: 'strict',
    dynamic_templates: [
      {
        attribute_booleans: {
          path_match: 'attributes.bool.*',
          mapping: { type: 'boolean' },
        },
      },
      {
        attribute_terms: {
          path_match: 'attributes.terms.*',
          mapping: { type: 'keyword', ignore_above: 256 },
        },
      },
      {
        attribute_numbers: {
          path_match: 'attributes.number.*',
          mapping: { type: 'double' },
        },
      },
    ],
    properties: {
      id: { type: 'keyword' },
      entityType: { type: 'keyword' },
      searchable: { type: 'boolean' },

      slug: { type: 'keyword' },
      // The `keyword` sub-field is what an exact-name sort and an editorial
      // slot's equality check use; the analyzed field is what a search matches.
      name: textField({ fields: { keyword: { type: 'keyword', ignore_above: 256 } } }),
      description: textField(),
      keywords: textField(),
      // A tag is a facet first and text second: `tags` is what a filter matches
      // exactly, `tags.text` is what a free-text query finds.
      tags: { type: 'keyword', ignore_above: 256, fields: { text: textField() } },

      categoryIds: { type: 'keyword' },
      categorySlugs: { type: 'keyword' },
      categoryLabels: textField(),
      topicIds: { type: 'keyword' },

      location: { type: 'geo_point' },
      locationId: { type: 'keyword' },
      locationPath: { type: 'keyword' },
      region: { type: 'keyword' },
      city: { type: 'keyword' },

      imageIds: { type: 'keyword' },
      badges: { type: 'keyword' },
      highlights: { type: 'keyword' },

      rating: { type: 'float' },
      reviewCount: { type: 'integer' },

      // The three buckets the dynamic templates fill. Declared as an object so
      // a document may omit them entirely.
      attributes: {
        type: 'object',
        properties: {
          bool: { type: 'object', dynamic: true },
          terms: { type: 'object', dynamic: true },
          number: { type: 'object', dynamic: true },
        },
      },

      createdAt: { type: 'date' },
      updatedAt: { type: 'date' },
      indexedAt: { type: 'date' },
      indexRun: { type: 'keyword' },

      /* business */
      priceLevel: { type: 'integer' },
      // `date_range`, which is what turns "open right now" into a `term` query
      // on an instant. See `search-document.types.ts`.
      openWindows: { type: 'date_range' },
      openWindowsUntil: { type: 'date' },
      temporaryClosures: { type: 'date_range' },
      permanentlyClosedFrom: { type: 'date' },
      venueCapable: { type: 'boolean' },
      venueCapacity: { type: 'integer' },
      claimed: { type: 'boolean' },
      verified: { type: 'boolean' },

      /* product */
      businessId: { type: 'keyword' },
      businessName: textField({ fields: { keyword: { type: 'keyword', ignore_above: 256 } } }),
      priceMinor: { type: 'long' },
      currency: { type: 'keyword' },
      stockStatus: { type: 'keyword' },
      featured: { type: 'boolean' },

      /* event */
      startsAt: { type: 'date' },
      endsAt: { type: 'date' },
      startsAtLocalMinutes: { type: 'integer' },
      format: { type: 'keyword' },
      groupId: { type: 'keyword' },

      /* group */
      memberCount: { type: 'integer' },
      privacy: { type: 'keyword' },

      /*
       * `SRCH-2`'s hybrid scoring, and the two fields that are conditional.
       *
       * OpenSearch's type is `knn_vector`; `dense_vector` is Elasticsearch's
       * name for the same idea and does not exist on this cluster. They appear
       * only when an administrator has stated a dimension, because a dimension
       * is a property of a model and P83b is what chooses one — the position
       * `infra/opensearch/index-template.runner.ts` recorded before any of this
       * was written.
       *
       * **`space_type` is stated rather than left to the default**, and it is
       * `cosinesimil` because every text-embedding model JEIGER can reach
       * returns vectors meant to be compared by angle. The default is `l2`,
       * which on unnormalised embeddings ranks partly by *magnitude* — a longer
       * listing looking more or less relevant than a short one for reasons that
       * have nothing to do with what either says. The wrong space produces
       * plausible neighbours rather than an error, which is exactly the kind of
       * default worth overriding on purpose.
       *
       * `embeddingHash` is a `keyword` so a reindex can read it back per
       * document and skip an embedding it has already paid for.
       */
      ...(input.vector.enabled && input.vector.dimension !== null
        ? {
            embedding: {
              type: 'knn_vector',
              dimension: input.vector.dimension,
              space_type: 'cosinesimil',
            },
            embeddingHash: { type: 'keyword', index: false },
          }
        : {}),
    },
  };
}

/** What an index template carries, and what a create request carries in its place. */
export interface IndexTemplateBody {
  settings: Record<string, unknown>;
  mappings: Record<string, unknown>;
}

/** Settings and mappings together — the body of an index template. */
export function buildIndexTemplate(input: IndexSettingsInput): IndexTemplateBody {
  return { settings: buildSettings(input), mappings: buildMappings(input) };
}
