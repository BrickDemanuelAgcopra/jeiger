/* oxlint-disable no-await-in-loop -- `ensureIndexes` puts five templates and
   `createMissing` creates five indexes one at a time, so a cluster that is
   briefly overloaded fails on one index rather than on all five at once. It
   runs once per boot. */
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
 * ## Templates are the migration job's; indexes are anyone's (TASK-108n)
 *
 * A template put needs `indices:admin/index_template/put`, which only the
 * API's OpenSearch user holds — the indexer's role (`jeiger_indexer`, q1214)
 * does not, and is not meant to. So only `db:migrate:search` (the release's
 * `jeiger-migrate` hook, as `jeiger_api`) puts them, through `ensureIndexes`.
 * Everything else — boot in every deployable, the reindex job — calls
 * `createMissing`, which needs only `create_index` and the alias reads.
 *
 * `createMissing` sends the settings and mappings **in the create request**,
 * from the `config` rows as they are now, exactly as a rebuild's
 * `createBuildTarget` does. So an index it creates is mapped whether or not the
 * template is there or current: the template is the fallback for an index
 * created any other way, not something the app's own creates depend on.
 *
 * ## Boot never depends on the cluster being reachable
 *
 * `onApplicationBootstrap` creates any missing index, and a failure is logged
 * and swallowed. That is the infra rule CLAUDE.md states — "connect, log, carry
 * on; `/health/ready` gates traffic" — and it matters more here than for a
 * store the API cannot work without: a pod that crash-looped because
 * OpenSearch was briefly yellow would turn a search outage into a total one.
 *
 * Which is also why `createMissing` is idempotent and public: the reindex path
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

import { describeOpenSearchError } from '../../../infra/opensearch/describe-error.js';
import { OpenSearchService } from '../../../infra/opensearch/opensearch.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  BUILDING_ALIAS_SUFFIX,
  BUILD_TARGET_CACHE_MS,
  FIRST_CONCRETE_INDEX_SUFFIX,
} from '../search.constants.js';
import { DocumentEmbedder } from './document-embedder.service.js';
import { buildIndexTemplate, type IndexTemplateBody } from './index-settings.js';
import type { SearchDocument } from './search-document.types.js';

/** One `_bulk` outcome, so a caller can report what actually landed. */
export interface BulkOutcome {
  readonly indexed: number;
  readonly deleted: number;
  /**
   * `SRCH-2`: how many of those documents carry a freshly bought vector.
   *
   * Reported from here rather than counted by the caller, because the caller
   * hands over documents *without* embeddings — attaching them is this
   * service's job — so a count taken outside would always be zero. It is the
   * one number a rebuild's log line cannot derive for itself, and the one an
   * operator reads to know whether the vendor was answering.
   */
  readonly embedded: number;
}

@Injectable()
export class SearchIndexService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SearchIndexService.name);

  /**
   * The resolved dual-write target per type, with when it was read.
   *
   * Process-local and deliberately so: it is a cache of a question with a
   * cheap, idempotent answer, and `REBUILD_DUAL_WRITE_SETTLE_MS` is what makes
   * a stale entry harmless rather than a lost write.
   */
  private readonly buildTargets = new Map<
    SearchEntityType,
    { name: string | null; readAt: number }
  >();

  constructor(
    private readonly opensearch: OpenSearchService,
    private readonly config: ConfigStore,
    private readonly embedder: DocumentEmbedder,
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
      await this.createMissing();
    } catch (error) {
      this.logger.error(`Could not prepare the search indexes: ${describeOpenSearchError(error)}`);
    }
  }

  /**
   * Put every index template, then create any index that does not exist yet.
   *
   * **The migration job's call, as `jeiger_api`** — see the file header. Any
   * other caller would be refused the template put under the indexer's role.
   */
  async ensureIndexes(): Promise<readonly SearchEntityType[]> {
    const template = await this.currentTemplate();
    for (const index of SEARCH_ENTITY_TYPES) {
      await this.putTemplate(index, template);
    }
    return this.createMissing(template);
  }

  /**
   * Create any index that does not exist yet, mapped from the `config` rows as
   * they are now. Puts no template.
   *
   * Idempotent — creation is skipped when the alias resolves — so it is safe on
   * every boot and before every reindex.
   *
   * **It ignores `search.index_rules`.** That setting decides what is
   * *maintained and returned*, not what exists: an administrator who turns
   * `product` off and on again should find the index still there rather than
   * discover that a toggle silently deleted it.
   */
  async createMissing(template?: IndexTemplateBody): Promise<readonly SearchEntityType[]> {
    const body = template ?? (await this.currentTemplate());
    const prepared: SearchEntityType[] = [];

    for (const index of SEARCH_ENTITY_TYPES) {
      await this.createIfMissing(index, body);
      prepared.push(index);
    }

    this.logger.log(`Search indexes ready: ${prepared.join(', ')}`);
    return prepared;
  }

  /** The settings and mappings `search.synonyms` and `search.vector` give now. */
  private async currentTemplate(): Promise<IndexTemplateBody> {
    const [synonyms, vector] = await Promise.all([
      this.config.get('search.synonyms'),
      this.config.get('search.vector'),
    ]);
    return buildIndexTemplate({ synonyms, vector });
  }

  /**
   * The alias a rebuild's target index carries while it is being built.
   *
   * Exposed because `RebuildService` creates and removes it, and because a test
   * asserting "nothing reads the building index" needs to be able to name it.
   */
  buildingAliasOf(index: SearchEntityType): string {
    return `${this.opensearch.nameOf(index)}${BUILDING_ALIAS_SUFFIX}`;
  }

  /**
   * Every index one write must land in.
   *
   * Normally the alias, and nothing else. **While a rebuild is running it is
   * the alias *and* the index being built**, because a change-data-capture
   * write that only reached the live index would be thrown away by the alias
   * swap — which is the exact failure `reindex.service.ts` cites as the reason
   * it does not swap. Dual-writing is what buys the swap back, and the marker
   * is OpenSearch's own alias metadata rather than a Redis key or a table, so
   * there is nothing to keep in step with the indices themselves.
   *
   * Cached for `BUILD_TARGET_CACHE_MS`, so the question costs nothing on the
   * indexer's hot path; `REBUILD_DUAL_WRITE_SETTLE_MS` is what makes that cache
   * safe rather than a race, and the constant says how.
   */
  private async writeTargetsOf(index: SearchEntityType): Promise<string[]> {
    const alias = this.opensearch.nameOf(index);
    const building = await this.buildingTarget(index);
    return building === null ? [alias] : [alias, building];
  }

  /**
   * Write or replace one document.
   *
   * `indexedAt` is stamped here rather than by the source, so "when did search
   * last see this" is answered by the thing that actually wrote it.
   */
  async upsert(index: SearchEntityType, document: SearchDocument): Promise<void> {
    const [enriched] = (await this.embedder.attach(index, [document])).documents;
    const body = { ...(enriched ?? document), indexedAt: new Date().toISOString() };

    for (const target of await this.writeTargetsOf(index)) {
      await this.opensearch.client.index({ index: target, id: document.id, body, refresh: false });
    }
  }

  /** Remove one document. A document that is not there is not an error. */
  async remove(index: SearchEntityType, id: string): Promise<void> {
    for (const target of await this.writeTargetsOf(index)) {
      try {
        await this.opensearch.client.delete({ index: target, id, refresh: false });
      } catch (error) {
        if (statusOf(error) !== 404) throw error;
      }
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
    /**
     * The one index to write into, instead of every live target.
     *
     * A **rebuild's walk** passes the index it is building, because the live
     * index already holds a copy of every row it is writing — the walk is
     * building a replacement, not adding anything — so dual-writing would be
     * twice the work for a document that is about to be thrown away with the
     * old index. Every other caller — change-data capture, the open-hours
     * refresh — leaves it unset and therefore dual-writes, which is what keeps
     * a mid-run change out of the discarded index.
     */
    target?: string,
  ): Promise<BulkOutcome> {
    if (documents.length === 0 && deletions.length === 0) {
      return { indexed: 0, deleted: 0, embedded: 0 };
    }

    const targets = target === undefined ? await this.writeTargetsOf(index) : [target];
    const { documents: enriched, outcome } = await this.embedder.attach(index, documents, target);
    const indexedAt = new Date().toISOString();

    for (const name of targets) {
      await this.bulkInto(name, enriched, deletions, indexedAt, runId);
    }

    return { indexed: documents.length, deleted: deletions.length, embedded: outcome.embedded };
  }

  /** One `_bulk` into one concrete index or alias. */
  private async bulkInto(
    name: string,
    documents: readonly SearchDocument[],
    deletions: readonly string[],
    indexedAt: string,
    runId: string | undefined,
  ): Promise<void> {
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
  async removeStaleBefore(index: SearchEntityType, runId: string, before: Date): Promise<number> {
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
   * Run an aggregation and return only what it aggregated (P83e).
   *
   * Separate from {@link search} rather than an extra field on `SearchHits`,
   * because the two answer different questions and every existing caller wants
   * hits: widening the hit type would put an always-`undefined` field on four
   * call sites to serve one.
   *
   * The result is `unknown` on purpose. An aggregation's shape is decided by
   * the body the caller sent — buckets, a cardinality, a nested agg — so this
   * method cannot know it, and a type asserted here would be a guess applied to
   * every future caller. The caller that built the body narrows it, once, the
   * way `search` narrows `hits`.
   */
  async aggregate(
    indexes: readonly SearchEntityType[],
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const response = await this.opensearch.client.search({
      index: indexes.map((index) => this.opensearch.nameOf(index)),
      ignore_unavailable: true,
      allow_no_indices: true,
      body,
    });

    return (response.body as { aggregations?: unknown }).aggregations;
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

  /** Make recent writes to one concrete index visible — the rebuild's own sweep. */
  async refreshIndex(name: string): Promise<void> {
    await this.opensearch.client.indices.refresh({ index: name });
  }

  /* ------------------------------------------------- the rebuild's plumbing */

  /**
   * Create a new index for one type with the mapping *as it is configured now*,
   * and claim it with the building alias.
   *
   * The name carries the instant rather than a counter, so an operator reading
   * `_cat/indices` can tell which rebuild produced which index without a lookup
   * table — the argument `newRunId` makes for the run id.
   *
   * @returns the concrete index name.
   */
  async createBuildTarget(index: SearchEntityType): Promise<string> {
    const template = await this.currentTemplate();
    const alias = this.opensearch.nameOf(index);
    const name = `${alias}-${new Date().toISOString().replaceAll(/[:.]/gu, '-').toLowerCase()}`;

    await this.opensearch.client.indices.create({
      index: name,
      body: {
        ...template,
        aliases: { [this.buildingAliasOf(index)]: {} },
      },
    });

    // Every later write asks "is a rebuild running?"; the answer just changed.
    this.buildTargets.delete(index);
    return name;
  }

  /**
   * Point the alias at the new index and drop the old one, in one atomic step.
   *
   * `_aliases` applies its actions together, so there is no instant at which
   * the alias resolves to nothing or to both — which would be a search
   * returning no results or returning every document twice. The building alias
   * is removed in the same call, so dual-writing stops exactly when it stops
   * being needed.
   *
   * The old indices are deleted afterwards rather than inside the atomic step,
   * because a delete is not reversible and an alias move is: if the delete
   * fails, an operator is left with a working search and an orphan index.
   */
  async promoteBuildTarget(index: SearchEntityType, name: string): Promise<readonly string[]> {
    const alias = this.opensearch.nameOf(index);
    const previous = await this.indicesBehind(index);

    await this.opensearch.client.indices.updateAliases({
      body: {
        actions: [
          ...previous
            .filter((old) => old !== name)
            .map((old) => ({ remove: { index: old, alias } })),
          { add: { index: name, alias } },
          { remove: { index: name, alias: this.buildingAliasOf(index) } },
        ],
      },
    });

    this.buildTargets.delete(index);
    return previous.filter((old) => old !== name);
  }

  /** Delete an index by name. Used to drop a promoted-away or abandoned build. */
  async dropIndex(name: string): Promise<void> {
    try {
      await this.opensearch.client.indices.delete({ index: name });
    } catch (error) {
      if (statusOf(error) === 404) return;
      throw error;
    }
  }

  /** Give up on a build target: unclaim it, then delete it. */
  async abandonBuildTarget(index: SearchEntityType, name: string): Promise<void> {
    this.buildTargets.delete(index);
    await this.dropIndex(name);
  }

  /**
   * The concrete indices one of `index`'s aliases resolves to, oldest name first.
   *
   * **Asked within `patternOf(index)`, never cluster-wide.** `GET /_alias/<name>`
   * is a question about every index in the cluster, and the security plugin
   * answers it 403 for a role that holds `jeiger-*` and nothing else — which is
   * both roles this deploys with (`infra/k8s/data/values/opensearch.values.yaml`).
   * Every concrete index either alias can point at matches the pattern.
   */
  async indicesBehind(
    index: SearchEntityType,
    alias: string = this.opensearch.nameOf(index),
  ): Promise<string[]> {
    try {
      const response = await this.opensearch.client.indices.getAlias({
        index: this.opensearch.patternOf(index),
        name: alias,
      });
      return Object.keys(response.body as Record<string, unknown>).toSorted();
    } catch (error) {
      if (statusOf(error) === 404) return [];
      throw error;
    }
  }

  /* ---------------------------------------------------------------- private */

  /**
   * The index a rebuild is currently building, or `null`.
   *
   * Cached for `BUILD_TARGET_CACHE_MS` so change-data capture does not ask
   * OpenSearch before every single write. A *failure* answers `null` — a
   * dual-write that could not be resolved becomes a write to the live index
   * alone, which the rebuild's own walk will cover for every row it has not yet
   * passed, and which loses at worst one document's freshness in the new index
   * rather than failing the CDC handler and stalling the stream.
   */
  private async buildingTarget(index: SearchEntityType): Promise<string | null> {
    const cached = this.buildTargets.get(index);
    if (cached !== undefined && cached.readAt > Date.now() - BUILD_TARGET_CACHE_MS) {
      return cached.name;
    }

    let name: string | null = null;
    try {
      const behind = await this.indicesBehind(index, this.buildingAliasOf(index));
      name = behind[0] ?? null;
    } catch (error) {
      this.logger.warn(
        `could not resolve the build target for ${index}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    this.buildTargets.set(index, { name, readAt: Date.now() });
    return name;
  }

  private async putTemplate(index: SearchEntityType, template: IndexTemplateBody): Promise<void> {
    await this.opensearch.client.indices.putIndexTemplate({
      name: this.opensearch.templateNameOf(index),
      body: {
        index_patterns: [this.opensearch.patternOf(index)],
        priority: 100,
        template,
      },
    });
  }

  private async createIfMissing(
    index: SearchEntityType,
    template: IndexTemplateBody,
  ): Promise<void> {
    const alias = this.opensearch.nameOf(index);
    // Scoped to the pattern for the reason `indicesBehind` gives. Unscoped, this
    // HEAD is refused 403 with no body, which the client reports only as
    // "Response Error" — the v0.6.0-rc.3 staging failure.
    const exists = await this.opensearch.client.indices.existsAlias({
      index: this.opensearch.patternOf(index),
      name: alias,
    });
    if (exists.body === true) return;

    try {
      await this.opensearch.client.indices.create({
        index: `${alias}${FIRST_CONCRETE_INDEX_SUFFIX}`,
        // The mapping travels with the request (file header): an index made
        // here must not depend on whether the migration job's template exists.
        body: { ...template, aliases: { [alias]: {} } },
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
