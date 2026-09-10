/* oxlint-disable no-await-in-loop -- `ensureIndexes` puts five templates and
   creates five indexes one at a time, so a cluster that is briefly overloaded
   fails on one index rather than on all five at once. It runs once per boot. */
/* oxlint-disable no-underscore-dangle -- `_id`, `_index`, `_score` and `_source`
   are OpenSearch's own field names in a response body. Renaming them at this
   seam is exactly what `SearchHit` below does; this is the one file that has to
   say them. */
/**
 * Everything that writes to OpenSearch (PDD §11, ADR-004).
 *
 * The only place in JEIGER that indexes, deletes or searches a document. The
 * client itself comes from `infra/opensearch` — which owns the connection, the
 * prefix and the names — and this owns what the cluster is *shaped* like and
 * what goes into it.
 *
 * ## An alias over a numbered index, from the first boot
 *
 * `indexName(prefix, 'business')` is an **alias**. The concrete index behind it
 * is `<alias>-000001`, and the index template claims `<alias>*` so the concrete
 * one inherits the mapping — which is exactly what `indexPattern`'s trailing
 * `*` was written for.
 *
 * Creating the index under the alias's own name would work today and make a
 * zero-downtime mapping change impossible: an alias cannot be pointed at a new
 * index while something else owns the name, and renaming an index is not an
 * operation OpenSearch has. One extra suffix now buys the option later, and the
 * option is not hypothetical — every synonym change already needs a rebuild.
 *
 * ## Boot never depends on the cluster being reachable
 *
 * `onApplicationBootstrap` puts the templates and creates any missing index,
 * and a failure is logged and swallowed. That is the infra rule CLAUDE.md
 * states — "connect, log, carry on; `/health/ready` gates traffic" — and it
 * matters more here than for a store the API cannot work without: a pod that
 * crash-looped because OpenSearch was briefly yellow would turn a search outage
 * into a total one.
 *
 * Which is also why `ensureIndexes` is idempotent and public: the reindex path
 * calls it before writing, so an index deleted by an operator comes back
 * without a restart.
 *
 * ## Failures on the write path are surfaced, not swallowed
 *
 * Unlike boot, `bulk` throws on a rejected document. A `dynamic: 'strict'`
 * mapping rejects a document with an unexpected field, and that is precisely
 * the signal worth having: a source that started writing a field the mapping
 * does not know about should stop the CDC handler — which leaves the event
 * unacknowledged and therefore redelivered — rather than quietly index nothing
 * and leave the entity missing from search forever.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SEARCH_ENTITY_TYPES, type SearchEntityType } from '@jeiger/contracts';

import { OpenSearchService } from '../../../infra/opensearch/opensearch.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FIRST_CONCRETE_INDEX_SUFFIX } from '../search.constants.js';
import { buildIndexTemplate } from './index-settings.js';
import type { SearchDocument } from './search-document.types.js';

/** One `_bulk` outcome, so a caller can report what actually landed. */
export interface BulkOutcome {
  readonly indexed: number;
  readonly deleted: number;
}

@Injectable()
export class SearchIndexService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SearchIndexService.name);

  constructor(
    private readonly opensearch: OpenSearchService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * The alias one entity type is read and written through.
   *
   * Exposed so the reindex service and the tests can name what they are acting
   * on without building a name themselves — `OpenSearchService.nameOf` remains
   * the only place a name is assembled.
   */
  aliasOf(index: SearchEntityType): string {
    return this.opensearch.nameOf(index);
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.ensureIndexes();
    } catch (error) {
      this.logger.error(
        `Could not prepare the search indexes: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Put every index template and create any index that does not exist yet.
   *
   * Idempotent — `putIndexTemplate` overwrites and index creation is skipped
   * when the alias resolves — so it is safe on every boot and before every
   * reindex.
   *
   * **It ignores `search.index_rules`.** That setting decides what is
   * *maintained and returned*, not what exists: an administrator who turns
   * `product` off and on again should find the index still there rather than
   * discover that a toggle silently deleted it.
   */
  async ensureIndexes(): Promise<readonly SearchEntityType[]> {
    const [synonyms, vector] = await Promise.all([
      this.config.get('search.synonyms'),
      this.config.get('search.vector'),
    ]);
    const template = buildIndexTemplate({ synonyms, vector });
    const prepared: SearchEntityType[] = [];

    for (const index of SEARCH_ENTITY_TYPES) {
      await this.putTemplate(index, template);
      await this.createIfMissing(index);
      prepared.push(index);
    }

    this.logger.log(`Search indexes ready: ${prepared.join(', ')}`);
    return prepared;
  }

  /**
   * Write or replace one document.
   *
   * `indexedAt` is stamped here rather than by the source, so "when did search
   * last see this" is answered by the thing that actually wrote it.
   */
  async upsert(index: SearchEntityType, document: SearchDocument): Promise<void> {
    await this.opensearch.client.index({
      index: this.opensearch.nameOf(index),
      id: document.id,
      body: { ...document, indexedAt: new Date().toISOString() },
      refresh: false,
    });
  }

  /** Remove one document. A document that is not there is not an error. */
  async remove(index: SearchEntityType, id: string): Promise<void> {
    try {
      await this.opensearch.client.delete({
        index: this.opensearch.nameOf(index),
        id,
        refresh: false,
      });
    } catch (error) {
      if (statusOf(error) === 404) return;
      throw error;
    }
  }

  /**
   * Write a batch, and delete the ids whose source answered `null`.
   *
   * One `_bulk` for both, because they arrive together: a page of a reindex is
   * a mix of "still here" and "gone", and two round trips would double the
   * latency of the operation that dominates a rebuild.
   *
   * A partial failure throws with the first rejected document's reason. Bulk
   * reports per-item errors rather than failing the request, so a caller that
   * only checked the HTTP status would treat a strict-mapping rejection as a
   * success — which is the way an index quietly goes wrong.
   */
  async bulk(
    index: SearchEntityType,
    documents: readonly SearchDocument[],
    deletions: readonly string[] = [],
    runId?: string,
  ): Promise<BulkOutcome> {
    if (documents.length === 0 && deletions.length === 0) return { indexed: 0, deleted: 0 };

    const name = this.opensearch.nameOf(index);
    const indexedAt = new Date().toISOString();
    // The client types a bulk body as an array of plain objects — alternating
    // action lines and document lines, which is the NDJSON the endpoint takes.
    const body: Record<string, unknown>[] = [];

    for (const document of documents) {
      body.push({ index: { _index: name, _id: document.id } });
      body.push({
        ...document,
        indexedAt,
        ...(runId === undefined ? {} : { indexRun: runId }),
      } as Record<string, unknown>);
    }
    for (const id of deletions) {
      body.push({ delete: { _index: name, _id: id } });
    }

    const response = await this.opensearch.client.bulk({ body, refresh: false });
    if (response.body.errors) {
      throw new Error(`Bulk write to ${name} was rejected: ${firstBulkError(response.body)}`);
    }

    return { indexed: documents.length, deleted: deletions.length };
  }

  /**
   * Delete everything a reindex run did not write, that predates it.
   *
   * The half of a reindex that makes it a *rebuild* rather than an upsert pass:
   * without it, an entity deleted while search was down would stay in the index
   * forever, because nothing would ever mention it again.
   *
   * **Two conditions, and the second is what makes it safe to run live.** A
   * document is stale only if it lacks the run's stamp *and* was written before
   * the run started. A change-data-capture write that landed mid-run carries no
   * stamp but a later `indexedAt`, and it is the newest truth about that entity
   * — newer than anything the walk read — so it survives.
   *
   * `conflicts: 'proceed'` for the same reason: a document rewritten while the
   * sweep runs is a race the sweep should lose.
   *
   * @returns how many stale documents were removed.
   */
  async removeStaleBefore(
    index: SearchEntityType,
    runId: string,
    before: Date,
  ): Promise<number> {
    const response = await this.opensearch.client.deleteByQuery({
      index: this.opensearch.nameOf(index),
      conflicts: 'proceed',
      refresh: true,
      body: {
        query: {
          bool: {
            must_not: [{ term: { indexRun: runId } }],
            filter: [{ range: { indexedAt: { lt: before.toISOString() } } }],
          },
        },
      },
    });
    // `deleteByQuery`'s generated response type only describes the async
    // (`wait_for_completion: false`) shape, where the body is a task id. This
    // call is synchronous, so the counters are there; the cast is narrower than
    // widening the client's own types would be.
    const summary = response.body as { deleted?: number };
    return Number(summary.deleted ?? 0);
  }

  /** Run a query against one or more indexes. */
  async search(
    indexes: readonly SearchEntityType[],
    body: Record<string, unknown>,
  ): Promise<SearchHits> {
    const response = await this.opensearch.client.search({
      index: indexes.map((index) => this.opensearch.nameOf(index)),
      // A search across five indexes where three are empty must not 404. It is
      // the normal state of this deployment until P42, P43 and P65 land.
      ignore_unavailable: true,
      allow_no_indices: true,
      body,
    });

    /*
     * The client types `_source` and leaves the rest of a hit generic, so the
     * fields this reads — the id, the sort values, the highlight fragments —
     * are not on the inferred type. Narrowed once, here, rather than at each
     * of the four call sites: this is the seam where an untyped HTTP response
     * becomes a typed one, and `SearchHit` is what the rest of the module sees.
     */
    const hits = response.body.hits as unknown as RawHits;
    const total = typeof hits.total === 'number' ? hits.total : (hits.total?.value ?? 0);

    return {
      total,
      hits: (hits.hits ?? []).map((hit) => ({
        id: String(hit._id),
        index: String(hit._index),
        score: hit._score ?? null,
        sort: hit.sort ?? null,
        source: hit._source ?? {},
        highlight: hit.highlight ?? {},
      })),
    };
  }

  /**
   * Make recent writes visible.
   *
   * Every write above passes `refresh: false`, because OpenSearch's own
   * refresh interval is what keeps indexing cheap and a search a second behind
   * a card action is not a problem anybody has. This exists for the two callers
   * that genuinely cannot wait: the integration tests, and the reindex service
   * before its stale sweep — a sweep that ran against an unrefreshed index
   * would delete documents it had just written.
   */
  async refresh(index: SearchEntityType): Promise<void> {
    await this.opensearch.client.indices.refresh({ index: this.opensearch.nameOf(index) });
  }

  /* ---------------------------------------------------------------- private */

  private async putTemplate(
    index: SearchEntityType,
    template: { settings: Record<string, unknown>; mappings: Record<string, unknown> },
  ): Promise<void> {
    await this.opensearch.client.indices.putIndexTemplate({
      name: this.opensearch.templateNameOf(index),
      body: {
        index_patterns: [this.opensearch.patternOf(index)],
        priority: 100,
        template,
      },
    });
  }

  private async createIfMissing(index: SearchEntityType): Promise<void> {
    const alias = this.opensearch.nameOf(index);
    const exists = await this.opensearch.client.indices.existsAlias({ name: alias });
    if (exists.body === true) return;

    try {
      await this.opensearch.client.indices.create({
        index: `${alias}${FIRST_CONCRETE_INDEX_SUFFIX}`,
        body: { aliases: { [alias]: {} } },
      });
    } catch (error) {
      // Two replicas booting together both see "no alias" and both create. The
      // loser gets 400 `resource_already_exists_exception`, which is the
      // correct outcome rather than a failure.
      if (statusOf(error) !== 400) throw error;
    }
  }
}

/** The parts of an OpenSearch response this module reads. */
interface RawHits {
  readonly total?: number | { value?: number };
  readonly hits?: readonly {
    readonly _id?: unknown;
    readonly _index?: unknown;
    readonly _score?: number | null;
    readonly sort?: readonly unknown[];
    readonly _source?: Record<string, unknown>;
    readonly highlight?: Record<string, string[]>;
  }[];
}

/** One hit, reduced to what the presenter and the cursor need. */
export interface SearchHit {
  readonly id: string;
  readonly index: string;
  readonly score: number | null;
  readonly sort: readonly unknown[] | null;
  readonly source: Record<string, unknown>;
  readonly highlight: Record<string, string[]>;
}

export interface SearchHits {
  readonly total: number;
  readonly hits: readonly SearchHit[];
}

/** The HTTP status of an OpenSearch client error, when it has one. */
function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const status = (error as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' ? status : undefined;
}

/** The first per-item failure in a bulk response, for the thrown message. */
function firstBulkError(body: { items?: Record<string, unknown>[] }): string {
  for (const item of body.items ?? []) {
    for (const action of Object.values(item)) {
      const error = (action as { error?: { reason?: string } } | undefined)?.error;
      if (error?.reason !== undefined) return error.reason;
    }
  }
  /* c8 ignore next -- `errors: true` guarantees at least one item error. */
  return 'no reason reported';
}
